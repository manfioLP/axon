// Per-tier rate limiting.
//
// In-memory token bucket. Single-instance only — fine for v1's single VPS
// reference deployment. When/if we go multi-instance, swap this for a
// Redis-backed counter (see `docs/ARCHITECTURE.md` §3.4).
//
// Limits (from API-PROMPTS.md §6):
//   - Anonymous tier: 60 req/min per IP
//   - Authenticated tier: 600 req/min per API key

import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';
import { errorResponse } from '../schemas/common.js';
import type { AuthContext } from './auth.js';

interface Bucket {
  tokens: number;
  refilledAt: number;
}

export interface RateLimitOptions {
  anonymousPerMinute?: number;
  authenticatedPerMinute?: number;
}

const DEFAULTS: Required<RateLimitOptions> = {
  anonymousPerMinute: 60,
  authenticatedPerMinute: 600,
};

export function rateLimitMiddleware(opts: RateLimitOptions = {}): MiddlewareHandler {
  const limits = { ...DEFAULTS, ...opts };
  const buckets = new Map<string, Bucket>();
  const REFILL_MS = 60_000;

  return async (c, next) => {
    const auth = c.get('auth') as AuthContext | undefined;
    const tier = auth?.tier ?? 'anonymous';
    const limit =
      tier === 'authenticated' ? limits.authenticatedPerMinute : limits.anonymousPerMinute;
    const key = bucketKey(c, auth);

    const now = Date.now();
    const bucket = buckets.get(key) ?? { tokens: limit, refilledAt: now };
    if (now - bucket.refilledAt >= REFILL_MS) {
      bucket.tokens = limit;
      bucket.refilledAt = now;
    }

    if (bucket.tokens <= 0) {
      const retryAfterSec = Math.ceil((REFILL_MS - (now - bucket.refilledAt)) / 1000);
      c.header('Retry-After', String(Math.max(retryAfterSec, 1)));
      c.header('X-RateLimit-Limit', String(limit));
      c.header('X-RateLimit-Remaining', '0');
      buckets.set(key, bucket);
      return c.json(
        errorResponse('rate_limited', `rate limit exceeded (${limit} req/min for tier=${tier})`),
        429,
      );
    }

    bucket.tokens -= 1;
    buckets.set(key, bucket);
    c.header('X-RateLimit-Limit', String(limit));
    c.header('X-RateLimit-Remaining', String(bucket.tokens));
    await next();
  };
}

function bucketKey(c: Context, auth: AuthContext | undefined): string {
  if (auth?.tier === 'authenticated' && auth.apiKey) {
    return `key:${auth.apiKey}`;
  }
  try {
    const info = getConnInfo(c);
    return `ip:${info.remote.address ?? 'unknown'}`;
  } catch {
    return 'ip:unknown';
  }
}
