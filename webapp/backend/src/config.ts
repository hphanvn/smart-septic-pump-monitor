import path from 'node:path';

export interface AppEnv {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  otaDir: string;
  publicDir: string;
  publicBaseUrl: string;
  jwtSecret: string;
  adminUsername: string;
  adminPassword: string;
  cookieSecure: boolean;
  corsOrigins: string[];
  trustProxy: boolean;
}

export function loadEnv(): AppEnv {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  const dbPath = process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : path.join(dataDir, 'pump-monitor.db');
  const otaDir = process.env.OTA_DIR
    ? path.resolve(process.env.OTA_DIR)
    : path.join(dataDir, 'ota');
  const publicDir = process.env.PUBLIC_DIR
    ? path.resolve(process.env.PUBLIC_DIR)
    : path.resolve(process.cwd(), 'public');

  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const publicBaseUrl = (
    process.env.PUBLIC_BASE_URL || `http://localhost:${port}`
  ).replace(/\/+$/, '');

  const corsOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    port,
    host,
    dataDir,
    dbPath,
    otaDir,
    publicDir,
    publicBaseUrl,
    jwtSecret:
      process.env.JWT_SECRET ||
      'dev-insecure-jwt-secret-change-in-production-32chars',
    adminUsername: process.env.ADMIN_USERNAME || 'admin',
    adminPassword: process.env.ADMIN_PASSWORD || 'changeme123',
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    corsOrigins,
    trustProxy: process.env.TRUST_PROXY === 'true',
  };
}
