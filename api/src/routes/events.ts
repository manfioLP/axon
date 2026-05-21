import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type pg from 'pg';
import { hexToBuffer } from '../db/binders.js';
import { type EventRow, mapEventRow } from '../db/mappers.js';
import {
  CursorSchema,
  ErrorResponseSchema,
  InvalidCursorError,
  LimitSchema,
  decodeCursor,
  encodeCursor,
  errorResponse,
} from '../schemas/common.js';
import {
  EventListQueryWithAliasesSchema,
  EventListResponseSchema,
  EventStatusSchema,
} from '../schemas/event.js';

interface BuildQueryArgs {
  address?: string;
  contractAddress?: string;
  transactionHash?: string;
  blockNumber?: number;
  eventName?: string;
  status?: string;
  before?: { b: number; l: number };
  limit: number;
}

function buildEventsQuery(args: BuildQueryArgs): { sql: string; params: unknown[] } {
  const where: string[] = ['1=1'];
  const params: unknown[] = [];

  if (args.contractAddress) {
    params.push(hexToBuffer(args.contractAddress));
    where.push(`contract_address = $${params.length}`);
  }

  if (args.transactionHash) {
    params.push(hexToBuffer(args.transactionHash));
    where.push(`transaction_hash = $${params.length}`);
  }

  if (args.blockNumber !== undefined) {
    params.push(args.blockNumber);
    where.push(`block_number = $${params.length}::bigint`);
  }

  if (args.address) {
    const addrBuf = hexToBuffer(args.address);
    // Address filter matches the emitting contract OR any indexed topic
    // (topics 1..3). topic 0 is the event signature, not an address.
    params.push(addrBuf);
    const p = params.length;
    where.push(`(
      contract_address = $${p}
      OR (array_length(raw_topics, 1) >= 2 AND substring(raw_topics[2] from 13 for 20) = $${p})
      OR (array_length(raw_topics, 1) >= 3 AND substring(raw_topics[3] from 13 for 20) = $${p})
      OR (array_length(raw_topics, 1) >= 4 AND substring(raw_topics[4] from 13 for 20) = $${p})
    )`);
  }

  if (args.eventName) {
    params.push(args.eventName);
    where.push(`event_name = $${params.length}`);
  }

  if (args.status) {
    params.push(args.status);
    where.push(`status = $${params.length}::event_status`);
  }

  if (args.before) {
    params.push(args.before.b, args.before.l);
    const bIdx = params.length - 1;
    const lIdx = params.length;
    where.push(`(block_number, log_index) < ($${bIdx}::bigint, $${lIdx}::int)`);
  }

  params.push(args.limit + 1); // +1 to detect a next page
  const limitIdx = params.length;

  const sql = `
    SELECT chain_id, block_number, block_timestamp, transaction_hash,
           transaction_index, log_index, contract_address, event_signature,
           event_name, decoded_params, status, decode_confidence
    FROM events
    WHERE ${where.join(' AND ')}
    ORDER BY block_number DESC, log_index DESC
    LIMIT $${limitIdx}
  `;
  return { sql, params };
}

const listRoute = createRoute({
  method: 'get',
  path: '/v1/events',
  tags: ['Events'],
  summary: 'List decoded events',
  description:
    'Cursor-paginated, descending by `(block_number, log_index)`. Filter by emitting contract, participating address, event name, or status.',
  request: {
    query: EventListQueryWithAliasesSchema,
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

export function registerEventRoutes(app: OpenAPIHono, pool: pg.Pool) {
  app.openapi(listRoute, async (c) => {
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

    const { sql, params } = buildEventsQuery({
      address: query.address,
      contractAddress: query.contractAddress,
      transactionHash: query.transactionHash,
      blockNumber: query.blockNumber,
      eventName,
      status: query.status,
      before,
      limit,
    });

    const result = await pool.query<EventRow>(sql, params);
    const rows = result.rows;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.length > 0 ? page[page.length - 1] : null;
    const nextCursor =
      hasMore && last ? encodeCursor(Number(last.block_number), last.log_index) : null;

    return c.json(
      {
        data: page.map(mapEventRow),
        nextCursor,
      },
      200,
    );
  });
}

// Re-exports for nested routes that filter by address / contract.
export { buildEventsQuery };
