import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type pg from 'pg';
import { hexToBuffer } from '../db/binders.js';
import {
  type AddressSummaryRow,
  type EventRow,
  type TransactionRow,
  mapAddressSummary,
  mapEventRow,
  mapTransactionRow,
} from '../db/mappers.js';
import { AddressParamSchema, AddressSummarySchema } from '../schemas/address.js';
import {
  AddressSchema,
  CursorSchema,
  ErrorResponseSchema,
  InvalidCursorError,
  LimitSchema,
  decodeCursor,
  encodeCursor,
  errorResponse,
} from '../schemas/common.js';
import { EventListResponseSchema } from '../schemas/event.js';
import { TransactionListResponseSchema } from '../schemas/transaction.js';

const getSummaryRoute = createRoute({
  method: 'get',
  path: '/v1/addresses/{address}',
  tags: ['Addresses'],
  summary: 'Get an address summary',
  request: { params: AddressParamSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: AddressSummarySchema } },
      description: 'Address summary',
    },
    404: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Address summary unavailable',
    },
  },
});

const eventsRoute = createRoute({
  method: 'get',
  path: '/v1/addresses/{address}/events',
  tags: ['Addresses'],
  summary: 'List events involving an address',
  description:
    'Returns events where the address is either the emitting contract or appears in any indexed topic.',
  request: {
    params: AddressParamSchema,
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

const transactionsRoute = createRoute({
  method: 'get',
  path: '/v1/addresses/{address}/transactions',
  tags: ['Addresses'],
  summary: 'List transactions involving an address',
  request: {
    params: AddressParamSchema,
    query: z.object({
      limit: LimitSchema.optional(),
      before: CursorSchema.optional(),
    }),
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TransactionListResponseSchema } },
      description: 'Page of transactions',
    },
    400: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Invalid query parameters',
    },
  },
});

export function registerAddressRoutes(app: OpenAPIHono, pool: pg.Pool) {
  app.openapi(getSummaryRoute, async (c) => {
    const { address } = c.req.valid('param');
    const buf = hexToBuffer(address);

    const sql = `
      WITH
        ev AS (
          SELECT count(*)::bigint AS n,
                 max(block_timestamp) AS latest,
                 min(block_timestamp) AS first
          FROM events
          WHERE contract_address = $1
             OR (array_length(raw_topics, 1) >= 2 AND substring(raw_topics[2] from 13 for 20) = $1)
             OR (array_length(raw_topics, 1) >= 3 AND substring(raw_topics[3] from 13 for 20) = $1)
             OR (array_length(raw_topics, 1) >= 4 AND substring(raw_topics[4] from 13 for 20) = $1)
        ),
        addr AS (
          SELECT label, ens_name, classification
          FROM addresses
          WHERE address = $1
          LIMIT 1
        ),
        cn AS (
          SELECT 1 AS is_contract
          FROM contracts
          WHERE address = $1
          LIMIT 1
        )
      SELECT
        1 AS chain_id,
        $1::bytea AS address,
        (SELECT ens_name FROM addr) AS ens_name,
        (SELECT label FROM addr) AS label,
        (SELECT classification FROM addr) AS classification,
        COALESCE((SELECT is_contract FROM cn), 0) = 1 AS is_contract,
        COALESCE((SELECT n FROM ev), 0)::bigint AS event_count,
        (SELECT latest FROM ev) AS latest_event_at,
        (SELECT first FROM ev) AS first_seen_at
    `;

    const result = await pool.query<AddressSummaryRow>(sql, [buf]);
    const row = result.rows[0];
    if (!row) {
      // count() never returns zero rows; this is defensive.
      return c.json(errorResponse('not_found', 'address not found'), 404);
    }
    return c.json(mapAddressSummary(row), 200);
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
    const where: string[] = [
      `(
        contract_address = $1
        OR (array_length(raw_topics, 1) >= 2 AND substring(raw_topics[2] from 13 for 20) = $1)
        OR (array_length(raw_topics, 1) >= 3 AND substring(raw_topics[3] from 13 for 20) = $1)
        OR (array_length(raw_topics, 1) >= 4 AND substring(raw_topics[4] from 13 for 20) = $1)
      )`,
    ];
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

  app.openapi(transactionsRoute, async (c) => {
    const { address } = c.req.valid('param');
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

    const params: unknown[] = [hexToBuffer(address)];
    const where: string[] = ['(from_address = $1 OR to_address = $1)'];
    if (before) {
      params.push(before.b, before.l);
      where.push(
        `(block_number, transaction_index) < ($${params.length - 1}::bigint, $${params.length}::int)`,
      );
    }
    params.push(limit + 1);

    const sql = `
      SELECT chain_id, hash, block_number, block_timestamp, transaction_index,
             from_address, to_address, value::text AS value, gas::text AS gas,
             gas_price::text AS gas_price, gas_used::text AS gas_used,
             status, nonce::text AS nonce, input
      FROM transactions
      WHERE ${where.join(' AND ')}
      ORDER BY block_number DESC, transaction_index DESC
      LIMIT $${params.length}
    `;

    const result = await pool.query<TransactionRow>(sql, params);
    const rows = result.rows;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.length > 0 ? page[page.length - 1] : null;
    const nextCursor =
      hasMore && last ? encodeCursor(Number(last.block_number), last.transaction_index) : null;

    return c.json({ data: page.map(mapTransactionRow), nextCursor }, 200);
  });
}
