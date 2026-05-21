// One shared WebSocket per Axon instance, multiplexed across subscriptions.
//
// On reconnect, every active subscription re-sends its `subscribe` frame with
// its last-seen cursor; the server replays missed events then resumes live
// streaming (see `docs/ARCHITECTURE.md` §4.2).
//
// We rely on `globalThis.WebSocket` — present in browsers and in Node 22+.
// SDK consumers on older Node need to polyfill (`ws` / `isows`).

import { AxonError } from './errors.js';
import type {
  AddressFilter,
  ContractFilter,
  EventHandler,
  Subscription,
  SubscriptionEvents,
} from './subscriptions.js';
import type { Event } from './types.js';

type AnyFilter = ContractFilter | AddressFilter;
type MetaHandler<K extends keyof SubscriptionEvents> = (payload: SubscriptionEvents[K]) => void;

interface ActiveSub {
  id: string;
  filter: AnyFilter;
  eventHandler: EventHandler;
  metaHandlers: { rewind: Set<MetaHandler<'rewind'>>; gap: Set<MetaHandler<'gap'>> };
  lastCursor: string | null;
  closed: boolean;
}

export interface WsManagerOptions {
  wsUrl: string;
  apiKey?: string;
  autoReconnect?: boolean;
  maxReconnectDelayMs?: number;
}

const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;
const INITIAL_RECONNECT_DELAY_MS = 500;

export class WsManager {
  private readonly opts: Required<WsManagerOptions>;
  private ws: WebSocket | null = null;
  private subs = new Map<string, ActiveSub>();
  private reconnectAttempt = 0;
  private connectPromise: Promise<void> | null = null;
  private stopped = false;
  private subCounter = 0;

  constructor(opts: WsManagerOptions) {
    this.opts = {
      wsUrl: opts.wsUrl,
      apiKey: opts.apiKey ?? '',
      autoReconnect: opts.autoReconnect ?? true,
      maxReconnectDelayMs: opts.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS,
    };
  }

  subscribe(filter: AnyFilter, handler: EventHandler): Subscription {
    const id = `sub-${++this.subCounter}-${Date.now().toString(36)}`;
    const active: ActiveSub = {
      id,
      filter,
      eventHandler: handler,
      metaHandlers: { rewind: new Set(), gap: new Set() },
      lastCursor: null,
      closed: false,
    };
    this.subs.set(id, active);

    this.ensureConnected()
      .then(() => this.sendSubscribe(active))
      .catch((err) => {
        if (active.closed) return;
        console.warn('[axon-sdk] subscribe failed, will retry on reconnect:', err);
      });

    return {
      close: async () => {
        active.closed = true;
        this.subs.delete(id);
        try {
          this.sendRaw({ type: 'unsubscribe', id });
        } catch {
          // socket may already be closed; the server will release on close
        }
        if (this.subs.size === 0) {
          // Last subscription gone — close the underlying socket so we
          // don't keep an idle connection alive.
          this.stop();
        }
      },
      on: <K extends keyof SubscriptionEvents>(
        event: K,
        h: (payload: SubscriptionEvents[K]) => void,
      ) => {
        if (event === 'rewind') {
          active.metaHandlers.rewind.add(h as MetaHandler<'rewind'>);
        } else if (event === 'gap') {
          active.metaHandlers.gap.add(h as MetaHandler<'gap'>);
        }
      },
    };
  }

  stop(): void {
    this.stopped = true;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.stopped) throw new AxonError('WebSocket manager stopped');
    if (this.ws && this.ws.readyState === 1 /* OPEN */) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this.connect();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
      if (!WS) {
        reject(
          new AxonError(
            'globalThis.WebSocket is not available. Use Node 22+ or polyfill (e.g. `ws`).',
          ),
        );
        return;
      }
      const url = this.urlWithKey();
      const ws = new WS(url);

      ws.addEventListener('open', () => {
        this.reconnectAttempt = 0;
        this.ws = ws;
        // Re-subscribe everything with last-seen cursors.
        for (const sub of this.subs.values()) {
          if (!sub.closed) this.sendSubscribe(sub);
        }
        resolve();
      });
      ws.addEventListener('message', (ev) => this.handleMessage(ev.data));
      ws.addEventListener('error', (ev) => {
        console.warn('[axon-sdk] WebSocket error', ev);
      });
      ws.addEventListener('close', () => {
        this.ws = null;
        if (this.stopped) return;
        if (!this.opts.autoReconnect) return;
        this.scheduleReconnect(reject);
      });
    });
  }

  private scheduleReconnect(rejectInitial?: (err: Error) => void): void {
    if (this.stopped) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(
      INITIAL_RECONNECT_DELAY_MS * 2 ** (this.reconnectAttempt - 1),
      this.opts.maxReconnectDelayMs,
    );
    setTimeout(() => {
      if (this.stopped) return;
      this.connect().catch((err) => {
        // Initial reject only fires once; later failures are silent retries.
        if (this.reconnectAttempt === 1 && rejectInitial) rejectInitial(err);
        this.scheduleReconnect();
      });
    }, delay);
  }

  private handleMessage(raw: unknown): void {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as ServerFrame;
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    switch (frame.type) {
      case 'event': {
        const sub = this.subs.get(frame.subscriptionId);
        if (!sub || sub.closed) return;
        sub.lastCursor = frame.cursor;
        try {
          sub.eventHandler(frame.event);
        } catch (err) {
          console.warn('[axon-sdk] event handler threw', err);
        }
        return;
      }
      case 'rewind': {
        const sub = this.subs.get(frame.subscriptionId);
        if (!sub || sub.closed) return;
        for (const h of sub.metaHandlers.rewind) {
          try {
            h({ fromBlock: frame.fromBlock, toBlock: frame.toBlock });
          } catch (err) {
            console.warn('[axon-sdk] rewind handler threw', err);
          }
        }
        return;
      }
      case 'error': {
        if (frame.subscriptionId) {
          console.warn(
            `[axon-sdk] server error for subscription ${frame.subscriptionId}: ${frame.code} — ${frame.message}`,
          );
        } else {
          console.warn(`[axon-sdk] server error: ${frame.code} — ${frame.message}`);
        }
        return;
      }
      default:
        // 'subscribed', 'unsubscribed', 'pong' are no-ops for the consumer API.
        return;
    }
  }

  private sendSubscribe(sub: ActiveSub): void {
    const frame: Record<string, unknown> = {
      type: 'subscribe',
      id: sub.id,
      filter: sub.filter,
    };
    if (sub.lastCursor) frame.cursor = sub.lastCursor;
    this.sendRaw(frame);
  }

  private sendRaw(frame: unknown): void {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(frame));
    }
  }

  private urlWithKey(): string {
    if (!this.opts.apiKey) return this.opts.wsUrl;
    const u = new URL(this.opts.wsUrl);
    // WebSocket doesn't support custom headers in the browser; we pass the
    // key as a query parameter so the server can read it from the upgrade
    // request. (The API ignores this for now; revisit when auth is enforced
    // on /v1/stream.)
    u.searchParams.set('apiKey', this.opts.apiKey);
    return u.toString();
  }
}

type ServerFrame =
  | { type: 'event'; subscriptionId: string; cursor: string; event: Event }
  | { type: 'rewind'; subscriptionId: string; fromBlock: number; toBlock: number }
  | { type: 'subscribed'; id: string; cursor: string | null }
  | { type: 'unsubscribed'; id: string }
  | { type: 'pong' }
  | { type: 'error'; subscriptionId?: string; code: string; message: string };
