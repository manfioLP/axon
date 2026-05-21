// WebSocket endpoint at `/v1/stream`.
//
// Per-connection state lives in a `ConnectionState` map keyed by a generated
// connection ID. The registry handles cross-connection fan-out.
//
// Idle timeout: 5 minutes without an incoming frame closes the connection.

import { randomUUID } from 'node:crypto';
import type { WSContext, WSMessageReceive } from 'hono/ws';
import type pg from 'pg';
import { ZodError } from 'zod';
import { hexToBuffer } from '../db/binders.js';
import { type EventRow, mapEventRow } from '../db/mappers.js';
import {
  InvalidCursorError,
  decodeCursor,
  encodeCursor,
  errorResponse,
} from '../schemas/common.js';
import {
  type AddressFilter,
  ClientFrameSchema,
  type ContractFilter,
  type ServerFrame,
  isAddressFilter,
  isContractFilter,
} from './protocol.js';
import { type Subscription, SubscriptionRegistry } from './registry.js';

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const REPLAY_LIMIT = 1000;

interface ConnectionState {
  connectionId: string;
  ws: WSContext;
  lastSeenAt: number;
  timer: NodeJS.Timeout;
}

const states = new Map<string, ConnectionState>();

export function streamRegistry(): SubscriptionRegistry {
  if (!sharedRegistry) sharedRegistry = new SubscriptionRegistry();
  return sharedRegistry;
}
let sharedRegistry: SubscriptionRegistry | null = null;

function sendFrame(ws: WSContext, frame: ServerFrame): void {
  try {
    ws.send(JSON.stringify(frame));
  } catch (err) {
    console.warn('[stream] send failed', err);
  }
}

function resetIdle(state: ConnectionState): void {
  state.lastSeenAt = Date.now();
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    try {
      state.ws.close(1000, 'idle timeout');
    } catch {
      /* ignore */
    }
  }, IDLE_TIMEOUT_MS);
}

export interface StreamHandlers {
  onOpen: (ws: WSContext) => string; // returns connection id
  onMessage: (ws: WSContext, connectionId: string, message: WSMessageReceive) => Promise<void>;
  onClose: (connectionId: string) => void;
}

export function createStreamHandlers(pool: pg.Pool): StreamHandlers {
  const registry = streamRegistry();

  return {
    onOpen(ws) {
      const connectionId = randomUUID();
      const state: ConnectionState = {
        connectionId,
        ws,
        lastSeenAt: Date.now(),
        timer: setTimeout(() => {
          try {
            ws.close(1000, 'idle timeout');
          } catch {
            /* ignore */
          }
        }, IDLE_TIMEOUT_MS),
      };
      states.set(connectionId, state);
      console.log(`[stream] connection ${connectionId} opened`);
      return connectionId;
    },

    async onMessage(ws, connectionId, message) {
      const state = states.get(connectionId);
      if (state) resetIdle(state);

      let parsed: unknown;
      try {
        parsed = JSON.parse(typeof message === 'string' ? message : message.toString());
      } catch {
        sendFrame(ws, {
          type: 'error',
          code: 'invalid_frame',
          message: 'frame is not valid JSON',
        });
        return;
      }

      const result = ClientFrameSchema.safeParse(parsed);
      if (!result.success) {
        sendFrame(ws, {
          type: 'error',
          code: 'invalid_frame',
          message: 'frame did not match the wire protocol',
        });
        return;
      }
      const frame = result.data;

      if (frame.type === 'ping') {
        sendFrame(ws, { type: 'pong' });
        return;
      }

      if (frame.type === 'unsubscribe') {
        const sub = registry.removeOne(connectionId, frame.id);
        if (sub) sendFrame(ws, { type: 'unsubscribed', id: frame.id });
        else
          sendFrame(ws, {
            type: 'error',
            subscriptionId: frame.id,
            code: 'unknown_subscription',
            message: 'no subscription with that id on this connection',
          });
        return;
      }

      // subscribe
      const subscription: Subscription = isContractFilter(frame.filter)
        ? {
            kind: 'contract',
            ws,
            connectionId,
            subscriptionId: frame.id,
            filter: frame.filter as ContractFilter,
          }
        : isAddressFilter(frame.filter)
          ? {
              kind: 'address',
              ws,
              connectionId,
              subscriptionId: frame.id,
              filter: frame.filter as AddressFilter,
            }
          : (() => {
              throw new Error('unreachable: filter validated by Zod');
            })();

      registry.add(subscription);

      let resumeCursor: string | null = null;
      if (frame.cursor) {
        try {
          const decoded = decodeCursor(frame.cursor);
          await replayFromCursor(pool, ws, subscription, decoded);
          resumeCursor = frame.cursor;
        } catch (err) {
          if (err instanceof InvalidCursorError) {
            sendFrame(ws, {
              type: 'error',
              subscriptionId: frame.id,
              code: 'invalid_cursor',
              message: 'cursor could not be decoded; subscription opened without replay',
            });
          } else {
            console.warn('[stream] replay error', err);
            sendFrame(ws, {
              type: 'error',
              subscriptionId: frame.id,
              code: 'replay_failed',
              message: 'historical replay failed; subscription opened without replay',
            });
          }
        }
      }

      sendFrame(ws, { type: 'subscribed', id: frame.id, cursor: resumeCursor });
    },

    onClose(connectionId) {
      const state = states.get(connectionId);
      if (state) clearTimeout(state.timer);
      states.delete(connectionId);
      const removed = registry.removeConnection(connectionId);
      console.log(
        `[stream] connection ${connectionId} closed (released ${removed.length} subscriptions)`,
      );
    },
  };
}

