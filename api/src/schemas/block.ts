import { z } from '@hono/zod-openapi';
import { AddressSchema, CursorSchema, HashSchema, LimitSchema } from './common.js';

export const BlockSchema = z
  .object({
    chainId: z.number().int(),
    number: z.number().int().openapi({ example: 25139224 }),
    hash: HashSchema,
    parentHash: HashSchema,
    timestamp: z.string().datetime(),
    miner: AddressSchema.nullable(),
    gasUsed: z.string(),
    gasLimit: z.string(),
    transactionCount: z.number().int(),
  })
  .openapi('Block');
export type Block = z.infer<typeof BlockSchema>;

export const BlockListResponseSchema = z
  .object({
    data: z.array(BlockSchema),
    nextCursor: CursorSchema.nullable(),
  })
  .openapi('BlockListResponse');

export const BlockListQuerySchema = z.object({
  limit: LimitSchema.optional(),
  before: CursorSchema.optional(),
});
export type BlockListQuery = z.infer<typeof BlockListQuerySchema>;

// The `/v1/blocks/:number_or_hash` route accepts either a decimal block number
// or a 32-byte hex hash. We validate as a permissive string and discriminate
// inside the route.
export const BlockNumberOrHashParamSchema = z.object({
  number_or_hash: z.string().openapi({
    description: 'Block number (decimal) or block hash (`0x`-prefixed 32-byte hex).',
    example: '25139224',
  }),
});
