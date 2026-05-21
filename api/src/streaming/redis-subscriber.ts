// Redis pub/sub subscriber.
//
// Subscribes on startup to two patterns:
//   - `events:*`    — decoded events from the indexer's fanout publisher
//                     (lands in Prompt 3; this layer is wired but quiet
//                     until then).
//   - `reorgs:*`    — reorg signals; one per detected reorg.
//
// On each message: parse, look up matching subscriptions in the registry,
// push to the appropriate sockets. Channel granularity is per
// `(chain_id, contract_address)` per `docs/ARCHITECTURE.md` §3.4; address-
// keyed filters fan out via the registry's match function.

import type { Redis } from 'ioredis';
import { z } from 'zod';
import { encodeCursor } from '../schemas/common.js';
import { type Event, EventSchema } from '../schemas/event.js';
import type { ServerFrame } from './protocol.js';
import type { SubscriptionRegistry } from './registry.js';

const EVENT_CHANNEL_PATTERN = 'events:*';
const REORG_CHANNEL_PATTERN = 'reorgs:*';

const ReorgPayloadSchema = z.object({
  chainId: z.number().int(),
  fromBlock: z.number().int(),
  toBlock: z.number().int(),
});

export interface StreamHooks {
  emit: (subscriptionId: string, ws: unknown, frame: ServerFrame) => void;
}

export async function startRedisSubscriber(
  redis: Redis,
  registry: SubscriptionRegistry,
  hooks: StreamHooks,
): Promise<() => Promise<void>> {
  await redis.psubscribe(EVENT_CHANNEL_PATTERN, REORG_CHANNEL_PATTERN);

  redis.on('pmessage', (pattern: string, channel: string, message: string) => {
    if (pattern === EVENT_CHANNEL_PATTERN) {
      handleEventMessage(channel, message, registry, hooks);
    } else if (pattern === REORG_CHANNEL_PATTERN) {
      handleReorgMessage(channel, message, registry, hooks);
    }
  });

  console.log(
    `[stream] redis subscriber listening on ${EVENT_CHANNEL_PATTERN}, ${REORG_CHANNEL_PATTERN}`,
  );

  return async () => {
    try {
      await redis.punsubscribe(EVENT_CHANNEL_PATTERN, REORG_CHANNEL_PATTERN);
    } catch (err) {
      console.warn('[stream] punsubscribe failed', err);
    }
  };
}

function handleEventMessage(
  _channel: string,
  message: string,
  registry: SubscriptionRegistry,
  hooks: StreamHooks,
): void {
  let parsed: Event;
  try {
    const raw = JSON.parse(message);
    parsed = EventSchema.parse(raw);
  } catch (err) {
    console.warn('[stream] dropping malformed event message', err);
    return;
  }
  const cursor = encodeCursor(parsed.blockNumber, parsed.logIndex);
  const matches = registry.matchEvent(parsed);
  for (const sub of matches) {
    hooks.emit(sub.subscriptionId, sub.ws, {
      type: 'event',
      subscriptionId: sub.subscriptionId,
      cursor,
      event: parsed,
    });
  }
}

function handleReorgMessage(
  _channel: string,
  message: string,
  registry: SubscriptionRegistry,
  hooks: StreamHooks,
): void {
  let parsed: z.infer<typeof ReorgPayloadSchema>;
  try {
    const raw = JSON.parse(message);
    parsed = ReorgPayloadSchema.parse(raw);
  } catch (err) {
    console.warn('[stream] dropping malformed reorg message', err);
    return;
  }
  // Over-send rather than under-send: every active subscription gets a
  // rewind frame. The client discards events it didn't have.
  const all = registry.allSubscriptions();
  for (const sub of all) {
    hooks.emit(sub.subscriptionId, sub.ws, {
      type: 'rewind',
      subscriptionId: sub.subscriptionId,
      fromBlock: parsed.fromBlock,
      toBlock: parsed.toBlock,
    });
  }
}
