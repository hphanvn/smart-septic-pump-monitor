import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { constantTimeEqual, generateApiKey, sha256Hex } from '../crypto.js';
import { dispatchCustomerAlert, dispatchStatusPush } from '../notifier.js';
import {
  checkRateLimit,
  ianaToPosixTz,
  type AccountRow,
  type CloudEnv,
  type DeviceRow,
} from '../types.js';

const pairClaimSchema = z.object({
  code: z.string().min(6).max(16),
  device_id: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/),
  device_name: z.string().max(64).optional().default(''),
  board: z.string().min(1).max(32).optional().default('sonoff_s31'),
  firmware_version: z.string().min(1).max(32).optional().default('1.0.8-ota'),
});

const VALID_PUMP_STATES = new Set([
  'IDLE',
  'STARTING_DEBOUNCE',
  'RUNNING',
  'STOPPING_DEBOUNCE',
  'LOCKOUT_AUTO_SHUTOFF',
  'LOCKOUT_OVERCURRENT',
  'SAFE_MODE',
]);

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

const telemetrySchema = z.object({
  ts_epoch: z.number().int().nonnegative().default(0),
  uptime_sec: z.number().nonnegative().default(0),
  board: z.string().min(1).max(32).default('sonoff_s31'),
  firmware_version: z.string().min(1).max(32).default('1.0.0'),
  pump_state: z.string().min(1).max(32).default('IDLE'),
  relay_on: z.boolean().default(false),
  voltage_v: z.number().finite().default(0),
  current_a: z.number().finite().default(0),
  power_w: z.number().finite().default(0),
  apparent_va: z.number().finite().default(0),
  power_factor: z.number().finite().default(0),
  current_run_sec: z.number().nonnegative().default(0),
  lifetime_kwh: z.number().nonnegative().default(0),
  daily_kwh: z.number().nonnegative().default(0),
  daily_cycles: z.number().int().nonnegative().optional(),
  daily_runtime_sec: z.number().int().nonnegative().optional(),
  total_cycles: z.number().int().nonnegative().optional(),
  rssi_dbm: z.number().int().optional(),
  free_heap_bytes: z.number().int().nonnegative().optional(),
  queued_sessions: z.number().int().nonnegative().default(0),
});

const sessionSchema = z.object({
  event_id: z.string().min(1).max(80),
  start_epoch: z.number().int().nonnegative(),
  end_epoch: z.number().int().nonnegative(),
  duration_sec: z.number().nonnegative(),
  energy_wh: z.number().nonnegative(),
  avg_watts: z.number().nonnegative(),
  peak_watts: z.number().nonnegative(),
  peak_amps: z.number().nonnegative(),
  avg_voltage: z.number().nonnegative(),
  stop_reason: z.enum([
    'NORMAL',
    'AUTO_SHUTOFF_MAX_TIME',
    'MANUAL_OFF',
    'OVERCURRENT',
    'POWER_LOSS',
  ]),
});

const batchSessionsSchema = z.object({
  sessions: z.array(sessionSchema).min(1).max(20),
});

const alertSchema = z.object({
  type: z.enum([
    'AUTO_SHUTOFF_MAX_TIME',
    'OVERCURRENT',
    'SAFE_MODE',
    'DRY_RUN',
    'BOOT_RECOVERY',
  ]),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('WARNING'),
  ts_epoch: z.number().int().nonnegative().default(0),
  message: z.string().min(1).max(512),
});

const ackSchema = z.object({
  status: z.enum(['SUCCESS', 'FAILED']),
  message: z.string().max(512).optional().default(''),
});

type DeviceVars = {
  device: DeviceRow;
};

async function runBackgroundTask(c: Context, work: Promise<unknown>): Promise<void> {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    await work;
  }
}

function getClientIp(c: Context): string {
  return (
    c.req.header('CF-Connecting-IP') ||
    c.req.header('cf-connecting-ip') ||
    'unknown'
  );
}

