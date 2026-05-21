import { z } from '@hono/zod-openapi';
import { AddressSchema, HashSchema } from './common.js';

export const ContractSchema = z
  .object({
    chainId: z.number().int(),
    address: AddressSchema,
    bytecodeHash: HashSchema.nullable(),
    abi: z.unknown().nullable(),
    sourceCode: z.string().nullable(),
    compilerVersion: z.string().nullable(),
    storageLayout: z.unknown().nullable().openapi({
      description: 'Solidity storage layout (used by v2 replay; stored from v1).',
    }),
    verifiedAt: z.string().datetime().nullable(),
  })
  .openapi('Contract');
export type Contract = z.infer<typeof ContractSchema>;

export const ContractParamSchema = z.object({
  address: AddressSchema,
});