async function replayFromCursor(
  pool: pg.Pool,
  ws: WSContext,
  subscription: Subscription,
  cursor: { b: number; l: number },
): Promise<void> {
  // We replay events from `(cursor.b, cursor.l]` to "now", in ascending order
  // so cursors advance monotonically client-side. Capped at REPLAY_LIMIT so a
  // client with a very stale cursor doesn't blow up the server. The client
  // can then ask the REST API to backfill further if needed.

  const params: unknown[] = [cursor.b, cursor.l];
  const where: string[] = ['(block_number, log_index) > ($1::bigint, $2::int)'];

  if (subscription.kind === 'contract') {
    params.push(hexToBuffer(subscription.filter.contractAddress));
    where.push(`contract_address = $${params.length}`);
    if (subscription.filter.eventName) {
      params.push(subscription.filter.eventName);
      where.push(`event_name = $${params.length}`);
    }
    if (subscription.filter.status?.length) {
      params.push(subscription.filter.status);
      where.push(`status::text = ANY($${params.length}::text[])`);
    }
  } else {
    params.push(hexToBuffer(subscription.filter.address));
    const p = params.length;
    where.push(`(
      contract_address = $${p}
      OR (array_length(raw_topics, 1) >= 2 AND substring(raw_topics[2] from 13 for 20) = $${p})
      OR (array_length(raw_topics, 1) >= 3 AND substring(raw_topics[3] from 13 for 20) = $${p})
      OR (array_length(raw_topics, 1) >= 4 AND substring(raw_topics[4] from 13 for 20) = $${p})
    )`);
    if (subscription.filter.status?.length) {
      params.push(subscription.filter.status);
      where.push(`status::text = ANY($${params.length}::text[])`);
    }
  }

  params.push(REPLAY_LIMIT);

  const sql = `
    SELECT chain_id, block_number, block_timestamp, transaction_hash,
           transaction_index, log_index, contract_address, event_signature,
           event_name, decoded_params, status, decode_confidence
    FROM events
    WHERE ${where.join(' AND ')}
    ORDER BY block_number ASC, log_index ASC
    LIMIT $${params.length}
  `;

  const result = await pool.query<EventRow>(sql, params);
  for (const row of result.rows) {
    const event = mapEventRow(row);
    sendFrame(ws, {
      type: 'event',
      subscriptionId: subscription.subscriptionId,
      cursor: encodeCursor(event.blockNumber, event.logIndex),
      event,
    });
  }
  console.log(
    `[stream] replayed ${result.rows.length} events for subscription ${subscription.subscriptionId}`,
  );
}

// Suppress unused exports warning in lint output.
void errorResponse;
