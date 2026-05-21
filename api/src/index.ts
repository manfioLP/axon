import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { OpenAPIHono } from '@hono/zod-openapi';
import { apiReference } from '@scalar/hono-api-reference';
import 'dotenv/config';
import { Redis } from 'ioredis';
import { createPool, maskDatabaseUrl } from './db/pool.js';
import { loadEnv } from './env.js';
import { authMiddleware } from './middleware/auth.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { registerAddressRoutes } from './routes/addresses.js';
import { registerBlockRoutes } from './routes/blocks.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerEventRoutes } from './routes/events.js';
import { registerHealthRoutes } from './routes/healthz.js';
import { registerTransactionRoutes } from './routes/transactions.js';
import { errorResponse } from './schemas/common.js';
import { startRedisSubscriber } from './streaming/redis-subscriber.js';
import { createStreamHandlers, streamRegistry } from './streaming/stream.js';

const env = loadEnv();
const version = '0.0.1';

if (!env.DATABASE_URL) {
  console.error('[axon-explorer-api] DATABASE_URL is required');
  process.exit(1);
}

const pool = createPool(env.DATABASE_URL);

const redis: Redis | null = env.REDIS_URL ? new Redis(env.REDIS_URL, { lazyConnect: true }) : null;
if (redis) {
  redis.connect().catch((err: unknown) => {
    console.warn('[axon-explorer-api] redis connect failed (healthz will report error):', err);
  });
}

// Second Redis connection used exclusively for pub/sub. ioredis (and Redis
// itself) requires a dedicated connection in subscribe mode — you can't run
// regular commands and pub/sub through the same client.
const redisSubscriber: Redis | null = env.REDIS_URL ? new Redis(env.REDIS_URL) : null;

const app = new OpenAPIHono();
// `createNodeWebSocket` is typed against base `Hono`; the OpenAPI subclass is
// runtime-compatible. Cast through unknown to keep the helper.
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({
  app: app as unknown as Parameters<typeof createNodeWebSocket>[0]['app'],
});

// ---------------------------------------------------------------------------
// Cross-cutting middleware
//
// Order: auth → rate limit. Rate limits depend on the resolved tier set by
// the auth middleware. Docs routes (/v1/docs, /v1/openapi.json) bypass both.
// The WebSocket upgrade endpoint goes through both — rate-limiting connection
// opens is enough; we don't rate-limit individual frames on established WS
// connections.

const auth = authMiddleware(env.AUTH_MODE);
const rateLimit = rateLimitMiddleware();

function skipDocs(handler: ReturnType<typeof authMiddleware>) {
  return async (c: Parameters<typeof handler>[0], next: Parameters<typeof handler>[1]) => {
    const path = c.req.path;
    if (path === '/v1/docs' || path === '/v1/openapi.json') return await next();
    return await handler(c, next);
  };
}

app.use('/v1/*', skipDocs(auth));
app.use('/v1/*', skipDocs(rateLimit));

// ---------------------------------------------------------------------------
// Routes

registerHealthRoutes(app, pool, redis, version);
registerEventRoutes(app, pool);
registerBlockRoutes(app, pool);
registerTransactionRoutes(app, pool);
registerAddressRoutes(app, pool);
registerContractRoutes(app, pool);

// ---------------------------------------------------------------------------
// WebSocket /v1/stream

const handlers = createStreamHandlers(pool);

app.get(
  '/v1/stream',
  upgradeWebSocket((_c) => {
    // Connection ID is generated inside onOpen and captured here for the
    // lifetime of this handler instance.
    let connectionId: string | null = null;
    return {
      onOpen(_event, ws) {
        connectionId = handlers.onOpen(ws);
      },
      async onMessage(event, ws) {
        if (!connectionId) return;
        await handlers.onMessage(ws, connectionId, event.data);
      },
      onClose() {
        if (connectionId) handlers.onClose(connectionId);
      },
    };
  }),
);

// ---------------------------------------------------------------------------
// Errors + docs

app.onError((err, c) => {
  const maybeZod = err as unknown as { issues?: unknown };
  if (maybeZod && typeof maybeZod === 'object' && 'issues' in maybeZod) {
    return c.json(
      errorResponse('bad_request', 'request validation failed', {
        issues: maybeZod.issues,
      }),
      400,
    );
  }
  console.error('[axon-explorer-api] unhandled error', err);
  return c.json(errorResponse('internal_error', 'internal server error'), 500);
});

app.doc('/v1/openapi.json', {
  openapi: '3.1.0',
  info: {
    version,
    title: 'Axon Explorer API',
    description:
      'Read-only REST + WebSocket API for the Axon Explorer indexed data. ' +
      'WebSocket endpoint at `ws://<host>/v1/stream` — see `docs/ARCHITECTURE.md` §4.2 for the wire protocol. ' +
      'See `/v1/docs` for an interactive REST reference.',
  },
  servers: [{ url: `http://localhost:${env.API_PORT}`, description: 'Local dev' }],
});

app.get(
  '/v1/docs',
  apiReference({
    spec: { url: '/v1/openapi.json' },
    pageTitle: 'Axon Explorer API',
  }),
);

// ---------------------------------------------------------------------------
// Start

const server = serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.log(
      `[axon-explorer-api] listening on http://localhost:${info.port} (chain ${env.CHAIN_ID})`,
    );
    console.log(`[axon-explorer-api] websocket:  ws://localhost:${info.port}/v1/stream`);
    console.log(`[axon-explorer-api] auth mode:  ${env.AUTH_MODE}`);
    console.log(`[axon-explorer-api] postgres:   ${maskDatabaseUrl(env.DATABASE_URL ?? '')}`);
    console.log(`[axon-explorer-api] OpenAPI:    http://localhost:${info.port}/v1/docs`);
  },
);
injectWebSocket(server);

let stopSubscriber: (() => Promise<void>) | null = null;
if (redisSubscriber) {
  startRedisSubscriber(redisSubscriber, streamRegistry(), {
    emit(_subscriptionId, ws, frame) {
      try {
        // ws is a WSContext; .send only accepts string/ArrayBufferLike
        (ws as { send: (data: string) => void }).send(JSON.stringify(frame));
      } catch (err) {
        console.warn('[stream] emit failed', err);
      }
    },
  })
    .then((stop) => {
      stopSubscriber = stop;
    })
    .catch((err) => {
      console.warn('[axon-explorer-api] redis subscriber failed to start:', err);
    });
}

function shutdown(signal: string): void {
  console.log(`[axon-explorer-api] ${signal} received, shutting down`);
  Promise.allSettled([
    stopSubscriber ? stopSubscriber() : Promise.resolve(),
    pool.end(),
    redis?.quit() ?? Promise.resolve(),
    redisSubscriber?.quit() ?? Promise.resolve(),
  ]).finally(() => {
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
