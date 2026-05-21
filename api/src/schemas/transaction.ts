import { z } from '@hono/zod-openapi';
import { AddressSchema, CursorSchema, HashSchema, HexBytesSchema, LimitSchema } from './common.js';

export const TransactionStatusSchema = z
  .enum(['pending', 'confirmed', 'dropped', 'finalized'])
  .openapi('TransactionStatus');

export const TransactionSchema = z
  .object({
    chainId: z.number().int(),
    hash: HashSchema,
    blockNumber: z.number().int(),
    blockTimestamp: z.string().datetime(),
    transactionIndex: z.number().int(),
    from: AddressSchema,
    to: AddressSchema.nullable(),
    value: z.string().openapi({
      description: "Wei value as a decimal string (uint256 doesn't fit in a JSON number).",
      example: '1000000000000000000',
    }),
    gas: z.string().openapi({ description: 'Gas limit set by the sender.' }),
    gasPrice: z.string().nullable(),
    gasUsed: z.string().nullable(),
    status: TransactionStatusSchema,
    nonce: z.number().int(),
    input: HexBytesSchema,
  })
  .openapi('Transaction');
export type Transaction = z.infer<typeof TransactionSchema>;

export const TransactionListResponseSchema = z
  .object({
    data: z.array(TransactionSchema),
    nextCursor: CursorSchema.nullable(),
  })
  .openapi('TransactionListResponse');
export type TransactionListResponse = z.infer<typeof TransactionListResponseSchema>;

export const TransactionListQuerySchema = z.object({
  limit: LimitSchema.optional(),
  before: CursorSchema.optional(),
});
export type TransactionListQuery = z.infer<typeof TransactionListQuerySchema>;
