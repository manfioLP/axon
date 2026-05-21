import { type OpenAPIHono, createRoute } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import type pg from 'pg';
import { hexToBuffer } from '../db/binders.js';
import { type TransactionRow, mapTransactionRow } from '../db/mappers.js';
import { ErrorResponseSchema, HashSchema, errorResponse } from '../schemas/common.js';
import { TransactionSchema } from '../schemas/transaction.js';

const getRoute = createRoute({
  method: 'get',
  path: '/v1/transactions/{hash}',
  tags: ['Transactions'],
  summary: 'Get a single transaction by hash',
  request: { params: z.object({ hash: HashSchema }) },
  responses: {
    200: {
      content: { 'application/json': { schema: TransactionSchema } },
      description: 'Transaction',
    },
    404: {
      content: { 'application/json': { schema: ErrorResponseSchema } },
      description: 'Transaction not found',
    },
  },
});

export function registerTransactionRoutes(app: OpenAPIHono, pool: pg.Pool) {
  app.openapi(getRoute, async (c) => {
    const { hash } = c.req.valid('param');
    const sql = `
      SELECT chain_id, hash, block_number, block_timestamp, transaction_index,
             from_address, to_address, value::text AS value, gas::text AS gas,
             gas_price::text AS gas_price, gas_used::text AS gas_used,
             status, nonce::text AS nonce, input
      FROM transactions
      WHERE hash = $1
      LIMIT 1
    `;
    const result = await pool.query<TransactionRow>(sql, [hexToBuffer(hash)]);
    const row = result.rows[0];
    if (!row) {
      return c.json(errorResponse('not_found', 'transaction not found'), 404);
    }
    return c.json(mapTransactionRow(row), 200);
  });
}
