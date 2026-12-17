import fs from 'node:fs';
import { serve } from '@hono/node-server';
import { loadEnv } from './config.js';
import { initDatabase } from './db/index.js';
import { createApp } from './app.js';
import { startOfflineMonitor } from './services/offlineMonitor.js';
import { startReportScheduler } from './services/reportScheduler.js';

const env = loadEnv();
fs.mkdirSync(env.otaDir, { recursive: true });

if (process.env.NODE_ENV === 'production') {
  if (
    env.jwtSecret === 'dev-insecure-jwt-secret-change-in-production-32chars' ||
    env.jwtSecret.length < 32
  ) {
    console.error(
      '[FATAL] In production, JWT_SECRET must be set to a random secret at least 32 characters long.'
    );
    process.exit(1);
  }
  if (
    (env.adminPassword === 'changeme123' || env.adminPassword.length < 10) &&
    process.env.ALLOW_DEFAULT_CREDS !== 'true'
  ) {
    console.error(
      '[FATAL] In production, ADMIN_PASSWORD must be changed from the default and be at least 10 characters (or set ALLOW_DEFAULT_CREDS=true).'
    );
    process.exit(1);
  }
} else if (env.adminPassword === 'changeme123') {
  console.warn('[WARN] Using default ADMIN_PASSWORD. Set ADMIN_PASSWORD and JWT_SECRET in .env!');
}

const dbCtx = initDatabase(env.dbPath, env.adminUsername, env.adminPassword);
const app = createApp(dbCtx, env);
const offlineTimer = startOfflineMonitor(dbCtx.db);
const reportTimer = startReportScheduler(dbCtx);

const server = serve(
  {
    fetch: app.fetch,
    hostname: env.host,
    port: env.port,
  },
  (info) => {
    console.log(
      `Smart Pump Monitor Web App listening on http://${info.address}:${info.port} (DB: ${env.dbPath})`
    );
  }
);

function shutdown() {
  clearInterval(offlineTimer);
  clearInterval(reportTimer);
  server.close();
  dbCtx.sqlite.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