function normalizeSessionEpochs(
  startEpoch: number,
  endEpoch: number,
  durationSec: number,
  nowSec: number
): { startEpoch: number; endEpoch: number } {
  if (startEpoch >= 1_700_000_000 && endEpoch >= 1_700_000_000) {
    return { startEpoch, endEpoch };
  }
  const safeDur = Math.max(0, Math.round(clampNum(durationSec, 0, 86400 * 7)));
  return {
    startEpoch: Math.max(0, nowSec - safeDur),
    endEpoch: nowSec,
  };
}

export function createDeviceRoutes(fetchImpl: typeof fetch = fetch) {
  const app = new Hono<{ Bindings: CloudEnv; Variables: DeviceVars }>();

  // 0. POST /api/v1/pair/claim — 6-digit single-use pairing code exchange
  app.post('/pair/claim', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const clientIp = getClientIp(c);
    const rl = await checkRateLimit(c.env, `pair:${clientIp}`, 10, 600, nowSec);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many pairing attempts. Try again later.' }, 429);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = pairClaimSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid pairing claim payload' }, 400);
    }

    const cleanCode = parsed.data.code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

    const token = await c.env.DB.prepare(
      `SELECT code, owner_id, device_name, expires_at, claimed_at, failed_attempts
       FROM pairing_codes
       WHERE code = ?`
    )
      .bind(cleanCode)
      .first<{
        code: string;
        owner_id: string;
        device_name: string;
        expires_at: number;
        claimed_at: number | null;
        failed_attempts?: number;
      }>();

    if (!token) {
      return c.json({ ok: false, error: 'Invalid or expired pairing code' }, 404);
    }
    if ((token.failed_attempts ?? 0) >= 5) {
      return c.json({ ok: false, error: 'Invalid or expired pairing code' }, 404);
    }
    if (token.claimed_at != null) {
      return c.json({ ok: false, error: 'Pairing code already used' }, 409);
    }
    if (token.expires_at < nowSec) {
      await c.env.DB.prepare(
        `UPDATE pairing_codes SET failed_attempts = failed_attempts + 1 WHERE code = ?`
      )
        .bind(cleanCode)
        .run()
        .catch(() => {});
      return c.json({ ok: false, error: 'Invalid or expired pairing code' }, 404);
    }

    // Prevent cross-tenant device hijacking BEFORE consuming the pairing code
    const existingDevice = await c.env.DB.prepare(
      `SELECT id, owner_id, name FROM devices WHERE id = ?`
    )
      .bind(parsed.data.device_id)
      .first<{ id: string; owner_id: string; name: string }>();

    if (existingDevice && existingDevice.owner_id !== token.owner_id) {
      await c.env.DB.prepare(
        `UPDATE pairing_codes SET failed_attempts = failed_attempts + 1 WHERE code = ?`
      )
        .bind(cleanCode)
        .run()
        .catch(() => {});
      return c.json(
        {
          ok: false,
          error:
            'Device is already registered to another account. Remove it from that account first.',
        },
        409
      );
    }

    const account = await c.env.DB.prepare(`SELECT id, timezone FROM accounts WHERE id = ?`)
      .bind(token.owner_id)
      .first<{ id: string; timezone: string }>();
    if (!account) {
      return c.json({ ok: false, error: 'Account no longer exists' }, 404);
    }

    // Atomic single-use claim
    const claimUpd = await c.env.DB.prepare(
      `UPDATE pairing_codes
       SET claimed_at = ?, claimed_device_id = ?
       WHERE code = ? AND claimed_at IS NULL`
    )
      .bind(nowSec, parsed.data.device_id, cleanCode)
      .run();

    if ((claimUpd.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, error: 'Pairing code already used' }, 409);
    }

    const apiKey = generateApiKey();
    const apiKeyHash = await sha256Hex(apiKey);
    const tokenNameTrimmed = token.device_name.trim();
    const finalName =
      tokenNameTrimmed ||
      parsed.data.device_name.trim() ||
      existingDevice?.name ||
      parsed.data.device_id;

    await c.env.DB.prepare(
      `INSERT INTO devices (
         id, owner_id, name, board, firmware_version, api_key_hash,
         online_status, last_seen, last_pump_state, last_relay_on,
         last_power_w, last_voltage_v, last_current_a, last_power_factor,
         last_daily_kwh, last_lifetime_kwh, last_daily_cycles,
         last_daily_runtime_sec, last_total_cycles, last_queued_sessions,
         created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, 'ONLINE', ?, 'IDLE', 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         owner_id = excluded.owner_id,
         name = CASE WHEN length(trim(?)) > 0 THEN ? ELSE devices.name END,
         board = excluded.board,
         firmware_version = excluded.firmware_version,
         api_key_hash = excluded.api_key_hash,
         online_status = 'ONLINE',
         last_seen = excluded.last_seen,
         last_pump_state = 'IDLE',
         last_relay_on = 1,
         last_power_w = 0,
         last_voltage_v = 0,
         last_current_a = 0,
         last_power_factor = 0,
         last_daily_kwh = 0,
         last_lifetime_kwh = 0,
         last_daily_cycles = 0,
         last_daily_runtime_sec = 0,
         last_total_cycles = 0,
         last_queued_sessions = 0,
         offline_alerted_at = NULL,
         updated_at = excluded.updated_at`
    )
      .bind(
        parsed.data.device_id,
        account.id,
        finalName,
        parsed.data.board,
        parsed.data.firmware_version,
        apiKeyHash,
        nowSec,
        nowSec,
        nowSec,
        tokenNameTrimmed,
        finalName
      )
      .run();

    const origin = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    const tzPosix = ianaToPosixTz(account.timezone);
    const responseName = tokenNameTrimmed || existingDevice?.name || finalName;

    return c.json({
      ok: true,
      device_id: parsed.data.device_id,
      device_name: responseName,
      api_key: apiKey,
      backend_url: origin,
      timezone_posix: tzPosix,
    });
  });

  // Bearer device authentication for /devices/:device_id/*
  app.use('/devices/:device_id/*', async (c, next) => {
    const deviceId = c.req.param('device_id');
    const auth = c.req.header('Authorization') || '';
    if (!auth.startsWith('Bearer ')) {
      return c.json({ ok: false, error: 'Missing Bearer token' }, 401);
    }
    const token = auth.slice(7).trim();
    if (!token) {
      return c.json({ ok: false, error: 'Empty Bearer token' }, 401);
    }

    const dev = await c.env.DB.prepare(`SELECT * FROM devices WHERE id = ?`)
      .bind(deviceId)
      .first<DeviceRow>();
    if (!dev) {
      return c.json({ ok: false, error: 'Unknown device' }, 401);
    }

    const presentedHash = await sha256Hex(token);
    if (!constantTimeEqual(presentedHash, dev.api_key_hash)) {
      return c.json({ ok: false, error: 'Invalid API key' }, 401);
    }

    c.set('device', dev);
    await next();
  });

  // 1. POST /api/v1/devices/:device_id/telemetry — single-row D1 update + inline commands
  app.post('/devices/:device_id/telemetry', async (c) => {
    const dev = c.get('device');
    const raw = await c.req.json().catch(() => null);
    const parsed = telemetrySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid telemetry payload' }, 400);
    }

    const d = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const safePumpState = VALID_PUMP_STATES.has(d.pump_state) ? d.pump_state : 'IDLE';
    const onlineStatus = safePumpState === 'SAFE_MODE' ? 'SAFE_MODE' : 'ONLINE';
    const safePowerW = clampNum(d.power_w, 0, 25000);
    const safeVoltageV = clampNum(d.voltage_v, 0, 500);
    const safeCurrentA = clampNum(d.current_a, 0, 100);
    const safePf = clampNum(d.power_factor, 0, 1);
    const safeDailyKwh = clampNum(d.daily_kwh, 0, 100_000);
    const safeLifetimeKwh = clampNum(d.lifetime_kwh, 0, 10_000_000);

    // Atomic offline recovery claim prevents duplicate Back Online notifications on concurrent heartbeats
    const recUpd = await c.env.DB.prepare(
      `UPDATE devices
       SET offline_alerted_at = NULL
       WHERE id = ? AND online_status = 'OFFLINE' AND offline_alerted_at IS NOT NULL`
    )
      .bind(dev.id)
      .run();
    const sendRecoveryAlert = (recUpd.meta?.changes ?? 0) === 1;

    await c.env.DB.prepare(
      `UPDATE devices
       SET board = ?, firmware_version = ?, last_seen = ?, online_status = ?,
           last_pump_state = ?, last_relay_on = ?, last_power_w = ?,
           last_voltage_v = ?, last_current_a = ?, last_power_factor = ?,
           last_daily_kwh = ?, last_lifetime_kwh = ?,
           last_daily_cycles = COALESCE(?, last_daily_cycles),
           last_daily_runtime_sec = COALESCE(?, last_daily_runtime_sec),
           last_total_cycles = COALESCE(?, last_total_cycles),
           last_rssi_dbm = ?, last_free_heap_bytes = ?, last_queued_sessions = ?,
           offline_alerted_at = NULL, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        d.board,
        d.firmware_version,
        nowSec,
        onlineStatus,
        safePumpState,
        d.relay_on ? 1 : 0,
        safePowerW,
        safeVoltageV,
        safeCurrentA,
        safePf,
        safeDailyKwh,
        safeLifetimeKwh,
        d.daily_cycles ?? null,
        d.daily_runtime_sec ?? null,
        d.total_cycles ?? null,
        d.rssi_dbm ?? null,
        d.free_heap_bytes ?? null,
        d.queued_sessions,
        nowSec,
        dev.id
      )
      .run();

    // Send "Back Online" recovery alert asynchronously so plug gets a sub-50ms HTTP reply
    if (sendRecoveryAlert) {
      const recoveryWork = (async () => {
        const msg = `"${dev.name}" is back online (${safeVoltageV.toFixed(1)} V, Wi-Fi ${d.rssi_dbm ?? '--'} dBm).`;
        await c.env.DB.prepare(
          `INSERT INTO alerts (device_id, owner_id, severity, type, message, ts_epoch, acknowledged)
           VALUES (?, ?, 'INFO', 'DEVICE_ONLINE', ?, ?, 0)`
        )
          .bind(dev.id, dev.owner_id, msg, nowSec)
          .run();

        const account = await c.env.DB.prepare(
          `SELECT id, email, timezone, notify_json FROM accounts WHERE id = ?`
        )
          .bind(dev.owner_id)
          .first<Pick<AccountRow, 'id' | 'email' | 'timezone' | 'notify_json'>>();
        if (account) {
          await dispatchCustomerAlert(
            c.env,
            account,
            {
              deviceId: dev.id,
              deviceName: dev.name,
              severity: 'INFO',
              type: 'DEVICE_ONLINE',
              message: msg,
              tsEpoch: nowSec,
            },
            fetchImpl
          );
        }
      })();
      await runBackgroundTask(c, recoveryWork);
    }

    // Push notification on meaningful pump status or relay state transitions (skip initial boot/pair)
    if (dev.last_seen !== null) {
      const prevState = dev.last_pump_state;
      const prevRelay = Boolean(dev.last_relay_on);
      const isTransient =
        safePumpState === 'STARTING_DEBOUNCE' || safePumpState === 'STOPPING_DEBOUNCE';

      let statusPush: { title: string; body: string; tag: string; type: string } | null = null;
      if (!isTransient) {
        if (prevState !== 'RUNNING' && safePumpState === 'RUNNING') {
          statusPush = {
            title: `Pump Started: ${dev.name}`,
            body: `${dev.name} is now running (${Math.round(safePowerW)} W, ${safeCurrentA.toFixed(2)} A).`,
            tag: `pump-status-${dev.id}`,
            type: 'PUMP_STARTED',
          };
        } else if (
          (prevState === 'LOCKOUT_AUTO_SHUTOFF' ||
            prevState === 'LOCKOUT_OVERCURRENT' ||
            prevState === 'SAFE_MODE') &&
          safePumpState === 'IDLE'
        ) {
          statusPush = {
            title: `Pump Ready: ${dev.name}`,
            body: `${dev.name} cleared ${prevState} and returned to IDLE.`,
            tag: `pump-status-${dev.id}`,
            type: 'PUMP_STATE_CHANGED',
          };
        } else if (prevRelay !== d.relay_on) {
          statusPush = {
            title: `${d.relay_on ? 'Power Restored' : 'Power Turned Off'}: ${dev.name}`,
            body: `${dev.name} relay switched ${d.relay_on ? 'ON' : 'OFF'}.`,
            tag: `pump-relay-${dev.id}`,
            type: 'PUMP_STATE_CHANGED',
          };
        }
      }

      if (statusPush) {
        const pushPayload = statusPush;
        const statusWork = (async () => {
          const account = await c.env.DB.prepare(
            `SELECT email, notify_json FROM accounts WHERE id = ?`
          )
            .bind(dev.owner_id)
            .first<Pick<AccountRow, 'email' | 'notify_json'>>();
          if (account) {
            await dispatchStatusPush(
              c.env,
              dev.owner_id,
              account,
              {
                title: pushPayload.title,
                body: pushPayload.body,
                tag: pushPayload.tag,
                type: pushPayload.type,
                deviceId: dev.id,
                severity: 'INFO',
                tsEpoch: nowSec,
              },
              fetchImpl
            );
          }
        })();
        await runBackgroundTask(c, statusWork);
      }
    }

    // Expire stale (>15 min), over-retried (>=5), or already-delivered single-shot commands
    const expireBefore = nowSec - 900;
    await c.env.DB.prepare(
      `UPDATE commands
       SET status = 'EXPIRED'
       WHERE device_id = ?
         AND status IN ('PENDING', 'DELIVERED')
         AND (
           created_at < ?
           OR delivery_attempts >= 5
           OR (status = 'DELIVERED' AND type IN ('REBOOT', 'TRIGGER_OTA'))
         )`
    )
      .bind(dev.id, expireBefore)
      .run();

    // Fetch up to 2 inline commands (matches firmware kMaxInlineCommands = 2)
    const { results: pendingCmds } = await c.env.DB.prepare(
      `SELECT id, type, payload_json, status
       FROM commands
       WHERE device_id = ? AND status IN ('PENDING', 'DELIVERED')
       ORDER BY created_at ASC
       LIMIT 2`
    )
      .bind(dev.id)
      .all<{ id: string; type: string; payload_json: string; status: string }>();

    if (pendingCmds.length > 0) {
      const updates = pendingCmds.map((cmd) =>
        c.env.DB.prepare(
          `UPDATE commands
           SET status = 'DELIVERED',
               delivery_attempts = delivery_attempts + 1,
               last_delivered_at = ?
           WHERE id = ? AND device_id = ?`
        ).bind(nowSec, cmd.id, dev.id)
      );
      await c.env.DB.batch(updates);
    }

    return c.json({
      ok: true,
      server_epoch: nowSec,
      commands: pendingCmds.map((cmd) => ({
        id: cmd.id,
        type: cmd.type,
        payload: JSON.parse(cmd.payload_json || '{}') as Record<string, unknown>,
      })),
    });
  });

  // 2. POST /api/v1/devices/:device_id/sessions — idempotent pump cycle history scoped to (device_id, event_id)
  app.post('/devices/:device_id/sessions', async (c) => {
    const dev = c.get('device');
    const raw = await c.req.json().catch(() => null);
    const parsed = sessionSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid session payload' }, 400);
    }

    const s = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const { startEpoch, endEpoch } = normalizeSessionEpochs(
      s.start_epoch,
      s.end_epoch,
      s.duration_sec,
      nowSec
    );

    const ins = await c.env.DB.prepare(
      `INSERT INTO pump_sessions (
         device_id, owner_id, event_id, start_epoch, end_epoch,
         duration_sec, energy_wh, avg_watts, peak_watts, peak_amps,
         avg_voltage, stop_reason, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id, event_id) DO NOTHING`
    )
      .bind(
        dev.id,
        dev.owner_id,
        s.event_id,
        startEpoch,
        endEpoch,
        s.duration_sec,
        s.energy_wh,
        s.avg_watts,
        s.peak_watts,
        s.peak_amps,
        s.avg_voltage,
        s.stop_reason,
        nowSec
      )
      .run();

    const duplicate = (ins.meta?.changes ?? 0) === 0;

    if (!duplicate && endEpoch >= nowSec - 180) {
      const durSec = Math.max(0, Math.round(s.duration_sec));
      const durTxt = durSec < 60 ? `${durSec}s` : `${Math.floor(durSec / 60)}m ${durSec % 60}s`;
      const stopWork = (async () => {
        const account = await c.env.DB.prepare(
          `SELECT email, notify_json FROM accounts WHERE id = ?`
        )
          .bind(dev.owner_id)
          .first<Pick<AccountRow, 'email' | 'notify_json'>>();
        if (account) {
          await dispatchStatusPush(
            c.env,
            dev.owner_id,
            account,
            {
              title: `Pump Stopped: ${dev.name}`,
              body: `Ran ${durTxt} · avg ${Math.round(s.avg_watts)} W (peak ${Math.round(s.peak_watts)} W) · ${s.energy_wh.toFixed(1)} Wh (${s.stop_reason}).`,
              tag: `pump-status-${dev.id}`,
              type: 'PUMP_STOPPED',
              deviceId: dev.id,
              severity: s.stop_reason === 'NORMAL' ? 'INFO' : 'WARNING',
              tsEpoch: endEpoch,
            },
            fetchImpl
          );
        }
      })();
      await runBackgroundTask(c, stopWork);
    }

    return c.json(
      { ok: true, event_id: s.event_id, duplicate },
      duplicate ? 200 : 201
    );
  });

  // 2b. POST /api/v1/devices/:device_id/sessions/batch — bulk idempotent replay (up to 20 sessions)
  app.post('/devices/:device_id/sessions/batch', async (c) => {
    const dev = c.get('device');
    const raw = await c.req.json().catch(() => null);
    const parsed = batchSessionsSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid batch session payload' }, 400);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const stmts = parsed.data.sessions.map((s) => {
      const { startEpoch, endEpoch } = normalizeSessionEpochs(
        s.start_epoch,
        s.end_epoch,
        s.duration_sec,
        nowSec
      );
      return c.env.DB.prepare(
        `INSERT INTO pump_sessions (
           device_id, owner_id, event_id, start_epoch, end_epoch,
           duration_sec, energy_wh, avg_watts, peak_watts, peak_amps,
           avg_voltage, stop_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, event_id) DO NOTHING`
      ).bind(
        dev.id,
        dev.owner_id,
        s.event_id,
        startEpoch,
        endEpoch,
        s.duration_sec,
        s.energy_wh,
        s.avg_watts,
        s.peak_watts,
        s.peak_amps,
        s.avg_voltage,
        s.stop_reason,
        nowSec
      );
    });

    const results = await c.env.DB.batch(stmts);
    let inserted = 0;
    for (const r of results) {
      if ((r.meta?.changes ?? 0) > 0) inserted++;
    }
    return c.json({
      ok: true,
      inserted,
      duplicates: parsed.data.sessions.length - inserted,
    });
  });

  // 3. POST /api/v1/devices/:device_id/alerts — persist + relay immediately (with flood dedupe)
  app.post('/devices/:device_id/alerts', async (c) => {
    const dev = c.get('device');
    const raw = await c.req.json().catch(() => null);
    const parsed = alertSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid alert payload' }, 400);
    }

    const a = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const tsEpoch = a.ts_epoch >= 1_700_000_000 ? a.ts_epoch : nowSec;

    // Dedupe same alert type within 60s and cap 30 alerts/hour per device
    const dupRecent = await c.env.DB.prepare(
      `SELECT id FROM alerts WHERE device_id = ? AND type = ? AND ts_epoch >= ? LIMIT 1`
    )
      .bind(dev.id, a.type, nowSec - 60)
      .first<{ id: number }>();

    if (dupRecent) {
      return c.json({ ok: true, alert_id: dupRecent.id, deduplicated: true }, 201);
    }

    const hourCountRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM alerts WHERE device_id = ? AND ts_epoch >= ?`
    )
      .bind(dev.id, nowSec - 3600)
      .first<{ cnt: number }>();
    if ((hourCountRow?.cnt ?? 0) >= 30) {
      return c.json({ ok: true, alert_id: 0, rate_limited: true }, 201);
    }

    const ins = await c.env.DB.prepare(
      `INSERT INTO alerts (device_id, owner_id, severity, type, message, ts_epoch, acknowledged)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    )
      .bind(dev.id, dev.owner_id, a.severity, a.type, a.message, tsEpoch)
      .run();

    const account = await c.env.DB.prepare(
      `SELECT id, email, timezone, notify_json FROM accounts WHERE id = ?`
    )
      .bind(dev.owner_id)
      .first<Pick<AccountRow, 'id' | 'email' | 'timezone' | 'notify_json'>>();

    if (account) {
      const dispatchWork = dispatchCustomerAlert(
        c.env,
        account,
        {
          deviceId: dev.id,
          deviceName: dev.name,
          severity: a.severity,
          type: a.type,
          message: a.message,
          tsEpoch,
        },
        fetchImpl
      );
      await runBackgroundTask(c, dispatchWork);
    }

    return c.json(
      { ok: true, alert_id: ins.meta?.last_row_id ?? 0 },
      201
    );
  });

  // 4. POST /api/v1/devices/:device_id/commands/:cmd_id/ack
  app.post('/devices/:device_id/commands/:cmd_id/ack', async (c) => {
    const dev = c.get('device');
    const cmdId = c.req.param('cmd_id');
    const raw = await c.req.json().catch(() => null);
    const parsed = ackSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid ACK payload' }, 400);
    }

    const cmd = await c.env.DB.prepare(
      `SELECT id, type, payload_json FROM commands WHERE id = ? AND device_id = ?`
    )
      .bind(cmdId, dev.id)
      .first<{ id: string; type: string; payload_json: string }>();

    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `UPDATE commands
       SET status = ?, acked_at = ?, result_msg = ?
       WHERE id = ? AND device_id = ?`
    )
      .bind(parsed.data.status, nowSec, parsed.data.message, cmdId, dev.id)
      .run();

    // Immediately mirror confirmed relay/lockout changes so the portal never waits another heartbeat.
    if (parsed.data.status === 'SUCCESS' && cmd) {
      if (cmd.type === 'RELAY_OFF') {
        await c.env.DB.prepare(
          `UPDATE devices
           SET last_relay_on = 0,
               last_pump_state = CASE
                 WHEN last_pump_state LIKE 'LOCKOUT%' OR last_pump_state = 'SAFE_MODE' THEN last_pump_state
                 ELSE 'IDLE'
               END,
               last_power_w = 0,
               last_current_a = 0,
               last_seen = ?,
               online_status = CASE WHEN online_status = 'OFFLINE' THEN 'ONLINE' ELSE online_status END,
               updated_at = ?
           WHERE id = ?`
        )
          .bind(nowSec, nowSec, dev.id)
          .run();
      } else if (cmd.type === 'RELAY_ON') {
        await c.env.DB.prepare(
          `UPDATE devices
           SET last_relay_on = 1,
               last_seen = ?,
               online_status = CASE WHEN online_status = 'OFFLINE' THEN 'ONLINE' ELSE online_status END,
               updated_at = ?
           WHERE id = ?`
        )
          .bind(nowSec, nowSec, dev.id)
          .run();
      } else if (cmd.type === 'RESET_LOCKOUT') {
        let turnOn = 1;
        try {
          const payload = JSON.parse(cmd.payload_json || '{}') as { relay_on?: unknown };
          if (payload && payload.relay_on === false) turnOn = 0;
        } catch {
          // Default to restoring relay ON on malformed payload
        }
        await c.env.DB.prepare(
          `UPDATE devices
           SET last_relay_on = ?,
               last_pump_state = 'IDLE',
               last_seen = ?,
               online_status = 'ONLINE',
               updated_at = ?
           WHERE id = ?`
        )
          .bind(turnOn, nowSec, nowSec, dev.id)
          .run();
      }
    }

    return c.json({ ok: true });
  });

  return app;
}
