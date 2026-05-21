import { z } from '@hono/zod-openapi';

// ---------------------------------------------------------------------------
// Cursors
//
// Cursors are opaque base64-encoded `(block_number, log_index)` tuples. The
// API treats them as opaque strings; only encode/decode here understands the
// format. Clients should never construct cursors themselves.

const CURSOR_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

export const CursorSchema = z.string().regex(CURSOR_PATTERN, 'cursor must be base64').openapi({
  description: 'Opaque pagination cursor returned by a previous list call.',
  example: 'eyJiIjoxOTAwMDAwMCwibCI6NDJ9',
});

export interface CursorPayload {
  b: number;
  l: number;
}

export function encodeCursor(blockNumber: number, logIndex: number): string {
  const payload: CursorPayload = { b: blockNumber, l: logIndex };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  let raw: string;
  try {
    raw = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new InvalidCursorError();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidCursorError();
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as CursorPayload).b !== 'number' ||
    typeof (parsed as CursorPayload).l !== 'number'
  ) {
    throw new InvalidCursorError();
  }
  return parsed as CursorPayload;
}

export class InvalidCursorError extends Error {
  constructor() {
    super('invalid cursor');
    this.name = 'InvalidCursorError';
  }
}

// ---------------------------------------------------------------------------
// Pagination

export const LimitSchema = z.coerce.number().int().min(1).max(500).default(50).openapi({
  description: 'Maximum number of items to return.',
  example: 50,
});

export const PaginationQuerySchema = z.object({
  limit: LimitSchema.optional(),
  before: CursorSchema.optional(),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

// ---------------------------------------------------------------------------
// Hex primitives

export const AddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte hex string')
  .transform((s) => s.toLowerCase())
  .openapi({ example: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' });

export const HashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 0x-prefixed 32-byte hex string')
  .transform((s) => s.toLowerCase())
  .openapi({ example: `0x${'a'.repeat(64)}` });

export const HexBytesSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]*$/, 'must be a 0x-prefixed hex string')
  .openapi({ description: 'Hex-encoded byte string with `0x` prefix.' });

// ---------------------------------------------------------------------------
// Error response

export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'not_found' }),
      message: z.string().openapi({ example: 'block not found' }),
      details: z.record(z.unknown()).optional(),
    }),
  })
  .openapi('ErrorResponse');
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export function errorResponse(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ErrorResponse {
  return { error: { code, message, ...(details ? { details } : {}) } };
}
