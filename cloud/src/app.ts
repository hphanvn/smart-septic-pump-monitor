import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createDeviceRoutes } from './routes/device.js';
import { createPortalRoutes } from './routes/portal.js';
import { isOriginAllowed, type CloudEnv } from './types.js';
import { renderPortalHtml } from './ui/portalHtml.js';
import {
  ICON_192_PNG,
  ICON_512_PNG,
  renderManifestJson,
  SERVICE_WORKER_JS,
} from './ui/pwaAssets.js';

export interface CloudAppOptions {
  fetchImpl?: typeof fetch;
}

export function createCloudApp(opts: CloudAppOptions = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const app = new Hono<{ Bindings: CloudEnv }>();

  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => {
        if (!origin) return '*';
        return isOriginAllowed(origin, c.req.url, c.env) ? origin : '';
      },
      credentials: true,
    })
  );

  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'smart-pump-cloud',
      server_epoch: Math.floor(Date.now() / 1000),
    })
  );

  app.get('/', (c) => {
    const hasTok = Boolean(c.req.query('token'));
    c.header(
      'Cache-Control',
      hasTok ? 'no-store' : 'public, max-age=60, stale-while-revalidate=300'
    );
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    try {
      if (new URL(c.req.url).protocol === 'https:') {
        c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    } catch {
      // ignore invalid url
    }
    return c.html(renderPortalHtml(c.env?.APP_NAME || 'Smart Pump Cloud'));
  });

  app.get('/manifest.webmanifest', (c) => {
    c.header('Cache-Control', 'public, max-age=3600');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(renderManifestJson(c.env?.APP_NAME || 'Smart Pump Cloud'), 200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
    });
  });

  app.get('/sw.js', (c) => {
    c.header('Cache-Control', 'no-cache');
    c.header('Service-Worker-Allowed', '/');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(SERVICE_WORKER_JS, 200, {
      'Content-Type': 'application/javascript; charset=utf-8',
    });
  });

  app.get('/icon-192.png', (c) => {
    c.header('Cache-Control', 'public, max-age=86400');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(ICON_192_PNG, 200, { 'Content-Type': 'image/png' });
  });

  app.get('/icon-512.png', (c) => {
    c.header('Cache-Control', 'public, max-age=86400');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(ICON_512_PNG, 200, { 'Content-Type': 'image/png' });
  });

  app.get('/apple-touch-icon.png', (c) => {
    c.header('Cache-Control', 'public, max-age=86400');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(ICON_192_PNG, 200, { 'Content-Type': 'image/png' });
  });

  app.route('/api/v1', createDeviceRoutes(fetchImpl));
  app.route('/api/v1', createPortalRoutes(fetchImpl));

  return app;
}
