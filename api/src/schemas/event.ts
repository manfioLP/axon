import { z } from '@hono/zod-openapi';
import { AddressSchema, CursorSchema, HashSchema, HexBytesSchema, LimitSchema } from './common.js';

export const EventStatusSchema = z
  .enum(['pending', 'confirmed', 'dropped', 'finalized'])
  .openapi('EventStatus');
export type EventStatus = z.infer<typeof EventStatusSchema>;

export const DecodeConfidenceSchema = z
  .union([z.literal(100), z.literal(50), z.literal(0)])
  .openapi({
    description: '100 = ABI match, 50 = 4byte fallback, 0 = undecoded.',
  });

export const EventSchema = z
  .object({
    chainId: z.number().int().openapi({ example: 1 }),
    blockNumber: z.number().int().openapi({ example: 25139224 }),
    blockTimestamp: z.string().datetime().openapi({ example: '2026-05-20T21:45:11Z' }),
    transactionHash: HashSchema,
    transactionIndex: z.number().int(),
    logIndex: z.number().int(),
    contractAddress: AddressSchema,
    eventSignature: HashSchema.nullable(),
    eventName: z.string().nullable().openapi({ example: 'Transfer' }),
    params: z
      .record(z.unknown())
      .nullable()
      .openapi({
        description: 'Decoded event parameters (named); `null` for undecoded events.',
        example: { from: '0x...', to: '0x...', value: '1000000000000000000' },
      }),
    status: EventStatusSchema,
    decodeConfidence: DecodeConfidenceSchema,
  })
  .openapi('Event');
export type Event = z.infer<typeof EventSchema>;

export const EventListResponseSchema = z
  .object({
    data: z.array(EventSchema),
    nextCursor: CursorSchema.nullable(),
  })
  .openapi('EventListResponse');
export type EventListResponse = z.infer<typeof EventListResponseSchema>;

export const EventListQuerySchema = z.object({
  // Filters
  address: AddressSchema.optional().openapi({
    description: 'Filter by participating address (matches contract address or any indexed topic).',
  }),
  contractAddress: AddressSchema.optional().openapi({
    description: 'Filter by emitting contract address.',
  }),
  transactionHash: HashSchema.optional().openapi({
    description: 'Filter to events emitted by this transaction.',
  }),
  blockNumber: z.coerce.number().int().nonnegative().optional().openapi({
    description: 'Filter to events emitted in this block.',
  }),
  eventName: z.string().optional().openapi({ example: 'Transfer' }),
  status: EventStatusSchema.optional().openapi({
    description:
      'Filter by event status. v1 only stores `confirmed`; querying other values returns an empty list.',
  }),
  // Pagination
  limit: LimitSchema.optional(),
  before: CursorSchema.optional(),
});
export type EventListQuery = z.infer<typeof EventListQuerySchema>;

// Helper exported for use in routes — the raw `event` query alias from
// ARCHITECTURE §4.1 (`?event=Transfer`) is accepted as a synonym for
// `eventName` to match the older shorthand in the docs.
export const EventListQueryWithAliasesSchema = EventListQuerySchema.extend({
  event: z.string().optional().openapi({
    description: 'Alias for `eventName` (kept for parity with `docs/ARCHITECTURE.md` §4.1).',
  }),
});

// Re-exported for downstream code that builds rows from Postgres.
export { HexBytesSchema };
