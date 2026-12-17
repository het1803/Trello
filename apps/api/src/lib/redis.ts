import path from 'path';
import dotenv from 'dotenv';
import Redis from 'ioredis';

dotenv.config({ quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../../../.env'), quiet: true });

const globalForRedis = globalThis as unknown as {
  redis: Redis | undefined;
};

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

function createRedisClient(): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 200, 2000),
  });

  client.on('error', (err) => {
    console.error('[redis] connection error:', err.message);
  });

  return client;
}

export const redis = globalForRedis.redis ?? createRedisClient();

if (process.env.NODE_ENV !== 'production') {
  globalForRedis.redis = redis;
}
