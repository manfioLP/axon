// Wire protocol for `/v1/stream`. JSON frames over WebSocket.
// Mirrors `docs/ARCHITECTURE.md` §4.2.

import { z } from 'zod';
import { AddressSchema, CursorSchema } from '../schemas/common.js';
import { EventSchema, EventStatusSchema } from '../schemas/event.js';

// ---- Client → server frames ----------------------------------------------

const ContractFilterSchema = z.object({
  contractAddress: AddressSchema,
  eventName: z.string().min(1).max(64).optional(),
  status: z.array(EventStatusSchema).optional(),
});

const AddressFilterSchema = z.object({
  address: AddressSchema,
  status: z.array(EventStatusSchema).optional(),
});

export const SubscribeFrameSchema = z.object({
  type: z.literal('subscribe'),
  id: z.string().min(1).max(128),
  filter: z.union([ContractFilterSchema, AddressFilterSchema]),
  cursor: CursorSchema.optional(),
});

export const UnsubscribeFrameSchema = z.object({
  type: z.literal('unsubscribe'),
  id: z.string().min(1).max(128),
});

export const PingFrameSchema = z.object({
  type: z.literal('ping'),
});

export const ClientFrameSchema = z.discriminatedUnion('type', [
  SubscribeFrameSchema,
  UnsubscribeFrameSchema,
  PingFrameSchema,
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

export type ContractFilter = z.infer<typeof ContractFilterSchema>;
export type AddressFilter = z.infer<typeof AddressFilterSchema>;

export function isContractFilter(f: unknown): f is ContractFilter {
  return !!f && typeof f === 'object' && 'contractAddress' in (f as Record<string, unknown>);
}

export function isAddressFilter(f: unknown): f is AddressFilter {
  return !!f && typeof f === 'object' && 'address' in (f as Record<string, unknown>);
}

// ---- Server → client frames ----------------------------------------------

const EventFrameSchema = z.object({
  type: z.literal('event'),
  subscriptionId: z.string(),
  cursor: z.string(),
  event: EventSchema,
});

const SubscribedFrameSchema = z.object({
  type: z.literal('subscribed'),
  id: z.string(),
  cursor: z.string().nullable(),
});

const UnsubscribedFrameSchema = z.object({
  type: z.literal('unsubscribed'),
  id: z.string(),
});

const RewindFrameSchema = z.object({
  type: z.literal('rewind'),
  subscriptionId: z.string(),
  fromBlock: z.number().int(),
  toBlock: z.number().int(),
});

const ErrorFrameSchema = z.object({
  type: z.literal('error'),
  subscriptionId: z.string().optional(),
  code: z.string(),
  message: z.string(),
});

const PongFrameSchema = z.object({ type: z.literal('pong') });

export const ServerFrameSchema = z.discriminatedUnion('type', [
  EventFrameSchema,
  SubscribedFrameSchema,
  UnsubscribedFrameSchema,
  RewindFrameSchema,
  ErrorFrameSchema,
  PongFrameSchema,
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;
