import Redis from 'ioredis';
import { env } from './config';

export const redisUrl = env('REDIS_URL', 'redis://redis:6379');
let shared: Redis | undefined;
export const newRedis = () => {
  const r = new Redis(redisUrl, { maxRetriesPerRequest: null });
  r.on('error', () => { /* ioredis reconnects by itself */ });
  return r;
};
export const redis = () => (shared ??= newRedis());
