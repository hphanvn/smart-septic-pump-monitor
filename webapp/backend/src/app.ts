import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { serveStatic } from '@hono/node-server/serve-static';
import type { AppEnv } from './config.js';
import type { DbContext } from './db/index.js';
import { SESSION_COOKIE_NAME } from './middleware/auth.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { createDashboardApiRoutes } from './routes/dashboardApi.js';
import { createDeviceApiRoutes } from './routes/deviceApi.js';

function buildAllowedOriginCheck(env: AppEnv) {
  const allowed = new Set<string>(env.corsOrigins);
  try {
    allowed.add(new URL(env.publicBaseUrl).origin);
  } catch {
    // ignore malformed publicBaseUrl
  }
  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
    allowed.add(`http://localhost:${env.port}`);
    allowed.add(`http://127.0.0.1:${env.port}`);
  }

  return (origin: string, hostHeader?: string): boolean => {
    if (allowed.has(origin)) return true;
    try {
      const u = new URL(origin);
      if (hostHeader && u.host.toLowerCase() === hostHeader.toLowerCase()) {
        return true;
      }
      // In local LAN dev/self-hosted mode, allow same host port on LAN IPv4 addresses
      if (
        process.env.NODE_ENV !== 'production' &&
        u.port === '5173' &&
        /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)
      ) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };
}

export function createApp(ctx: DbContext, env: AppEnv): Hono {
  const app = new Hono();
  const isOriginAllowed = buildAllowedOriginCheck(env);

  // Security headers across all HTTP responses
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    );
  });

  // Explicit CORS allowlist (never reflect arbitrary third-party origins with credentials)
  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => {
        if (!origin) return '';
        return isOriginAllowed(origin, c.req.header('host')) ? origin : '';
      },
      credentials: true,
    })
  );

  // CSRF check for cookie-authenticated state-changing dashboard requests
  app.use('/api/v1/*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
      const hasBearer = /^Bearer\s+/i.test(c.req.header('authorization') || '');
      const hasSessionCookie = Boolean(getCookie(c, SESSION_COOKIE_NAME));
      if (!hasBearer && hasSessionCookie) {
        const origin = c.req.header('origin');
        const secFetch = c.req.header('sec-fetch-site');
        const host = c.req.header('host');
        if (secFetch === 'cross-site') {
          return c.json({ ok: false, error: 'Cross-site request rejected' }, 403);
        }
        if (origin && !isOriginAllowed(origin, host)) {
          return c.json({ ok: false, error: 'Cross-origin request rejected' }, 403);
        }
        const ct = (c.req.header('content-type') || '').toLowerCase();
        if (ct.startsWith('application/x-www-form-urlencoded') || ct.startsWith('text/plain')) {
          return c.json({ ok: false, error: 'Unsupported content-type for cookie auth' }, 403);
        }
      }
    }
    await next();
  });

  // Global generous API rate limiter (protects against runaway loops)
  app.use(
    '/api/*',
    createRateLimiter({ windowMs: 60_000, max: 600, keyPrefix: 'api', trustProxy: env.trustProxy })
  );

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'smart-power-monitor',
      server_epoch: Math.floor(Date.now() / 1000),
    })
  );

  // Mount Device API + Dashboard API under /api/v1
  app.route('/api/v1', createDeviceApiRoutes(ctx, env));
  app.route('/api/v1', createDashboardApiRoutes(ctx, env));

  // Serve built React frontend in production if publicDir exists
  if (fs.existsSync(env.publicDir)) {
    const relPublic = path.relative(process.cwd(), env.publicDir) || './public';
    app.use('/*', serveStatic({ root: relPublic }));
    app.get('*', (c) => {
      const idx = path.join(env.publicDir, 'index.html');
      if (fs.existsSync(idx)) {
        return c.html(fs.readFileSync(idx, 'utf8'));
      }
      return c.text('Not Found', 404);
    });
  }

  return app;
}
