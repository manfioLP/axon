import { serve } from '@hono/node-server';
import 'dotenv/config';
import { Hono } from 'hono';
import { Redis } from 'ioredis';
import pg from 'pg';
import { loadEnv } from './env.js';

const env = loadEnv();

// Construct (but don't connect) the durable clients so the dependency graph
// reflects the intended runtime topology. TODO: wire up in v1.
const _pgConfig: pg.PoolConfig = { connectionString: env.DATABASE_URL };
void _pgConfig;
const _redisCtor = Redis;
void _redisCtor;

const app = new Hono();

app.get('/healthz', (c) =>
  c.json({
    status: 'ok',
    service: 'axon-explorer-api',
    version: '0.0.1',
  }),
);

// TODO: register REST and WebSocket routes. See `docs/ARCHITECTURE.md` §4.

serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.log(
      `[axon-explorer-api] listening on http://localhost:${info.port} (chain ${env.CHAIN_ID}, auth ${env.AUTH_MODE})`,
    );
  },
);
