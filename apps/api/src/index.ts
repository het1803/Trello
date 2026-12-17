import path from 'path';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import '@trello/shared';
import { prisma } from './lib/prisma';
import { redis } from './lib/redis';

// Load package-local .env first, then fallback to monorepo root .env
dotenv.config({ quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const app = express();
const port = Number(process.env.PORT) || 4000;
const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:3000';

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  }),
);
app.use(express.json());

const HEALTH_TIMEOUT_MS = 2000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} health check timed out after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

app.get('/health', async (_req: Request, res: Response) => {
  const [pgResult, redisResult] = await Promise.allSettled([
    withTimeout(prisma.$queryRaw`SELECT 1`, HEALTH_TIMEOUT_MS, 'PostgreSQL'),
    withTimeout(redis.ping(), HEALTH_TIMEOUT_MS, 'Redis'),
  ]);

  const postgresUp = pgResult.status === 'fulfilled';
  const redisUp = redisResult.status === 'fulfilled' && redisResult.value === 'PONG';

  const services = {
    postgres: postgresUp ? 'up' : 'down',
    redis: redisUp ? 'up' : 'down',
  };

  const timestamp = new Date().toISOString();

  if (postgresUp && redisUp) {
    res.status(200).json({
      status: 'ok',
      services,
      timestamp,
    });
    return;
  }

  const errors: Record<string, string> = {};
  if (!postgresUp) {
    errors.postgres =
      pgResult.status === 'rejected'
        ? pgResult.reason instanceof Error
          ? pgResult.reason.message
          : String(pgResult.reason)
        : 'PostgreSQL check failed';
  }
  if (!redisUp) {
    errors.redis =
      redisResult.status === 'rejected'
        ? redisResult.reason instanceof Error
          ? redisResult.reason.message
          : String(redisResult.reason)
        : `Unexpected Redis PING response: ${String(redisResult.value)}`;
  }

  res.status(503).json({
    status: 'error',
    services,
    errors,
    timestamp,
  });
});

const server = app.listen(port, () => {
  console.log(`[api] Server listening on http://localhost:${port}`);
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`[api] Received ${signal}, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[api] Forced shutdown after timeout');
    process.exit(1);
  }, 5000);
  forceExitTimer.unref();

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    console.error('[api] Error closing HTTP server:', err);
  }

  await Promise.allSettled([
    prisma.$disconnect().catch((err) => {
      console.error('[api] Error disconnecting Prisma:', err);
    }),
    redis
      .quit()
      .catch(() => {
        redis.disconnect();
      }),
  ]);

  clearTimeout(forceExitTimer);
  console.log('[api] Shutdown complete');
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
