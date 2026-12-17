import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { AppEnv } from '../config.js';
import {
  type DbContext,
  getGlobalSettings,
  type GlobalAppSettings,
  saveGlobalSettings,
} from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  requireUserAuth,
  SESSION_COOKIE_NAME,
  type AuthVariables,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import {
  detectServerNetworkInfo,
  discoverLanPlugs,
  ianaToPosixTz,
  isValidIanaTimezone,
  pickBestServerUrlForTargetIp,
  probePlugAtIp,
} from '../services/lanDiscovery.js';
import { dispatchAlertNotifications, validateOutboundUrl } from '../services/notifier.js';
import {
  computeDeviceHealth,
  computeTouBreakdown,
  extractMaintenanceConfig,
  getTouTier,
} from '../services/pumpHealth.js';
import {
  buildPeriodicReport,
  type ReportPeriod,
  sendPeriodicReportNow,
} from '../services/reportScheduler.js';
import { floorToDay, floorToMonth } from '../services/rollups.js';
import {
  generateApiKey,
  generateCommandId,
  hashPassword,
  md5Hex,
  sha256Hex,
  signSessionJwt,
  verifyPassword,
} from '../utils/crypto.js';

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
});

const createDeviceSchema = z.object({
  id: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Device ID may only contain letters, numbers, - and _'),
  name: z.string().min(1).max(64),
  board: z.string().min(1).max(32).default('sonoff_s31'),
});

const updateDeviceSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  board: z.string().min(1).max(32).optional(),
});

const enqueueCommandSchema = z.object({
  type: z.enum([
    'RELAY_ON',
    'RELAY_OFF',
    'RESET_LOCKOUT',
    'UPDATE_CONFIG',
    'UPDATE_CALIBRATION',
    'TRIGGER_OTA',
    'REBOOT',
    'SET_TIMER',
  ]),
  payload: z.record(z.unknown()).default({}),
});

const deployOtaSchema = z.object({
  device_ids: z.array(z.string().min(1)).min(1),
  base_url: z.string().url().optional(),
});

const SECRET_MASK = '••••••••';

function maskGlobalSettings(s: GlobalAppSettings): GlobalAppSettings {
  const mask = (v: string) => (v ? SECRET_MASK : '');
  return {
    ...s,
    webhooks: {
      ntfy: { ...s.webhooks.ntfy, token: mask(s.webhooks.ntfy.token) },
      pushover: {
        ...s.webhooks.pushover,
        appToken: mask(s.webhooks.pushover.appToken),
        userKey: mask(s.webhooks.pushover.userKey),
      },
      discord: {
        ...s.webhooks.discord,
        webhookUrl: mask(s.webhooks.discord.webhookUrl),
      },
      telegram: {
        ...s.webhooks.telegram,
        botToken: mask(s.webhooks.telegram.botToken),
      },
      smtp: { ...s.webhooks.smtp, pass: mask(s.webhooks.smtp.pass) },
    },
  };
}

