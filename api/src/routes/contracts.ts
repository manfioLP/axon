import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type pg from 'pg';
import { hexToBuffer } from '../db/binders.js';
import { type ContractRow, type EventRow, mapContractRow, mapEventRow } from '../db/mappers.js';
import {
  CursorSchema,
  ErrorResponseSchema,
  InvalidCursorError,
  LimitSchema,
  decodeCursor,
  encodeCursor,
  errorResponse,
} from '../schemas/common.js';
import { ContractParamSchema, ContractSchema } from '../schemas/contract.js';
import { EventListResponseSchema } from '../schemas/event.js';
import { fetchFromSourcify } from '../verification/sourcify.js';

const getRoute = createRoute({
  method: 'get',
  path: '/v1/contracts/{address}',
  tags: ['Contracts'],
  summary: 'Get contract metadata',
  request: { params: ContractParamSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: ContractSchema } },
      description: 'Contract metadata',
    },
    404: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Contract not found',
    },
  },
});

const SourcifyVerifyBodySchema = z
  .object({
    source: z.literal('sourcify'),
  })
  .openapi('SourcifyVerifyBody');

const ManualVerifyBodySchema = z
  .object({
    source: z.literal('manual'),
    abi: z.array(z.unknown()).openapi({ description: 'ABI JSON array (events + functions).' }),
    sourceCode: z.string().optional(),
    compilerVersion: z.string().optional(),
    storageLayout: z.unknown().optional(),
  })
  .openapi('ManualVerifyBody');

const VerifyBodySchema = z
  .discriminatedUnion('source', [SourcifyVerifyBodySchema, ManualVerifyBodySchema])
  .openapi('VerifyContractBody');

const verifyRoute = createRoute({
  method: 'post',
  path: '/v1/contracts/{address}/verify',
  tags: ['Contracts'],
  summary: 'Verify a contract',
  description:
    'Attach an ABI (and optionally source code + storage layout) to a contract. ' +
    'Either looks up Sourcify (`source: "sourcify"`) or accepts a manual ABI ' +
    "(`source: 'manual'`). Storage layout is captured when present even though " +
    "v1 doesn't query it — v2 historical state replay needs it.",
  request: {
    params: ContractParamSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: VerifyBodySchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: ContractSchema } },
      description: 'Updated contract',
    },
    404: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Sourcify lookup found nothing',
    },
    400: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Malformed request',
    },
  },
});

const eventsRoute = createRoute({
  method: 'get',
  path: '/v1/contracts/{address}/events',
  tags: ['Contracts'],
  summary: 'List events emitted by a contract',
  request: {
    params: ContractParamSchema,
    query: z.object({
      eventName: z.string().optional(),
      event: z.string().optional(),
      limit: LimitSchema.optional(),
      before: CursorSchema.optional(),
    }),
  },
  responses: {
    200: {
      content: { 'application/json': { schema: EventListResponseSchema } },
      description: 'Page of events',
    },
    400: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Invalid query parameters',
    },
  },
});

export function registerContractRoutes(app: OpenAPIHono, pool: pg.Pool) {
  app.openapi(getRoute, async (c) => {
    const { address } = c.req.valid('param');
    const sql = `
      SELECT chain_id, address, bytecode_hash, abi, source_code,
             compiler_version, storage_layout, verified_at
      FROM contracts
      WHERE address = $1
      LIMIT 1
    `;
    const result = await pool.query<ContractRow>(sql, [hexToBuffer(address)]);
    const row = result.rows[0];
    if (!row) {
      return c.json(errorResponse('not_found', 'contract not found'), 404);
    }
    return c.json(mapContractRow(row), 200);
  });

  app.openapi(verifyRoute, async (c) => {
    const { address } = c.req.valid('param');
    const body = c.req.valid('json');
    const chainIdRow = await pool.query<{ chain_id: number }>('SELECT 1::int AS chain_id LIMIT 1');
    const chainId = chainIdRow.rows[0]?.chain_id ?? 1;

    let abi: unknown;
    let sourceCode: string | null = null;
    let compilerVersion: string | null = null;
    let storageLayout: unknown | null = null;

    if (body.source === 'sourcify') {
      const result = await fetchFromSourcify(chainId, address);
      if (!result) {
        return c.json(
          errorResponse('sourcify_not_found', 'Sourcify has no metadata for this contract'),
          404,
        );
      }
      abi = result.abi;
      sourceCode = result.sourceCode;
      compilerVersion = result.compilerVersion;
      storageLayout = result.storageLayout;
    } else {
      abi = body.abi;
      sourceCode = body.sourceCode ?? null;
      compilerVersion = body.compilerVersion ?? null;
      storageLayout = body.storageLayout ?? null;
    }

    const upsert = `
      INSERT INTO contracts (chain_id, address, abi, source_code, compiler_version,
                             storage_layout, verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (chain_id, address) DO UPDATE SET
        abi = EXCLUDED.abi,
        source_code = EXCLUDED.source_code,
        compiler_version = EXCLUDED.compiler_version,
        storage_layout = EXCLUDED.storage_layout,
        verified_at = EXCLUDED.verified_at
      RETURNING chain_id, address, bytecode_hash, abi, source_code,
                compiler_version, storage_layout, verified_at
    `;
    const result = await pool.query<ContractRow>(upsert, [
      chainId,
      hexToBuffer(address),
      JSON.stringify(abi),
      sourceCode,
      compilerVersion,
      storageLayout === null ? null : JSON.stringify(storageLayout),
    ]);
    const row = result.rows[0];
    if (!row) {
      return c.json(errorResponse('write_failed', 'failed to write contract row'), 400);
    }
    return c.json(mapContractRow(row), 200);
  });

  app.openapi(eventsRoute, async (c) => {
    const { address } = c.req.valid('param');
    const query = c.req.valid('query');
    const limit = query.limit ?? 50;
    const eventName = query.eventName ?? query.event;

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

    const params: unknown[] = [hexToBuffer(address)];
    const where: string[] = ['contract_address = $1'];
    if (eventName) {
      params.push(eventName);
      where.push(`event_name = $${params.length}`);
    }
    if (before) {
      params.push(before.b, before.l);
      where.push(
        `(block_number, log_index) < ($${params.length - 1}::bigint, $${params.length}::int)`,
      );
    }
    params.push(limit + 1);

    const sql = `
      SELECT chain_id, block_number, block_timestamp, transaction_hash,
             transaction_index, log_index, contract_address, event_signature,
             event_name, decoded_params, status, decode_confidence
      FROM events
      WHERE ${where.join(' AND ')}
      ORDER BY block_number DESC, log_index DESC
      LIMIT $${params.length}
    `;

    const result = await pool.query<EventRow>(sql, params);
    const rows = result.rows;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.length > 0 ? page[page.length - 1] : null;
    const nextCursor =
      hasMore && last ? encodeCursor(Number(last.block_number), last.log_index) : null;

    return c.json({ data: page.map(mapEventRow), nextCursor }, 200);
  });
}
