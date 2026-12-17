import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { eq } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  constantTimeHexEqual,
  sha256Hex,
  verifySessionJwt,
  type SessionTokenPayload,
} from '../utils/crypto.js';

export const SESSION_COOKIE_NAME = 'spm_session';

export interface AuthVariables {
  user?: SessionTokenPayload;
  device?: schema.DeviceRow;
}

export function extractBearerToken(c: Context): string | null {
  const auth = c.req.header('authorization');
  if (!auth) return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

function hasValidSessionVersion(db: AppDb, user: SessionTokenPayload): boolean {
  const id = Number(user.sub);
  if (!Number.isInteger(id) || id <= 0) return false;
  const row = db
    .select({ sessionVersion: schema.users.sessionVersion })
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .get();
  if (!row) return false;
  return (user.sv ?? 1) === (row.sessionVersion ?? 1);
}

export function requireUserAuth(
  db: AppDb,
  jwtSecret: string
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE_NAME) || extractBearerToken(c);
    if (!token) {
      return c.json({ ok: false, error: 'Authentication required' }, 401);
    }
    const user = await verifySessionJwt(token, jwtSecret);
    if (!user || !hasValidSessionVersion(db, user)) {
      return c.json({ ok: false, error: 'Invalid or expired session' }, 401);
    }
    c.set('user', user);
    await next();
  };
}

export function requireDeviceAuth(db: AppDb): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const deviceId = c.req.param('device_id');
    const token = extractBearerToken(c);
    if (!deviceId || !token) {
      return c.json({ ok: false, error: 'Missing device Bearer API key' }, 401);
    }

    const dev = db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, deviceId))
      .get();
    if (!dev) {
      return c.json({ ok: false, error: 'Unknown device' }, 401);
    }

    const providedHash = sha256Hex(token);
    if (!constantTimeHexEqual(providedHash, dev.apiKeyHash)) {
      return c.json({ ok: false, error: 'Invalid device API key' }, 401);
    }

    c.set('device', dev);
    await next();
  };
}

/**
 * Allows either an authenticated dashboard user OR any registered device Bearer API key
 * (used for Pull OTA binary downloads).
 */
export function requireDeviceOrUserAuth(
  db: AppDb,
  jwtSecret: string
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const bearer = extractBearerToken(c);

    if (cookieToken) {
      const user = await verifySessionJwt(cookieToken, jwtSecret);
      if (user && hasValidSessionVersion(db, user)) {
        c.set('user', user);
        await next();
        return;
      }
    }

    if (bearer) {
      const user = await verifySessionJwt(bearer, jwtSecret);
      if (user && hasValidSessionVersion(db, user)) {
        c.set('user', user);
        await next();
        return;
      }
      const hash = sha256Hex(bearer);
      const dev = db
        .select()
        .from(schema.devices)
        .where(eq(schema.devices.apiKeyHash, hash))
        .get();
      if (dev) {
        c.set('device', dev);
        await next();
        return;
      }
    }

    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  };
}
