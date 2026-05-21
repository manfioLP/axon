// Modular auth middleware (see `docs/ARCHITECTURE.md` §7.1).
//
// One of three modes selected at startup via `AUTH_MODE`:
// - `none`: passthrough; everyone is anonymous.
// - `api_keys`: presence of `Authorization: Bearer <key>` shifts the caller
//   to the authenticated tier. Anonymous callers are still allowed; they
//   just get a stricter rate limit.
// - `custom`: load `./custom-auth.ts` if it exists; otherwise warn and behave
//   like `none`.
//
// v1 stubs the key validation against a single hardcoded test value
// (`AXON_TEST_KEY_42`). Real key issuance lives in the user portal (v1.5).

import type { MiddlewareHandler } from 'hono';
import { errorResponse } from '../schemas/common.js';

export type AuthTier = 'anonymous' | 'authenticated';

export interface AuthContext {
  tier: AuthTier;
  apiKey: string | null;
}

export type AuthMode = 'none' | 'api_keys' | 'custom';

// v1 stub. Replace with a real lookup against the (future) `api_keys` table
// when the user portal lands. The signature is intentionally async-ready.
async function validateApiKey(key: string): Promise<AuthContext | null> {
  if (key === 'AXON_TEST_KEY_42') {
    return { tier: 'authenticated', apiKey: key };
  }
  return null;
}

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m?.[1] ? m[1] : null;
}

function passthrough(): MiddlewareHandler {
  return async (c, next) => {
    c.set('auth', { tier: 'anonymous', apiKey: null } as AuthContext);
    await next();
  };
}

function apiKeysMode(): MiddlewareHandler {
  return async (c, next) => {
    const token = bearerToken(c.req.header('Authorization'));
    if (!token) {
      c.set('auth', { tier: 'anonymous', apiKey: null } as AuthContext);
      return await next();
    }
    const validated = await validateApiKey(token);
    if (!validated) {
      return c.json(errorResponse('invalid_api_key', 'API key is not valid'), 401);
    }
    c.set('auth', validated);
    await next();
  };
}

function customMode(): MiddlewareHandler {
  // The `custom` mode is a hook for operators to drop in their own middleware
  // at `api/src/middleware/custom-auth.ts`. We don't dynamically import it in
  // v1 — that would require an async setup phase before serving. Until that
  // arrives, log once and behave like `none`.
  console.warn(
    '[auth] AUTH_MODE=custom is set but custom-auth.ts is not wired up in v1; behaving like AUTH_MODE=none',
  );
  return passthrough();
}

export function authMiddleware(mode: AuthMode): MiddlewareHandler {
  switch (mode) {
    case 'none':
      return passthrough();
    case 'api_keys':
      return apiKeysMode();
    case 'custom':
      return customMode();
  }
}
