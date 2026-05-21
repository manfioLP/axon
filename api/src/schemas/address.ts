import { z } from '@hono/zod-openapi';
import { AddressSchema } from './common.js';

export const AddressSummarySchema = z
  .object({
    chainId: z.number().int(),
    address: AddressSchema,
    ensName: z.string().nullable(),
    label: z.string().nullable(),
    classification: z.string().nullable(),
    isContract: z.boolean(),
    eventCount: z.number().int().openapi({
      description: 'Number of events where this address appears (contract or indexed topic).',
    }),
    latestEventAt: z.string().datetime().nullable(),
    firstSeenAt: z.string().datetime().nullable(),
  })
  .openapi('AddressSummary');
export type AddressSummary = z.infer<typeof AddressSummarySchema>;

export const AddressParamSchema = z.object({
  address: AddressSchema,
});
