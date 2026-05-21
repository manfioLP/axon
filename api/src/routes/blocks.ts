import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type pg from 'pg';
import { hexToBuffer } from '../db/binders.js';
import { type BlockRow, mapBlockRow } from '../db/mappers.js';
import {
  BlockListQuerySchema,
  BlockListResponseSchema,
  BlockNumberOrHashParamSchema,
  BlockSchema,
} from '../schemas/block.js';
import {
  ErrorResponseSchema,
  InvalidCursorError,
  decodeCursor,
  encodeCursor,
  errorResponse,
} from '../schemas/common.js';

const listRoute = createRoute({
  method: 'get',
  path: '/v1/blocks',
  tags: ['Blocks'],
  summary: 'List recent blocks',
  description: 'Cursor-paginated, descending by block number.',
  request: {
    query: BlockListQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: BlockListResponseSchema } },
      description: 'Page of blocks',
    },
    400: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Invalid query parameters',
    },
  },
});

const getRoute = createRoute({
  method: 'get',
  path: '/v1/blocks/{number_or_hash}',
  tags: ['Blocks'],
  summary: 'Get a single block by number or hash',
  request: { params: BlockNumberOrHashParamSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: BlockSchema } },
      description: 'Block',
    },
    404: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Block not found',
    },
    400: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Malformed block number or hash',
    },
  },
});

const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;

export function registerBlockRoutes(app: OpenAPIHono, pool: pg.Pool) {
  app.openapi(listRoute, async (c) => {
    const query = c.req.valid('query');
    const limit = query.limit ?? 50;

    let before: { b: number; l: number } | undefined;
    if (query.before) {
      try {
        before = decodeCursor(query.before);
      } catch (err) {
        if (err instanceof InvalidCursorError) {
          return c.json(errorResponse('invalid_cursor', 'cursor could not be decoded'), 400);
        }
        throw err;
      }
    }

    const params: unknown[] = [];
    let beforeClause = '';
    if (before) {
      params.push(before.b);
      beforeClause = `WHERE block_number < $${params.length}::bigint`;
    }
    params.push(limit + 1);

    const sql = `
      SELECT chain_id, block_number, hash, parent_hash, "timestamp",
             miner, gas_used::text AS gas_used, gas_limit::text AS gas_limit,
             transaction_count
      FROM blocks
      ${beforeClause}
      ORDER BY block_number DESC
      LIMIT $${params.length}
    `;

    const result = await pool.query<BlockRow>(sql, params);
    const rows = result.rows;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.length > 0 ? page[page.length - 1] : null;
    const nextCursor = hasMore && last ? encodeCursor(Number(last.block_number), 0) : null;

    return c.json(
      {
        data: page.map(mapBlockRow),
        nextCursor,
      },
      200,
    );
  });

  app.openapi(getRoute, async (c) => {
    const { number_or_hash } = c.req.valid('param');
    const isHash = HASH_PATTERN.test(number_or_hash);
    const asNumber = Number(number_or_hash);
    const isNumber = !isHash && Number.isInteger(asNumber) && asNumber >= 0;

    if (!isHash && !isNumber) {
      return c.json(
        errorResponse('invalid_id', 'must be a block number or a 32-byte hex hash'),
        400,
      );
    }

    const sql = `
      SELECT chain_id, block_number, hash, parent_hash, "timestamp",
             miner, gas_used::text AS gas_used, gas_limit::text AS gas_limit,
             transaction_count
      FROM blocks
      WHERE ${isHash ? 'hash = $1' : 'block_number = $1::bigint'}
      LIMIT 1
    `;
    const param = isHash ? hexToBuffer(number_or_hash) : asNumber;
    const result = await pool.query<BlockRow>(sql, [param]);
    const row = result.rows[0];
    if (!row) {
      return c.json(errorResponse('not_found', 'block not found'), 404);
    }
    return c.json(mapBlockRow(row), 200);
  });
}
