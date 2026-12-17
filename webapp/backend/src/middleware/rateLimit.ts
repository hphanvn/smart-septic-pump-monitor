import type { MiddlewareHandler } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  keyPrefix?: string;
  trustProxy?: boolean;
}): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();

  // Periodically prune expired buckets to avoid unbounded memory growth.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets.entries()) {
      if (b.resetAt <= now) buckets.delete(k);
    }
  }, Math.max(options.windowMs, 30_000));
  timer.unref?.();

  return async (c, next) => {
    let remoteIp = 'local';
    try {
      const info = getConnInfo(c);
      if (info?.remote?.address) {
        remoteIp = info.remote.address;
      }
    } catch {
      // Fallback for in-memory test requests without Node incoming socket
    }
    const ip = options.trustProxy
      ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
        c.req.header('x-real-ip') ||
        remoteIp
      : remoteIp;
    const key = `${options.keyPrefix || 'rl'}:${ip}`;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      return c.json({ ok: false, error: 'Too many requests' }, 429);
    }
    await next();
  };
}