function formatCsvCell(val: string | number): string {
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function createDashboardApiRoutes(ctx: DbContext, env: AppEnv) {
  const app = new Hono<{ Variables: AuthVariables }>();
  const authLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 15,
    keyPrefix: 'login',
    trustProxy: env.trustProxy,
  });
  const testWebhookLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 5,
    keyPrefix: 'test_wh',
    trustProxy: env.trustProxy,
  });
  const userAuth = requireUserAuth(ctx.db, env.jwtSecret);

  // ============================================================================
  // Auth
  // ============================================================================
  app.post('/auth/login', authLimiter, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = loginSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid credentials payload' }, 400);
    }

    const user = ctx.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.username, parsed.data.username))
      .get();

    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return c.json({ ok: false, error: 'Invalid username or password' }, 401);
    }

    const token = await signSessionJwt(
      {
        sub: String(user.id),
        username: user.username,
        role: user.role,
        sv: user.sessionVersion ?? 1,
      },
      env.jwtSecret
    );

    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: env.cookieSecure,
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });

    return c.json({
      ok: true,
      user: { id: user.id, username: user.username, role: user.role },
    });
  });

  app.post('/auth/password', userAuth, authLimiter, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const pwSchema = z.object({
      current_password: z.string().min(1).max(128),
      new_password: z.string().min(10).max(128),
    });
    const parsed = pwSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'New password must be between 10 and 128 characters' },
        400
      );
    }

    const sessionUser = c.get('user')!;
    const dbUser = ctx.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, Number(sessionUser.sub)))
      .get();
    if (!dbUser || !verifyPassword(parsed.data.current_password, dbUser.passwordHash)) {
      return c.json({ ok: false, error: 'Current password is incorrect' }, 401);
    }

    const nextSv = (dbUser.sessionVersion ?? 1) + 1;
    ctx.db
      .update(schema.users)
      .set({
        passwordHash: hashPassword(parsed.data.new_password),
        sessionVersion: nextSv,
      })
      .where(eq(schema.users.id, dbUser.id))
      .run();

    const token = await signSessionJwt(
      {
        sub: String(dbUser.id),
        username: dbUser.username,
        role: dbUser.role,
        sv: nextSv,
      },
      env.jwtSecret
    );

    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: env.cookieSecure,
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });

    return c.json({ ok: true });
  });

  app.post('/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/auth/me', userAuth, (c) => {
    return c.json({ ok: true, user: c.get('user') });
  });

  // ============================================================================
  // Devices CRUD & Provisioning
  // ============================================================================
  app.get('/devices', userAuth, (c) => {
    const rows = ctx.db
      .select({
        id: schema.devices.id,
        name: schema.devices.name,
        board: schema.devices.board,
        firmwareVersion: schema.devices.firmwareVersion,
        configJson: schema.devices.configJson,
        lastSeen: schema.devices.lastSeen,
        onlineStatus: schema.devices.onlineStatus,
        lastPumpState: schema.devices.lastPumpState,
        lastRelayOn: schema.devices.lastRelayOn,
        lastPowerW: schema.devices.lastPowerW,
        lastVoltageV: schema.devices.lastVoltageV,
        lastCurrentA: schema.devices.lastCurrentA,
        lastPowerFactor: schema.devices.lastPowerFactor,
        lastLifetimeKwh: schema.devices.lastLifetimeKwh,
        lastDailyKwh: schema.devices.lastDailyKwh,
        lastRssiDbm: schema.devices.lastRssiDbm,
        lastFreeHeapBytes: schema.devices.lastFreeHeapBytes,
        lastQueuedSessions: schema.devices.lastQueuedSessions,
        lastCurrentRunSec: schema.devices.lastCurrentRunSec,
        lastDailyCycles: schema.devices.lastDailyCycles,
        lastDailyRuntimeSec: schema.devices.lastDailyRuntimeSec,
        lastTotalCycles: schema.devices.lastTotalCycles,
        createdAt: schema.devices.createdAt,
      })
      .from(schema.devices)
      .orderBy(schema.devices.name)
      .all();

    return c.json({
      ok: true,
      devices: rows.map((d) => ({
        ...d,
        lastRelayOn: Boolean(d.lastRelayOn),
        config: JSON.parse(d.configJson || '{}'),
      })),
    });
  });

  app.post('/devices', userAuth, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = createDeviceSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const exists = ctx.db
      .select({ id: schema.devices.id })
      .from(schema.devices)
      .where(eq(schema.devices.id, parsed.data.id))
      .get();
    if (exists) {
      return c.json({ ok: false, error: 'Device ID already exists' }, 409);
    }

    const apiKey = generateApiKey();
    const nowSec = Math.floor(Date.now() / 1000);
    const defaultCfg = {
      start_threshold_w: 50.0,
      start_debounce_ms: 2000,
      stop_threshold_w: 15.0,
      stop_debounce_ms: 2000,
      max_run_minutes: 10.0,
      lockout_mode: 'MANUAL_RESET',
      cooldown_minutes: 30.0,
      max_amps: 13.5,
      overcurrent_ms: 3000,
      dry_run_min_watts: 0.0,
      relay_boot_policy: 'ALWAYS_ON',
      button_single_tap_enabled: false,
      timezone_posix: ianaToPosixTz(getGlobalSettings(ctx.db).timezone),
      voltage_cal: 1.0,
      current_cal: 1.0,
      power_cal: 1.0,
    };

    ctx.db
      .insert(schema.devices)
      .values({
        id: parsed.data.id,
        name: parsed.data.name,
        board: parsed.data.board,
        firmwareVersion: 'pending',
        apiKeyHash: sha256Hex(apiKey),
        configJson: JSON.stringify(defaultCfg),
        onlineStatus: 'OFFLINE',
        createdAt: nowSec,
        updatedAt: nowSec,
      })
      .run();

    return c.json(
      {
        ok: true,
        device: {
          id: parsed.data.id,
          name: parsed.data.name,
          board: parsed.data.board,
        },
        api_key: apiKey, // Shown once! Store safely in device config.
      },
      201
    );
  });

  app.get('/devices/:id', userAuth, (c) => {
    const id = c.req.param('id');
    const dev = ctx.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, id))
      .get();
    if (!dev) return c.json({ ok: false, error: 'Device not found' }, 404);
    const { apiKeyHash: _redacted, ...rest } = dev;
    return c.json({
      ok: true,
      device: {
        ...rest,
        lastRelayOn: Boolean(dev.lastRelayOn),
        config: JSON.parse(dev.configJson || '{}'),
      },
    });
  });

  app.patch('/devices/:id', userAuth, async (c) => {
    const id = c.req.param('id');
    const raw = await c.req.json().catch(() => null);
    const parsed = updateDeviceSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const res = ctx.db
      .update(schema.devices)
      .set({ ...parsed.data, updatedAt: nowSec })
      .where(eq(schema.devices.id, id))
      .run();
    if (res.changes === 0) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }
    return c.json({ ok: true });
  });

  app.delete('/devices/:id', userAuth, (c) => {
    const id = c.req.param('id');
    const res = ctx.db
      .delete(schema.devices)
      .where(eq(schema.devices.id, id))
      .run();
    if (res.changes === 0) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }
    return c.json({ ok: true });
  });

  app.post('/devices/:id/rotate-key', userAuth, (c) => {
    const id = c.req.param('id');
    const apiKey = generateApiKey();
    const nowSec = Math.floor(Date.now() / 1000);
    const res = ctx.db
      .update(schema.devices)
      .set({ apiKeyHash: sha256Hex(apiKey), updatedAt: nowSec })
      .where(eq(schema.devices.id, id))
      .run();
    if (res.changes === 0) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }
    return c.json({ ok: true, api_key: apiKey });
  });

  // ============================================================================
  // Effortless Remote Pairing (1-Click LAN Discovery + Cloud 6-Digit Codes + Migration)
  // ============================================================================
  app.get('/pair/server-info', userAuth, (c) => {
    const settings = getGlobalSettings(ctx.db);
    const info = detectServerNetworkInfo(env);
    return c.json({
      ok: true,
      ...info,
      timezone: settings.timezone,
      timezone_posix: ianaToPosixTz(settings.timezone),
    });
  });

  app.get('/pair/discover', userAuth, async (c) => {
    const deep = c.req.query('deep') === '1';
    const existingRows = ctx.db
      .select({ id: schema.devices.id })
      .from(schema.devices)
      .all();
    const existingIds = new Set(existingRows.map((r) => r.id));
    const result = await discoverLanPlugs(env, { deep, existingIds });
    return c.json({ ok: true, ...result });
  });

  app.post('/pair/lan', userAuth, async (c) => {
    const pairLanSchema = z.object({
      ip: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}$/, 'Enter a valid IPv4 address (e.g., 192.168.1.78)'),
      name: z.string().max(64).optional().default(''),
      local_password: z.string().max(64).optional().default(''),
      backend_url: z.string().url().optional(),
    });
    const raw = await c.req.json().catch(() => null);
    const parsed = pairLanSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Please provide a valid local IP address (e.g., 192.168.1.78).' }, 400);
    }

    const ip = parsed.data.ip;
    // SSRF guard: only allow private RFC1918 LAN addresses with valid 0..255 octets
    const parts = ip.split('.').map(Number);
    const validOctets = parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
    const isPrivate =
      validOctets &&
      (parts[0] === 10 ||
        (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31));
    if (!isPrivate) {
      return c.json({ ok: false, error: 'LAN pairing only supports local private network IP addresses.' }, 400);
    }

    const plug = await probePlugAtIp(ip, 2000);
    if (!plug) {
      return c.json(
        { ok: false, error: `Could not reach a Smart Pump plug at http://${ip}. Check that it is powered on and on the same Wi-Fi.` },
        502
      );
    }

    const settings = getGlobalSettings(ctx.db);
    const tzPosix = ianaToPosixTz(settings.timezone);
    const targetBackendUrl = (
      parsed.data.backend_url || pickBestServerUrlForTargetIp(ip, env)
    ).replace(/\/+$/, '');
    const friendlyName = parsed.data.name.trim() || plug.device_name || plug.device_id;
    const apiKey = generateApiKey();

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (parsed.data.local_password) {
      headers['X-Local-Password'] = parsed.data.local_password;
    }

    const pushPayload = JSON.stringify({
      backend_url: targetBackendUrl,
      api_key: apiKey,
      device_name: friendlyName,
      timezone_posix: tzPosix,
    });

    let plugRes: Response;
    try {
      plugRes = await fetch(`http://${ip}/api/pair`, {
        method: 'POST',
        headers,
        body: pushPayload,
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      // Graceful fallback for plugs still running v1.0.5/v1.0.6 before /api/pair was added
      if (plugRes.status === 404) {
        plugRes = await fetch(`http://${ip}/api/config`, {
          method: 'POST',
          headers,
          body: pushPayload,
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
      }
    } catch {
      return c.json({ ok: false, error: `Lost connection while pairing with ${ip}. Please retry.` }, 502);
    }

    if (plugRes.status === 401) {
      return c.json(
        { ok: false, error: 'This plug is protected by a Local Admin Password — enter it below and retry.', auth_required: true },
        401
      );
    }
    if (!plugRes.ok) {
      const txt = await plugRes.text().catch(() => '');
      return c.json({ ok: false, error: `Plug rejected pairing (${plugRes.status}): ${txt.slice(0, 120)}` }, 502);
    }

    // Plug accepted & persisted the new credentials — commit to Web App DB now
    const nowSec = Math.floor(Date.now() / 1000);
    const existing = ctx.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, plug.device_id))
      .get();

    if (existing) {
      ctx.db
        .update(schema.devices)
        .set({
          name: friendlyName,
          board: plug.board,
          firmwareVersion: plug.firmware_version,
          apiKeyHash: sha256Hex(apiKey),
          onlineStatus: 'ONLINE',
          lastSeen: nowSec,
          lastPumpState: plug.pump_state,
          lastRelayOn: plug.relay_on ? 1 : 0,
          lastRssiDbm: plug.rssi_dbm,
          updatedAt: nowSec,
        })
        .where(eq(schema.devices.id, plug.device_id))
        .run();
    } else {
      const defaultCfg = {
        start_threshold_w: 50.0,
        start_debounce_ms: 2000,
        stop_threshold_w: 15.0,
        stop_debounce_ms: 2000,
        max_run_minutes: 10.0,
        lockout_mode: 'MANUAL_RESET',
        cooldown_minutes: 30.0,
        max_amps: 13.5,
        overcurrent_ms: 3000,
        dry_run_min_watts: 0.0,
        relay_boot_policy: 'ALWAYS_ON',
        button_single_tap_enabled: false,
        timezone_posix: tzPosix,
        voltage_cal: 1.0,
        current_cal: 1.0,
        power_cal: 1.0,
      };
      ctx.db
        .insert(schema.devices)
        .values({
          id: plug.device_id,
          name: friendlyName,
          board: plug.board,
          firmwareVersion: plug.firmware_version,
          apiKeyHash: sha256Hex(apiKey),
          configJson: JSON.stringify(defaultCfg),
          onlineStatus: 'ONLINE',
          lastSeen: nowSec,
          lastPumpState: plug.pump_state,
          lastRelayOn: plug.relay_on ? 1 : 0,
          lastRssiDbm: plug.rssi_dbm,
          createdAt: nowSec,
          updatedAt: nowSec,
        })
        .run();
    }

    return c.json({
      ok: true,
      device: {
        id: plug.device_id,
        name: friendlyName,
        board: plug.board,
        firmwareVersion: plug.firmware_version,
        ip,
      },
      backend_url: targetBackendUrl,
    });
  });

  app.post('/pair/codes', userAuth, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      expected_device_id?: string;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + 600; // 10-minute single-use code

    // Clean up stale expired codes
    ctx.db
      .delete(schema.pairingTokens)
      .where(lte(schema.pairingTokens.expiresAt, nowSec - 3600))
      .run();

    let code = '';
    for (let i = 0; i < 8; i++) {
      const candidate = String(crypto.randomInt(100000, 1000000));
      const dup = ctx.db
        .select({ code: schema.pairingTokens.code })
        .from(schema.pairingTokens)
        .where(eq(schema.pairingTokens.code, candidate))
        .get();
      if (!dup) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      return c.json({ ok: false, error: 'Could not generate pairing code' }, 500);
    }

    ctx.db
      .insert(schema.pairingTokens)
      .values({
        code,
        deviceName: (body.name || '').trim().slice(0, 64),
        expectedDeviceId: (body.expected_device_id || '').trim().slice(0, 32),
        createdAt: nowSec,
        expiresAt,
      })
      .run();

    const serverInfo = detectServerNetworkInfo(env);
    return c.json(
      {
        ok: true,
        code,
        formatted_code: `${code.slice(0, 3)}-${code.slice(3)}`,
        expires_at: expiresAt,
        expires_in_sec: 600,
        server_url: serverInfo.server_url,
        mode: serverInfo.mode,
      },
      201
    );
  });

  app.get('/pair/codes/:code', userAuth, (c) => {
    const clean = c.req.param('code').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const row = ctx.db
      .select()
      .from(schema.pairingTokens)
      .where(eq(schema.pairingTokens.code, clean))
      .get();
    if (!row) {
      return c.json({ ok: false, error: 'Code not found' }, 404);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const status =
      row.claimedAt != null ? 'claimed' : row.expiresAt < nowSec ? 'expired' : 'pending';
    return c.json({
      ok: true,
      code: row.code,
      status,
      claimed_device_id: row.claimedDeviceId,
      expires_at: row.expiresAt,
    });
  });

  // Remote Server Migration / Unpair (switches plug from Local <-> Cloud without touching hardware!)
  app.post('/devices/:id/migrate', userAuth, async (c) => {
    const id = c.req.param('id');
    const dev = ctx.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, id))
      .get();
    if (!dev) return c.json({ ok: false, error: 'Device not found' }, 404);

    const migSchema = z.object({
      backend_url: z.string().url().optional(),
      api_key: z.string().min(8).max(96).optional(),
      tls_mode: z.enum(['PLAIN_HTTP', 'HTTPS_CA_CERT', 'HTTPS_FINGERPRINT', 'HTTPS_INSECURE']).optional(),
      unpair: z.boolean().optional().default(false),
    });
    const raw = await c.req.json().catch(() => null);
    const parsed = migSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid server migration settings' }, 400);
    }

    const payload: Record<string, unknown> = parsed.data.unpair
      ? { unpair: true }
      : {
          ...(parsed.data.backend_url ? { backend_url: parsed.data.backend_url.replace(/\/+$/, '') } : {}),
          ...(parsed.data.api_key ? { api_key: parsed.data.api_key } : {}),
          ...(parsed.data.tls_mode
            ? { tls_mode: parsed.data.tls_mode }
            : parsed.data.backend_url?.startsWith('https://')
              ? { tls_mode: 'HTTPS_INSECURE' }
              : { tls_mode: 'PLAIN_HTTP' }),
        };

    const cmdId = generateCommandId();
    const nowSec = Math.floor(Date.now() / 1000);
    ctx.db
      .insert(schema.commands)
      .values({
        id: cmdId,
        deviceId: id,
        type: 'UPDATE_CONFIG',
        payloadJson: JSON.stringify(payload),
        status: 'PENDING',
        createdAt: nowSec,
      })
      .run();

    return c.json({ ok: true, command_id: cmdId });
  });

  // ============================================================================
  // Pump Run Sessions & CSV Export
  // ============================================================================
  app.get('/devices/:id/sessions', userAuth, (c) => {
    const id = c.req.param('id');
    const from = Number(c.req.query('from') || 0);
    const to = Number(c.req.query('to') || 0);
    const stopReason = c.req.query('stop_reason');
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') || 100)));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));

    const conds = [eq(schema.pumpSessions.deviceId, id)];
    if (from > 0) conds.push(gte(schema.pumpSessions.startEpoch, from));
    if (to > 0) conds.push(lte(schema.pumpSessions.startEpoch, to));
    if (stopReason && stopReason !== 'ALL') {
      conds.push(eq(schema.pumpSessions.stopReason, stopReason));
    }

    const rows = ctx.db
      .select()
      .from(schema.pumpSessions)
      .where(and(...conds))
      .orderBy(desc(schema.pumpSessions.startEpoch))
      .limit(limit)
      .offset(offset)
      .all();

    return c.json({ ok: true, sessions: rows });
  });

  app.get('/devices/:id/sessions/export.csv', userAuth, (c) => {
    const id = c.req.param('id');
    const from = Number(c.req.query('from') || 0);
    const to = Number(c.req.query('to') || 0);
    const stopReason = c.req.query('stop_reason');
    const settings = getGlobalSettings(ctx.db);

    const conds = [eq(schema.pumpSessions.deviceId, id)];
    if (from > 0) conds.push(gte(schema.pumpSessions.startEpoch, from));
    if (to > 0) conds.push(lte(schema.pumpSessions.startEpoch, to));
    if (stopReason && stopReason !== 'ALL') {
      conds.push(eq(schema.pumpSessions.stopReason, stopReason));
    }

    const rows = ctx.db
      .select()
      .from(schema.pumpSessions)
      .where(and(...conds))
      .orderBy(desc(schema.pumpSessions.startEpoch))
      .all();

    const fmtLocal = (ep: number) =>
      ep > 0
        ? new Date(ep * 1000).toLocaleString('en-CA', {
            timeZone: settings.timezone,
            hour12: false,
          })
        : '';

    const header = [
      'event_id',
      'start_epoch',
      'end_epoch',
      'start_local',
      'end_local',
      'duration_sec',
      'energy_wh',
      'avg_watts',
      'peak_watts',
      'peak_amps',
      'avg_voltage',
      'stop_reason',
    ].join(',');

    const lines = rows.map((r) =>
      [
        r.eventId,
        r.startEpoch,
        r.endEpoch,
        fmtLocal(r.startEpoch),
        fmtLocal(r.endEpoch),
        r.durationSec.toFixed(1),
        r.energyWh.toFixed(3),
        r.avgWatts.toFixed(1),
        r.peakWatts.toFixed(1),
        r.peakAmps.toFixed(2),
        r.avgVoltage.toFixed(1),
        r.stopReason,
      ]
        .map(formatCsvCell)
        .join(',')
    );

    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '') || 'device';
    const csv = [header, ...lines].join('\n');
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeId}-sessions.csv"`,
      },
    });
  });

  // ============================================================================
  // Telemetry & Unlimited Energy Analytics (Rollups + Cycle Anomaly Trends)
  // ============================================================================
  app.get('/devices/:id/telemetry', userAuth, (c) => {
    const id = c.req.param('id');
    const from = Number(c.req.query('from') || 0);
    const to = Number(c.req.query('to') || 0);
    const limit = Math.min(2000, Math.max(1, Number(c.req.query('limit') || 240)));

    const conds = [eq(schema.telemetrySamples.deviceId, id)];
    if (from > 0) conds.push(gte(schema.telemetrySamples.tsEpoch, from));
    if (to > 0) conds.push(lte(schema.telemetrySamples.tsEpoch, to));

    const rows = ctx.db
      .select()
      .from(schema.telemetrySamples)
      .where(and(...conds))
      .orderBy(desc(schema.telemetrySamples.tsEpoch))
      .limit(limit)
      .all()
      .reverse();

    return c.json({ ok: true, samples: rows });
  });

  app.get('/devices/:id/analytics', userAuth, (c) => {
    const id = c.req.param('id');
    const granularity = c.req.query('granularity') || 'daily';
    const from = Number(c.req.query('from') || 0);
    const to = Number(c.req.query('to') || 0);
    const settings = getGlobalSettings(ctx.db);
    const rate = settings.electricity_rate_per_kwh || 0.14;
    const tz = settings.timezone || 'UTC';

    const localDateKey = (ep: number) => {
      try {
        return new Date(ep * 1000).toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD
      } catch {
        return new Date(ep * 1000).toISOString().slice(0, 10);
      }
    };
    const localHourLabel = (ep: number) => {
      try {
        return new Date(ep * 1000)
          .toLocaleString('en-CA', {
            timeZone: tz,
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
          .replace(',', '');
      } catch {
        return new Date(ep * 1000).toISOString().slice(5, 16).replace('T', ' ');
      }
    };
    const localWeekStart = (ep: number) => {
      const ds = localDateKey(ep);
      const [y, m, d] = ds.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d, 12));
      const diff = (dt.getUTCDay() + 6) % 7;
      dt.setUTCDate(dt.getUTCDate() - diff);
      return `W ${dt.toISOString().slice(0, 10)}`;
    };

    // Query hourly distribution & per-bucket TOU costs up front so chart bucket costs stay consistent with summary
    const hrConds = [
      eq(schema.energyRollups.deviceId, id),
      eq(schema.energyRollups.granularity, 'hourly'),
    ];
    if (from > 0) hrConds.push(gte(schema.energyRollups.bucketEpoch, from));
    if (to > 0) hrConds.push(lte(schema.energyRollups.bucketEpoch, to));
    const hrRows = ctx.db
      .select({
        bucketEpoch: schema.energyRollups.bucketEpoch,
        energyWh: schema.energyRollups.energyWh,
        cycleCount: schema.energyRollups.cycleCount,
        runtimeSec: schema.energyRollups.runtimeSec,
      })
      .from(schema.energyRollups)
      .where(and(...hrConds))
      .all();

    const touEnabled = Boolean(settings.tou_rates?.enabled);
    const touByHourEpoch = new Map<number, number>();
    const touByDayEpoch = new Map<number, number>();
    const touByWeekLabel = new Map<string, number>();
    const touByMonthEpoch = new Map<number, number>();
    const touByYear = new Map<number, number>();

    if (touEnabled) {
      for (const hr of hrRows) {
        const kwh = (hr.energyWh || 0) / 1000;
        const { rate: hRate } = getTouTier(hr.bucketEpoch, settings);
        const hCost = kwh * hRate;
        touByHourEpoch.set(hr.bucketEpoch, (touByHourEpoch.get(hr.bucketEpoch) || 0) + hCost);
        const dEp = floorToDay(hr.bucketEpoch, tz);
        touByDayEpoch.set(dEp, (touByDayEpoch.get(dEp) || 0) + hCost);
        const wk = localWeekStart(hr.bucketEpoch);
        touByWeekLabel.set(wk, (touByWeekLabel.get(wk) || 0) + hCost);
        const mEp = floorToMonth(hr.bucketEpoch, tz);
        touByMonthEpoch.set(mEp, (touByMonthEpoch.get(mEp) || 0) + hCost);
        const yr = Number(localDateKey(hr.bucketEpoch).slice(0, 4));
        touByYear.set(yr, (touByYear.get(yr) || 0) + hCost);
      }
    }

    type BucketOut = {
      bucket_epoch: number;
      label: string;
      energy_kwh: number;
      cumulative_kwh: number;
      cost: number;
      runtime_min: number;
      cycle_count: number;
      avg_watts: number;
      peak_watts: number;
      anomaly: boolean;
    };
    let series: BucketOut[] = [];

    if (granularity === 'yearly' || granularity === 'all') {
      const rows = ctx.sqlite
        .prepare(
          `
          SELECT
            CAST(strftime('%Y', bucket_epoch, 'unixepoch') AS INTEGER) AS yr,
            MIN(bucket_epoch) AS bucket_epoch,
            SUM(energy_wh) AS total_wh,
            SUM(runtime_sec) AS total_runtime_sec,
            SUM(cycle_count) AS total_cycles,
            AVG(NULLIF(avg_watts, 0)) AS avg_watts,
            MAX(peak_watts) AS peak_watts
          FROM energy_rollups
          WHERE device_id = ? AND granularity = 'monthly'
            ${from > 0 ? 'AND bucket_epoch >= ?' : ''}
            ${to > 0 ? 'AND bucket_epoch <= ?' : ''}
          GROUP BY yr
          ORDER BY yr ASC
        `
        )
        .all(
          ...[id, ...(from > 0 ? [from] : []), ...(to > 0 ? [to] : [])]
        ) as Array<{
        yr: number;
        bucket_epoch: number;
        total_wh: number;
        total_runtime_sec: number;
        total_cycles: number;
        avg_watts: number | null;
        peak_watts: number;
      }>;

      series = rows.map((r) => {
        const kwh = (r.total_wh || 0) / 1000;
        const cost = touEnabled && touByYear.has(r.yr) ? touByYear.get(r.yr)! : kwh * rate;
        return {
          bucket_epoch: r.bucket_epoch,
          label: String(r.yr),
          energy_kwh: Number(kwh.toFixed(4)),
          cumulative_kwh: 0,
          cost: Number(cost.toFixed(2)),
          runtime_min: Number(((r.total_runtime_sec || 0) / 60).toFixed(1)),
          cycle_count: r.total_cycles || 0,
          avg_watts: Number((r.avg_watts || 0).toFixed(1)),
          peak_watts: Number((r.peak_watts || 0).toFixed(1)),
          anomaly: false,
        };
      });
    } else if (granularity === 'weekly') {
      const conds = [
        eq(schema.energyRollups.deviceId, id),
        eq(schema.energyRollups.granularity, 'daily'),
      ];
      if (from > 0) conds.push(gte(schema.energyRollups.bucketEpoch, from));
      if (to > 0) conds.push(lte(schema.energyRollups.bucketEpoch, to));

      const rows = ctx.db
        .select()
        .from(schema.energyRollups)
        .where(and(...conds))
        .orderBy(schema.energyRollups.bucketEpoch)
        .all();

      const map = new Map<
        string,
        {
          bucket_epoch: number;
          wh: number;
          rt: number;
          cyc: number;
          wSum: number;
          wCnt: number;
          peak: number;
        }
      >();
      for (const r of rows) {
        const wk = localWeekStart(r.bucketEpoch);
        const cur = map.get(wk) || {
          bucket_epoch: r.bucketEpoch,
          wh: 0,
          rt: 0,
          cyc: 0,
          wSum: 0,
          wCnt: 0,
          peak: 0,
        };
        cur.wh += r.energyWh;
        cur.rt += r.runtimeSec;
        cur.cyc += r.cycleCount;
        if (r.avgWatts > 0) {
          cur.wSum += r.avgWatts;
          cur.wCnt += 1;
        }
        cur.peak = Math.max(cur.peak, r.peakWatts);
        map.set(wk, cur);
      }
      const grouped = Array.from(map.entries());
      const meanCycles =
        grouped.length > 0
          ? grouped.reduce((acc, [, v]) => acc + v.cyc, 0) / grouped.length
          : 0;
      const variance =
        grouped.length > 1
          ? grouped.reduce((acc, [, v]) => acc + (v.cyc - meanCycles) ** 2, 0) /
            grouped.length
          : 0;
      const threshold = Math.max(meanCycles + 2 * Math.sqrt(variance), meanCycles * 1.75);

      series = grouped.map(([label, v]) => {
        const kwh = v.wh / 1000;
        const cost = touEnabled && touByWeekLabel.has(label) ? touByWeekLabel.get(label)! : kwh * rate;
        return {
          bucket_epoch: v.bucket_epoch,
          label,
          energy_kwh: Number(kwh.toFixed(4)),
          cumulative_kwh: 0,
          cost: Number(cost.toFixed(2)),
          runtime_min: Number((v.rt / 60).toFixed(1)),
          cycle_count: v.cyc,
          avg_watts: Number((v.wCnt > 0 ? v.wSum / v.wCnt : 0).toFixed(1)),
          peak_watts: Number(v.peak.toFixed(1)),
          anomaly: grouped.length >= 4 && v.cyc > 0 && v.cyc > threshold,
        };
      });
    } else {
      const dbGran =
        granularity === 'hourly' || granularity === 'monthly'
          ? granularity
          : 'daily';
      const conds = [
        eq(schema.energyRollups.deviceId, id),
        eq(schema.energyRollups.granularity, dbGran),
      ];
      if (from > 0) conds.push(gte(schema.energyRollups.bucketEpoch, from));
      if (to > 0) conds.push(lte(schema.energyRollups.bucketEpoch, to));

      const rows = ctx.db
        .select()
        .from(schema.energyRollups)
        .where(and(...conds))
        .orderBy(schema.energyRollups.bucketEpoch)
        .all();

      const meanCycles =
        rows.length > 0
          ? rows.reduce((acc, r) => acc + r.cycleCount, 0) / rows.length
          : 0;
      const variance =
        rows.length > 1
          ? rows.reduce((acc, r) => acc + (r.cycleCount - meanCycles) ** 2, 0) /
            rows.length
          : 0;
      const stdDev = Math.sqrt(variance);
      const anomalyThreshold = Math.max(meanCycles + 2 * stdDev, meanCycles * 1.75);

      series = rows.map((r) => {
        const kwh = r.energyWh / 1000;
        const label =
          dbGran === 'hourly'
            ? localHourLabel(r.bucketEpoch)
            : dbGran === 'monthly'
              ? localDateKey(r.bucketEpoch + 43200).slice(0, 7)
              : localDateKey(r.bucketEpoch + 43200);
        const touMap =
          dbGran === 'hourly'
            ? touByHourEpoch
            : dbGran === 'monthly'
              ? touByMonthEpoch
              : touByDayEpoch;
        const cost = touEnabled && touMap.has(r.bucketEpoch) ? touMap.get(r.bucketEpoch)! : kwh * rate;
        return {
          bucket_epoch: r.bucketEpoch,
          label,
          energy_kwh: Number(kwh.toFixed(4)),
          cumulative_kwh: 0,
          cost: Number(cost.toFixed(2)),
          runtime_min: Number((r.runtimeSec / 60).toFixed(1)),
          cycle_count: r.cycleCount,
          avg_watts: Number(r.avgWatts.toFixed(1)),
          peak_watts: Number(r.peakWatts.toFixed(1)),
          anomaly:
            rows.length >= 4 &&
            r.cycleCount > 0 &&
            r.cycleCount > anomalyThreshold,
        };
      });
    }

    // Running cumulative kWh curve across the selected range
    let runningKwh = 0;
    for (const pt of series) {
      runningKwh += pt.energy_kwh;
      pt.cumulative_kwh = Number(runningKwh.toFixed(4));
    }

    // 24-hour local time-of-day distribution (shows which hours the pump runs most)

    const byHour = Array.from({ length: 24 }, (_, h) => ({
      hour: `${String(h).padStart(2, '0')}:00`,
      energy_kwh: 0,
      cycles: 0,
      runtime_min: 0,
    }));
    for (const hr of hrRows) {
      let hNum = new Date(hr.bucketEpoch * 1000).getUTCHours();
      try {
        const hs = new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          hour: '2-digit',
          hour12: false,
        }).format(new Date(hr.bucketEpoch * 1000));
        hNum = Number(hs) % 24;
      } catch {
        // Fallback to UTC hour
      }
      byHour[hNum].energy_kwh += hr.energyWh / 1000;
      byHour[hNum].cycles += hr.cycleCount;
      byHour[hNum].runtime_min += hr.runtimeSec / 60;
    }
    const hourlyDistribution = byHour.map((b) => ({
      hour: b.hour,
      energy_kwh: Number(b.energy_kwh.toFixed(4)),
      cycles: b.cycles,
      runtime_min: Number(b.runtime_min.toFixed(1)),
    }));

    const totalKwh = series.reduce((a, b) => a + b.energy_kwh, 0);
    const totalRuntimeMin = series.reduce((a, b) => a + b.runtime_min, 0);
    const totalCycles = series.reduce((a, b) => a + b.cycle_count, 0);
    const spanDays =
      series.length >= 2
        ? Math.max(
            1,
            (series[series.length - 1].bucket_epoch - series[0].bucket_epoch) / 86400 + 1
          )
        : 1;
    const avgDailyKwh = totalKwh / spanDays;

    const touBreakdown = computeTouBreakdown(ctx, id, settings, from, to);
    const effectiveRate =
      settings.tou_rates?.enabled && touBreakdown.total_kwh > 0.0001
        ? touBreakdown.effective_rate
        : rate;
    const totalCost =
      settings.tou_rates?.enabled && touBreakdown.total_kwh > 0.0001
        ? touBreakdown.total_cost
        : Number((totalKwh * rate).toFixed(2));

    return c.json({
      ok: true,
      granularity,
      timezone: tz,
      rate_per_kwh: effectiveRate,
      currency: settings.currency,
      summary: {
        total_kwh: Number(totalKwh.toFixed(4)),
        total_cost: totalCost,
        total_runtime_min: Number(totalRuntimeMin.toFixed(1)),
        total_cycles: totalCycles,
        avg_cycles_per_bucket:
          series.length > 0 ? Number((totalCycles / series.length).toFixed(2)) : 0,
        avg_daily_kwh: Number(avgDailyKwh.toFixed(4)),
        projected_monthly_kwh: Number((avgDailyKwh * 30).toFixed(2)),
        projected_monthly_cost: Number((avgDailyKwh * 30 * effectiveRate).toFixed(2)),
      },
      series,
      hourly_distribution: hourlyDistribution,
      tou_breakdown: touBreakdown,
    });
  });

  // ============================================================================
  // Motor Health, Wear Drift, Maintenance & Inactivity Diagnostics
  // ============================================================================
  app.get('/devices/:id/health', userAuth, (c) => {
    const id = c.req.param('id');
    const settings = getGlobalSettings(ctx.db);
    const health = computeDeviceHealth(ctx, id, settings);
    if (!health) return c.json({ ok: false, error: 'Device not found' }, 404);
    return c.json({ ok: true, health });
  });

  app.post('/devices/:id/maintenance', userAuth, async (c) => {
    const id = c.req.param('id');
    const dev = ctx.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, id))
      .get();
    if (!dev) return c.json({ ok: false, error: 'Device not found' }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      service_interval_hours?: number;
      service_interval_cycles?: number;
      service_notes?: string;
      reset_service?: boolean;
    };
    const settings = getGlobalSettings(ctx.db);
    const curMaint = extractMaintenanceConfig(dev.configJson, settings);
    let fullCfg: Record<string, unknown> = {};
    try {
      fullCfg = JSON.parse(dev.configJson || '{}') as Record<string, unknown>;
    } catch {
      fullCfg = {};
    }

    const nextMaint = { ...curMaint };
    if (typeof body.service_interval_hours === 'number' && body.service_interval_hours >= 0) {
      nextMaint.service_interval_hours = body.service_interval_hours;
    }
    if (typeof body.service_interval_cycles === 'number' && body.service_interval_cycles >= 0) {
      nextMaint.service_interval_cycles = body.service_interval_cycles;
    }
    if (typeof body.service_notes === 'string') {
      nextMaint.service_notes = body.service_notes.slice(0, 240);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (body.reset_service) {
      const totalsRow = ctx.sqlite
        .prepare(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS rt FROM pump_sessions WHERE device_id = ?`
        )
        .get(id) as { cnt: number; rt: number };
      nextMaint.last_service_epoch = nowSec;
      nextMaint.last_service_runtime_sec = totalsRow.rt || 0;
      nextMaint.last_service_cycles = totalsRow.cnt || 0;
    }

    fullCfg.maintenance = nextMaint;
    ctx.db
      .update(schema.devices)
      .set({ configJson: JSON.stringify(fullCfg), updatedAt: nowSec })
      .where(eq(schema.devices.id, id))
      .run();

    const health = computeDeviceHealth(ctx, id, settings, nowSec);
    return c.json({ ok: true, health });
  });

  // ============================================================================
  // Remote Commands
  // ============================================================================
  app.get('/devices/:id/commands', userAuth, (c) => {
    const id = c.req.param('id');
    const rows = ctx.db
      .select()
      .from(schema.commands)
      .where(eq(schema.commands.deviceId, id))
      .orderBy(desc(schema.commands.createdAt))
      .limit(50)
      .all();

    return c.json({
      ok: true,
      commands: rows.map((r) => ({
        ...r,
        payload: JSON.parse(r.payloadJson || '{}'),
      })),
    });
  });

  app.post('/devices/:id/commands', userAuth, async (c) => {
    const id = c.req.param('id');
    const dev = ctx.db
      .select({ id: schema.devices.id })
      .from(schema.devices)
      .where(eq(schema.devices.id, id))
      .get();
    if (!dev) return c.json({ ok: false, error: 'Device not found' }, 404);

    const raw = await c.req.json().catch(() => null);
    const parsed = enqueueCommandSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const payloadJson = JSON.stringify(parsed.data.payload);
    if (Buffer.byteLength(payloadJson, 'utf8') > 220) {
      return c.json(
        {
          ok: false,
          error:
            'Command payload exceeds 220-byte device wire limit; split updates into smaller batches.',
        },
        400
      );
    }

    const cmdId = generateCommandId();
    const nowSec = Math.floor(Date.now() / 1000);
    ctx.db
      .insert(schema.commands)
      .values({
        id: cmdId,
        deviceId: id,
        type: parsed.data.type,
        payloadJson,
        status: 'PENDING',
        createdAt: nowSec,
      })
      .run();

    return c.json({ ok: true, id: cmdId, status: 'PENDING' }, 201);
  });

  // ============================================================================
  // Alerts
  // ============================================================================
  app.get('/alerts', userAuth, (c) => {
    const deviceId = c.req.query('device_id');
    const ackParam = c.req.query('acknowledged');
    const conds = [];
    if (deviceId) conds.push(eq(schema.alerts.deviceId, deviceId));
    if (ackParam === '0' || ackParam === 'false') {
      conds.push(eq(schema.alerts.acknowledged, 0));
    } else if (ackParam === '1' || ackParam === 'true') {
      conds.push(eq(schema.alerts.acknowledged, 1));
    }

    const rows =
      conds.length > 0
        ? ctx.db
            .select()
            .from(schema.alerts)
            .where(and(...conds))
            .orderBy(desc(schema.alerts.tsEpoch))
            .limit(200)
            .all()
        : ctx.db
            .select()
            .from(schema.alerts)
            .orderBy(desc(schema.alerts.tsEpoch))
            .limit(200)
            .all();

    return c.json({
      ok: true,
      alerts: rows.map((a) => ({ ...a, acknowledged: Boolean(a.acknowledged) })),
    });
  });

  app.post('/alerts/:alert_id/ack', userAuth, (c) => {
    const alertId = Number(c.req.param('alert_id'));
    if (!Number.isInteger(alertId)) {
      return c.json({ ok: false, error: 'Invalid alert ID' }, 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const res = ctx.db
      .update(schema.alerts)
      .set({ acknowledged: 1, acknowledgedAt: nowSec })
      .where(eq(schema.alerts.id, alertId))
      .run();
    if (res.changes === 0) {
      return c.json({ ok: false, error: 'Alert not found' }, 404);
    }
    return c.json({ ok: true });
  });

  // ============================================================================
  // OTA Release Host & One-Click Deployment
  // ============================================================================
  app.get('/ota/releases', userAuth, (c) => {
    const rows = ctx.db
      .select()
      .from(schema.otaReleases)
      .orderBy(desc(schema.otaReleases.uploadedAt))
      .all();
    return c.json({ ok: true, releases: rows });
  });

  app.post('/ota/releases', userAuth, async (c) => {
    const body = await c.req.parseBody();
    const board = String(body.board || '').trim();
    const version = String(body.version || '').trim();
    const notes = String(body.notes || '').trim();
    const file = body.file;

    if (!board || !version || !(file instanceof File)) {
      return c.json(
        { ok: false, error: 'Fields "board", "version", and binary "file" are required' },
        400
      );
    }

    const safeBoard = board.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeVersion = version.replace(/[^a-zA-Z0-9._-]/g, '');
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.byteLength < 16384 || buf.byteLength > 1048576) {
      return c.json({ ok: false, error: 'Invalid binary size (must be 16 KB..1 MB)' }, 400);
    }
    if ((safeBoard.startsWith('sonoff') || safeBoard.includes('esp8266')) && buf[0] !== 0xe9) {
      return c.json(
        { ok: false, error: 'Invalid ESP8266 firmware binary (expected 0xE9 magic header)' },
        400
      );
    }

    const md5 = md5Hex(buf);
    const sha256 = sha256Hex(buf);
    const filename = `${safeBoard}-${safeVersion}-${Date.now()}.bin`;

    fs.mkdirSync(env.otaDir, { recursive: true });
    fs.writeFileSync(path.join(env.otaDir, filename), buf);

    const nowSec = Math.floor(Date.now() / 1000);
    try {
      const inserted = ctx.db
        .insert(schema.otaReleases)
        .values({
          board: safeBoard,
          version: safeVersion,
          filename,
          md5,
          sha256,
          sizeBytes: buf.byteLength,
          notes,
          uploadedAt: nowSec,
        })
        .returning()
        .get();

      return c.json({ ok: true, release: inserted }, 201);
    } catch {
      fs.rmSync(path.join(env.otaDir, filename), { force: true });
      return c.json(
        { ok: false, error: `Release ${safeBoard} v${safeVersion} already exists` },
        409
      );
    }
  });

  app.delete('/ota/releases/:id', userAuth, (c) => {
    const id = Number(c.req.param('id'));
    const rel = ctx.db
      .select()
      .from(schema.otaReleases)
      .where(eq(schema.otaReleases.id, id))
      .get();
    if (!rel) return c.json({ ok: false, error: 'Release not found' }, 404);

    ctx.db.delete(schema.otaReleases).where(eq(schema.otaReleases.id, id)).run();
    fs.rmSync(path.join(env.otaDir, path.basename(rel.filename)), { force: true });
    return c.json({ ok: true });
  });

  app.post('/ota/releases/:id/deploy', userAuth, async (c) => {
    const id = Number(c.req.param('id'));
    const rel = ctx.db
      .select()
      .from(schema.otaReleases)
      .where(eq(schema.otaReleases.id, id))
      .get();
    if (!rel) return c.json({ ok: false, error: 'Release not found' }, 404);

    const raw = await c.req.json().catch(() => null);
    const parsed = deployOtaSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const baseUrl = (parsed.data.base_url || env.publicBaseUrl).replace(/\/+$/, '');
    const downloadUrl = `${baseUrl}/api/v1/ota/r/${rel.id}`;
    const nowSec = Math.floor(Date.now() / 1000);
    const dispatched: Array<{ device_id: string; command_id: string }> = [];
    const skipped: Array<{ device_id: string; reason: string }> = [];

    for (const deviceId of parsed.data.device_ids) {
      const dev = ctx.db
        .select()
        .from(schema.devices)
        .where(eq(schema.devices.id, deviceId))
        .get();
      if (!dev) {
        skipped.push({ device_id: deviceId, reason: 'Not found' });
        continue;
      }
      if (dev.board !== rel.board) {
        skipped.push({
          device_id: deviceId,
          reason: `Board mismatch (device=${dev.board}, release=${rel.board})`,
        });
        continue;
      }

      const cmdId = generateCommandId();
      ctx.db
        .insert(schema.commands)
        .values({
          id: cmdId,
          deviceId: dev.id,
          type: 'TRIGGER_OTA',
          payloadJson: JSON.stringify({
            url: downloadUrl,
            version: rel.version,
            md5: rel.md5,
            sha256: rel.sha256,
          }),
          status: 'PENDING',
          createdAt: nowSec,
        })
        .run();
      dispatched.push({ device_id: dev.id, command_id: cmdId });
    }

    return c.json({ ok: true, download_url: downloadUrl, dispatched, skipped }, 201);
  });

  // ============================================================================
  // Global Settings & Webhook Tester
  // ============================================================================
  app.get('/settings', userAuth, (c) => {
    return c.json({ ok: true, settings: maskGlobalSettings(getGlobalSettings(ctx.db)) });
  });

  app.put('/settings', userAuth, async (c) => {
    const incoming = (await c.req.json().catch(() => null)) as
      | (Partial<GlobalAppSettings> & { sync_devices?: boolean })
      | null;
    if (!incoming || typeof incoming !== 'object') {
      return c.json({ ok: false, error: 'Invalid settings JSON' }, 400);
    }

    if (typeof incoming.timezone === 'string') {
      const tzCandidate = incoming.timezone.trim();
      if (!isValidIanaTimezone(tzCandidate)) {
        return c.json({ ok: false, error: 'Invalid IANA timezone' }, 400);
      }
    }

    const current = getGlobalSettings(ctx.db);
    const keepSecret = (val: unknown, prev: string): string => {
      if (typeof val !== 'string') return prev;
      return val === SECRET_MASK ? prev : val;
    };

    const nextNtfyUrl =
      typeof incoming.webhooks?.ntfy?.url === 'string'
        ? incoming.webhooks.ntfy.url.trim()
        : current.webhooks.ntfy.url;
    if (nextNtfyUrl && !validateOutboundUrl(nextNtfyUrl, true)) {
      return c.json({ ok: false, error: 'Invalid or blocked ntfy server URL' }, 400);
    }

    const nextDiscordUrl = keepSecret(
      incoming.webhooks?.discord?.webhookUrl,
      current.webhooks.discord.webhookUrl
    );
    if (nextDiscordUrl && !validateOutboundUrl(nextDiscordUrl, false)) {
      return c.json({ ok: false, error: 'Invalid or blocked Discord webhook URL' }, 400);
    }

    const merged: GlobalAppSettings = {
      electricity_rate_per_kwh:
        typeof incoming.electricity_rate_per_kwh === 'number' &&
        Number.isFinite(incoming.electricity_rate_per_kwh) &&
        incoming.electricity_rate_per_kwh >= 0
          ? incoming.electricity_rate_per_kwh
          : current.electricity_rate_per_kwh,
      currency:
        typeof incoming.currency === 'string' && incoming.currency.trim()
          ? incoming.currency.trim().slice(0, 8)
          : current.currency,
      timezone:
        typeof incoming.timezone === 'string' && incoming.timezone.trim()
          ? incoming.timezone.trim()
          : current.timezone,
      offline_timeout_sec:
        typeof incoming.offline_timeout_sec === 'number' &&
        Number.isFinite(incoming.offline_timeout_sec) &&
        incoming.offline_timeout_sec >= 60
          ? Math.round(incoming.offline_timeout_sec)
          : current.offline_timeout_sec,
      webhooks: {
        ntfy: {
          ...current.webhooks.ntfy,
          ...incoming.webhooks?.ntfy,
          url: nextNtfyUrl,
          token: keepSecret(incoming.webhooks?.ntfy?.token, current.webhooks.ntfy.token),
        },
        pushover: {
          ...current.webhooks.pushover,
          ...incoming.webhooks?.pushover,
          appToken: keepSecret(
            incoming.webhooks?.pushover?.appToken,
            current.webhooks.pushover.appToken
          ),
          userKey: keepSecret(
            incoming.webhooks?.pushover?.userKey,
            current.webhooks.pushover.userKey
          ),
        },
        discord: {
          ...current.webhooks.discord,
          ...incoming.webhooks?.discord,
          webhookUrl: nextDiscordUrl,
        },
        telegram: {
          ...current.webhooks.telegram,
          ...incoming.webhooks?.telegram,
          botToken: keepSecret(
            incoming.webhooks?.telegram?.botToken,
            current.webhooks.telegram.botToken
          ),
        },
        smtp: {
          ...current.webhooks.smtp,
          ...incoming.webhooks?.smtp,
          pass: keepSecret(incoming.webhooks?.smtp?.pass, current.webhooks.smtp.pass),
        },
      },
      tou_rates: {
        ...current.tou_rates,
        ...incoming.tou_rates,
      },
      thresholds: {
        ...current.thresholds,
        ...incoming.thresholds,
      },
      alert_subscriptions: {
        min_severity:
          incoming.alert_subscriptions?.min_severity ||
          current.alert_subscriptions.min_severity,
        enabled_types: {
          ...current.alert_subscriptions.enabled_types,
          ...incoming.alert_subscriptions?.enabled_types,
        },
      },
      reports: {
        daily: { ...current.reports.daily, ...incoming.reports?.daily },
        weekly: { ...current.reports.weekly, ...incoming.reports?.weekly },
        monthly: { ...current.reports.monthly, ...incoming.reports?.monthly },
        channels: {
          ...current.reports.channels,
          ...incoming.reports?.channels,
        },
      },
    };

    saveGlobalSettings(ctx.db, merged);

    const tzPosix = ianaToPosixTz(merged.timezone);
    let syncedDevices = 0;
    if (merged.timezone !== current.timezone || incoming.sync_devices === true) {
      const devs = ctx.db
        .select({ id: schema.devices.id, configJson: schema.devices.configJson })
        .from(schema.devices)
        .all();
      const nowSec = Math.floor(Date.now() / 1000);
      const payloadJson = JSON.stringify({ timezone_posix: tzPosix });

      ctx.sqlite.transaction(() => {
        for (const dev of devs) {
          ctx.db
            .insert(schema.commands)
            .values({
              id: generateCommandId(),
              deviceId: dev.id,
              type: 'UPDATE_CONFIG',
              payloadJson,
              status: 'PENDING',
              createdAt: nowSec,
            })
            .run();

          try {
            const parsedCfg = JSON.parse(dev.configJson || '{}') as Record<string, unknown>;
            parsedCfg.timezone_posix = tzPosix;
            ctx.db
              .update(schema.devices)
              .set({ configJson: JSON.stringify(parsedCfg), updatedAt: nowSec })
              .where(eq(schema.devices.id, dev.id))
              .run();
          } catch {
            // Non-fatal if device configJson is malformed
          }
          syncedDevices++;
        }
      })();
    }

    return c.json({
      ok: true,
      settings: maskGlobalSettings(merged),
      synced_devices: syncedDevices,
      timezone_posix: tzPosix,
    });
  });

  app.post('/settings/test-webhook', userAuth, testWebhookLimiter, async (c) => {
    const settings = getGlobalSettings(ctx.db);
    const results = await dispatchAlertNotifications(
      settings,
      {
        deviceId: 'test-node',
        deviceName: 'Smart Pump Monitor (Test)',
        severity: 'INFO',
        type: 'BOOT_RECOVERY',
        message: 'Test notification from Smart Pump Monitor Web App.',
        tsEpoch: Math.floor(Date.now() / 1000),
      },
      { bypassFilter: true }
    );
    return c.json({ ok: true, results });
  });

  // ============================================================================
  // Scheduled Energy & Health Reports (Preview & On-Demand Send)
  // ============================================================================
  app.get('/reports/preview', userAuth, (c) => {
    const p = c.req.query('period');
    const period: ReportPeriod =
      p === 'weekly' || p === 'monthly' ? p : 'daily';
    const settings = getGlobalSettings(ctx.db);
    const report = buildPeriodicReport(ctx, period, settings);
    return c.json({ ok: true, report });
  });

  app.post('/reports/send', userAuth, async (c) => {
    const raw = (await c.req.json().catch(() => ({}))) as { period?: string };
    const period: ReportPeriod =
      raw?.period === 'weekly' || raw?.period === 'monthly'
        ? raw.period
        : 'daily';
    const { report, results } = await sendPeriodicReportNow(ctx, period);
    return c.json({ ok: true, report, results });
  });

  return app;
}
