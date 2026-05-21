import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type { Redis } from 'ioredis';
import type pg from 'pg';

const HealthSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    service: z.literal('axon-explorer-api'),
    version: z.string(),
    postgres: z.enum(['ok', 'error']),
    redis: z.enum(['ok', 'error', 'unknown']),
    indexerHeadBlock: z.number().int().nullable(),
    latestEventAt: z.string().datetime().nullable(),
  })
  .openapi('HealthResponse');

const route = createRoute({
  method: 'get',
  path: '/v1/healthz',
  tags: ['Meta'],
  summary: 'Service health check',
  description: 'Returns connectivity and freshness signals. Suitable for load-balancer probes.',
  responses: {
    200: {
      content: { 'application/json': { schema: HealthSchema } },
      description: 'Health snapshot',
    },
  },
});

export function registerHealthRoutes(
  app: OpenAPIHono,
  pool: pg.Pool,
  redis: Redis | null,
  version: string,
) {
  app.openapi(route, async (c) => {
    let postgresStatus: 'ok' | 'error' = 'error';
    let indexerHeadBlock: number | null = null;
    let latestEventAt: string | null = null;
    try {
      const headRes = await pool.query<{ head: string | null; ts: Date | null }>(
        'SELECT MAX(block_number)::text AS head, MAX(block_timestamp) AS ts FROM events',
      );
      postgresStatus = 'ok';
      indexerHeadBlock = headRes.rows[0]?.head ? Number(headRes.rows[0].head) : null;
      latestEventAt = headRes.rows[0]?.ts ? headRes.rows[0].ts.toISOString() : null;
    } catch (err) {
      console.error('[healthz] postgres probe failed', err);
    }

    let redisStatus: 'ok' | 'error' | 'unknown' = 'unknown';
    if (redis) {
      try {
        const pong = await redis.ping();
        redisStatus = pong === 'PONG' ? 'ok' : 'error';
      } catch {
        redisStatus = 'error';
      }
    }

    const overall: 'ok' | 'degraded' = postgresStatus === 'ok' ? 'ok' : 'degraded';

    return c.json(
      {
        status: overall,
        service: 'axon-explorer-api' as const,
        version,
        postgres: postgresStatus,
        redis: redisStatus,
        indexerHeadBlock,
        latestEventAt,
      },
      200,
    );
  });
}
