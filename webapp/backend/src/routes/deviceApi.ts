import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { and, asc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppEnv } from '../config.js';
import { type DbContext, getGlobalSettings, type GlobalAppSettings } from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  requireDeviceAuth,
  requireDeviceOrUserAuth,
  type AuthVariables,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { detectServerNetworkInfo, ianaToPosixTz } from '../services/lanDiscovery.js';
import { dispatchAlertNotifications } from '../services/notifier.js';
import { computeDeviceHealth } from '../services/pumpHealth.js';
import { recordSessionRollup, recordTelemetryRollup } from '../services/rollups.js';
import { generateApiKey, sha256Hex } from '../utils/crypto.js';

const telemetrySchema = z.object({
  ts_epoch: z.number().int().nonnegative().default(0),
  uptime_sec: z.number().nonnegative().default(0),
  board: z.string().min(1).max(32).default('sonoff_s31'),
  firmware_version: z.string().min(1).max(32).default('1.0.0'),
  pump_state: z
    .enum([
      'IDLE',
      'STARTING_DEBOUNCE',
      'RUNNING',
      'STOPPING_DEBOUNCE',
      'LOCKOUT_AUTO_SHUTOFF',
      'LOCKOUT_OVERCURRENT',
      'SAFE_MODE',
    ])
    .default('IDLE'),
  relay_on: z.boolean().default(false),
  voltage_v: z.number().finite().min(0).max(400).default(0),
  current_a: z.number().finite().min(0).max(50).default(0),
  power_w: z.number().finite().min(0).max(10000).default(0),
  apparent_va: z.number().finite().min(0).max(12000).default(0),
  power_factor: z.number().finite().min(0).max(1).default(0),
  current_run_sec: z.number().nonnegative().default(0),
  lifetime_kwh: z.number().nonnegative().default(0),
  daily_kwh: z.number().nonnegative().default(0),
  daily_cycles: z.number().int().nonnegative().optional(),
  daily_runtime_sec: z.number().int().nonnegative().optional(),
  total_cycles: z.number().int().nonnegative().optional(),
  rssi_dbm: z.number().int().min(-127).max(31).optional(),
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

const pairClaimSchema = z.object({
  code: z.string().min(6).max(16),
  device_id: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/),
  device_name: z.string().max(64).optional().default(''),
  board: z.string().min(1).max(32).optional().default('sonoff_s31'),
  firmware_version: z.string().min(1).max(32).optional().default('1.0.7'),
});

export function createDeviceApiRoutes(ctx: DbContext, env: AppEnv) {
  const app = new Hono<{ Variables: AuthVariables }>();
  const deviceAuth = requireDeviceAuth(ctx.db);
  const claimLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 10,
    keyPrefix: 'pair_claim',
    trustProxy: env.trustProxy,
  });

  // 0. POST /api/v1/pair/claim — Cloud & Remote 6-Digit Pairing Code Claim (no pre-shared API key needed)
  app.post('/pair/claim', claimLimiter, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = pairClaimSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid pairing claim request' }, 400);
    }

    const cleanCode = parsed.data.code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const nowSec = Math.floor(Date.now() / 1000);

    const token = ctx.db
      .select()
      .from(schema.pairingTokens)
      .where(eq(schema.pairingTokens.code, cleanCode))
      .get();

    if (!token) {
      return c.json({ ok: false, error: 'Pairing code not found' }, 404);
    }
    if (token.claimedAt != null) {
      return c.json({ ok: false, error: 'Pairing code already used' }, 409);
    }
    if (token.expiresAt < nowSec) {
      return c.json({ ok: false, error: 'Pairing code expired — generate a new one' }, 410);
    }
    if ((token.failedAttempts || 0) >= 5) {
      return c.json({ ok: false, error: 'Too many invalid pairing attempts for this code' }, 429);
    }
    if (token.expectedDeviceId && token.expectedDeviceId !== parsed.data.device_id) {
      ctx.sqlite
        .prepare('UPDATE pairing_tokens SET failed_attempts = failed_attempts + 1 WHERE code = ?')
        .run(cleanCode);
      return c.json({ ok: false, error: 'Pairing code is locked to a different device' }, 403);
    }

    const existing = ctx.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.id, parsed.data.device_id))
      .get();

    if (existing && token.expectedDeviceId !== parsed.data.device_id) {
      return c.json(
        {
          ok: false,
          error:
            'Device ID already registered — generate a pairing code bound to expected_device_id or remove the old plug first',
        },
        409
      );
    }

    const settings = getGlobalSettings(ctx.db);
    const tzPosix = ianaToPosixTz(settings.timezone);
    const serverInfo = detectServerNetworkInfo(env);
    const apiKey = generateApiKey();
    const finalName =
      token.deviceName.trim() ||
      parsed.data.device_name.trim() ||
      parsed.data.device_id;

    try {
      ctx.sqlite.transaction(() => {
        const claimRes = ctx.sqlite
          .prepare(
            'UPDATE pairing_tokens SET claimed_at = ?, claimed_device_id = ? WHERE code = ? AND claimed_at IS NULL AND expires_at >= ?'
          )
          .run(nowSec, parsed.data.device_id, cleanCode, nowSec);
        if (claimRes.changes === 0) {
          throw new Error('CLAIM_CONFLICT');
        }

        if (existing) {
          ctx.db
            .update(schema.devices)
            .set({
              name: token.deviceName.trim() || existing.name,
              board: parsed.data.board,
              firmwareVersion: parsed.data.firmware_version,
              apiKeyHash: sha256Hex(apiKey),
              offlineAlertedAt: null,
              updatedAt: nowSec,
            })
            .where(eq(schema.devices.id, parsed.data.device_id))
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
              id: parsed.data.device_id,
              name: finalName,
              board: parsed.data.board,
              firmwareVersion: parsed.data.firmware_version,
              apiKeyHash: sha256Hex(apiKey),
              configJson: JSON.stringify(defaultCfg),
              onlineStatus: 'ONLINE',
              lastSeen: nowSec,
              createdAt: nowSec,
              updatedAt: nowSec,
            })
            .run();
        }
      })();
    } catch (err) {
      if (err instanceof Error && err.message === 'CLAIM_CONFLICT') {
        return c.json({ ok: false, error: 'Pairing code already used or expired' }, 409);
      }
      throw err;
    }

    return c.json({
      ok: true,
      device_id: parsed.data.device_id,
      device_name: finalName,
      api_key: apiKey,
      backend_url: serverInfo.server_url,
      timezone_posix: tzPosix,
    });
  });

  // 1. POST /api/v1/devices/:device_id/telemetry
  app.post('/devices/:device_id/telemetry', deviceAuth, async (c) => {
    const dev = c.get('device')!;
    const raw = await c.req.json().catch(() => null);
    const parsed = telemetrySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const tsEpoch = d.ts_epoch >= 1_700_000_000 ? d.ts_epoch : nowSec;
    const onlineStatus = d.pump_state === 'SAFE_MODE' ? 'SAFE_MODE' : 'ONLINE';
    const settings = getGlobalSettings(ctx.db);
    let wasOfflineAlerted = false;

    ctx.sqlite.transaction(() => {
      // Atomic check-and-clear so concurrent telemetry cannot fire duplicate DEVICE_ONLINE alerts
      if (dev.onlineStatus === 'OFFLINE') {
        const recov = ctx.sqlite
          .prepare('UPDATE devices SET offline_alerted_at = NULL WHERE id = ? AND offline_alerted_at IS NOT NULL')
          .run(dev.id);
        wasOfflineAlerted = recov.changes > 0;
      }

      ctx.db
        .insert(schema.telemetrySamples)
        .values({
          deviceId: dev.id,
          tsEpoch,
          voltageV: d.voltage_v,
          currentA: d.current_a,
          powerW: d.power_w,
          apparentVa: d.apparent_va,
          powerFactor: d.power_factor,
          lifetimeKwh: d.lifetime_kwh,
          dailyKwh: d.daily_kwh,
          pumpState: d.pump_state,
          relayOn: d.relay_on ? 1 : 0,
          rssiDbm: d.rssi_dbm ?? null,
          freeHeapBytes: d.free_heap_bytes ?? null,
        })
        .run();

      ctx.db
        .update(schema.devices)
        .set({
          board: d.board,
          firmwareVersion: d.firmware_version,
          lastSeen: nowSec,
          onlineStatus,
          lastPumpState: d.pump_state,
          lastRelayOn: d.relay_on ? 1 : 0,
          lastPowerW: d.power_w,
          lastVoltageV: d.voltage_v,
          lastCurrentA: d.current_a,
          lastPowerFactor: d.power_factor,
          lastLifetimeKwh: d.lifetime_kwh,
          lastDailyKwh: d.daily_kwh,
          lastRssiDbm: d.rssi_dbm ?? null,
          lastFreeHeapBytes: d.free_heap_bytes ?? null,
          lastQueuedSessions: d.queued_sessions,
          lastCurrentRunSec: d.current_run_sec,
          ...(d.daily_cycles !== undefined ? { lastDailyCycles: d.daily_cycles } : {}),
          ...(d.daily_runtime_sec !== undefined ? { lastDailyRuntimeSec: d.daily_runtime_sec } : {}),
          ...(d.total_cycles !== undefined ? { lastTotalCycles: d.total_cycles } : {}),
          offlineAlertedAt: null,
          updatedAt: nowSec,
        })
        .where(eq(schema.devices.id, dev.id))
        .run();

      recordTelemetryRollup(
        ctx.sqlite,
        dev.id,
        tsEpoch,
        d.voltage_v,
        d.power_w,
        d.lifetime_kwh,
        settings.timezone
      );
    })();

    // Automated backend watchdogs (Back-online recovery, Voltage brownout/surge, Daily kWh budget)
    const raiseWatchdogAlert = (
      type: string,
      severity: 'INFO' | 'WARNING' | 'CRITICAL',
      message: string,
      cooldownSec: number
    ) => {
      if (cooldownSec > 0) {
        const recent = ctx.db
          .select({ id: schema.alerts.id })
          .from(schema.alerts)
          .where(
            and(
              eq(schema.alerts.deviceId, dev.id),
              eq(schema.alerts.type, type),
              gte(schema.alerts.tsEpoch, nowSec - cooldownSec)
            )
          )
          .limit(1)
          .get();
        if (recent) return;
      }
      ctx.db
        .insert(schema.alerts)
        .values({
          deviceId: dev.id,
          severity,
          type,
          message,
          tsEpoch: nowSec,
          acknowledged: 0,
        })
        .run();
      void dispatchAlertNotifications(settings, {
        deviceId: dev.id,
        deviceName: dev.name,
        severity,
        type,
        message,
        tsEpoch: nowSec,
      });
    };

    if (wasOfflineAlerted) {
      raiseWatchdogAlert(
        'DEVICE_ONLINE',
        'INFO',
        `Device "${dev.name}" is back online (RSSI=${d.rssi_dbm ?? '--'} dBm, V=${d.voltage_v.toFixed(1)} V).`,
        0
      );
    }

    const th = settings.thresholds;
    if (d.voltage_v > 10) {
      if (th.voltage_min_v > 0 && d.voltage_v < th.voltage_min_v) {
        raiseWatchdogAlert(
          'VOLTAGE_OUT_OF_RANGE',
          'WARNING',
          `Low voltage brownout detected on "${dev.name}": ${d.voltage_v.toFixed(1)} V (< ${th.voltage_min_v} V).`,
          1800
        );
      } else if (th.voltage_max_v > 0 && d.voltage_v > th.voltage_max_v) {
        raiseWatchdogAlert(
          'VOLTAGE_OUT_OF_RANGE',
          'WARNING',
          `High voltage surge detected on "${dev.name}": ${d.voltage_v.toFixed(1)} V (> ${th.voltage_max_v} V).`,
          1800
        );
      }
    }

    if (th.daily_kwh_budget > 0 && d.daily_kwh >= th.daily_kwh_budget) {
      raiseWatchdogAlert(
        'DAILY_BUDGET_EXCEEDED',
        'WARNING',
        `Daily energy budget exceeded on "${dev.name}": ${d.daily_kwh.toFixed(3)} kWh (limit: ${th.daily_kwh_budget} kWh).`,
        43200
      );
    }

    // Expire stale or over-retried commands (24h age, >=5 attempts, or single-shot REBOOT/TRIGGER_OTA already delivered)
    ctx.db
      .update(schema.commands)
      .set({
        status: 'FAILED',
        ackedAt: nowSec,
        resultMsg: 'Expired before delivery',
      })
      .where(
        and(
          eq(schema.commands.deviceId, dev.id),
          inArray(schema.commands.status, ['PENDING', 'DELIVERED']),
          or(
            lt(schema.commands.createdAt, nowSec - 86400),
            and(
              eq(schema.commands.status, 'DELIVERED'),
              gte(schema.commands.deliveryAttempts, 5)
            ),
            and(
              eq(schema.commands.status, 'DELIVERED'),
              inArray(schema.commands.type, ['REBOOT', 'TRIGGER_OTA']),
              gte(schema.commands.deliveryAttempts, 1)
            )
          )
        )
      )
      .run();

    // Fetch up to 2 unacknowledged commands inline (matching ESP8266 max 2 commands & <=1400 B envelope)
    const pendingCmds = ctx.db
      .select()
      .from(schema.commands)
      .where(
        and(
          eq(schema.commands.deviceId, dev.id),
          inArray(schema.commands.status, ['PENDING', 'DELIVERED'])
        )
      )
      .orderBy(asc(schema.commands.createdAt))
      .limit(2)
      .all();

    const commandsOut: Array<{ id: string; type: string; payload: unknown }> = [];
    const deliveredIds: string[] = [];
    for (const cmd of pendingCmds) {
      let payload: unknown = {};
      try {
        payload = JSON.parse(cmd.payloadJson);
      } catch {
        payload = {};
      }
      const nextList = [...commandsOut, { id: cmd.id, type: cmd.type, payload }];
      const candidateSize = Buffer.byteLength(
        JSON.stringify({ ok: true, server_epoch: nowSec, commands: nextList }),
        'utf8'
      );
      if (candidateSize > 1400) {
        if (commandsOut.length === 0) {
          // Command payload exceeds single-envelope budget; mark failed instead of wedging queue
          ctx.db
            .update(schema.commands)
            .set({
              status: 'FAILED',
              ackedAt: nowSec,
              resultMsg: 'Command exceeded telemetry response limit',
            })
            .where(eq(schema.commands.id, cmd.id))
            .run();
        }
        break;
      }
      commandsOut.push({ id: cmd.id, type: cmd.type, payload });
      deliveredIds.push(cmd.id);
    }

    if (deliveredIds.length > 0) {
      ctx.db
        .update(schema.commands)
        .set({
          status: 'DELIVERED',
          deliveryAttempts: sql`${schema.commands.deliveryAttempts} + 1`,
          lastDeliveredAt: nowSec,
        })
        .where(inArray(schema.commands.id, deliveredIds))
        .run();
    }

    return c.json({
      ok: true,
      server_epoch: nowSec,
      commands: commandsOut,
    });
  });

  const ingestPumpSession = (
    s: z.infer<typeof sessionSchema>,
    dev: schema.DeviceRow,
    nowSec: number,
    settings: GlobalAppSettings
  ): { duplicate: boolean } => {
    const endEpoch = s.end_epoch >= 1_700_000_000 ? s.end_epoch : nowSec;
    const startEpoch =
      s.start_epoch >= 1_700_000_000
        ? s.start_epoch
        : Math.max(0, endEpoch - Math.round(s.duration_sec));

    const existing = ctx.db
      .select({ id: schema.pumpSessions.id })
      .from(schema.pumpSessions)
      .where(
        and(
          eq(schema.pumpSessions.deviceId, dev.id),
          eq(schema.pumpSessions.eventId, s.event_id)
        )
      )
      .get();

    if (existing) {
      return { duplicate: true };
    }

    try {
      ctx.sqlite.transaction(() => {
        ctx.db
          .insert(schema.pumpSessions)
          .values({
            deviceId: dev.id,
            eventId: s.event_id,
            startEpoch,
            endEpoch,
            durationSec: s.duration_sec,
            energyWh: s.energy_wh,
            avgWatts: s.avg_watts,
            peakWatts: s.peak_watts,
            peakAmps: s.peak_amps,
            avgVoltage: s.avg_voltage,
            stopReason: s.stop_reason,
            createdAt: nowSec,
          })
          .run();

        recordSessionRollup(
          ctx.sqlite,
          dev.id,
          startEpoch || nowSec,
          s.energy_wh,
          s.duration_sec,
          s.peak_watts,
          settings.timezone
        );
      })();
      return { duplicate: false };
    } catch (err) {
      if (String(err).includes('UNIQUE constraint')) {
        return { duplicate: true };
      }
      throw err;
    }
  };

  // 2. POST /api/v1/devices/:device_id/sessions (Idempotent via unique (device_id, event_id))
  app.post('/devices/:device_id/sessions', deviceAuth, async (c) => {
    const dev = c.get('device')!;
    const raw = await c.req.json().catch(() => null);
    const parsed = sessionSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const s = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const settings = getGlobalSettings(ctx.db);
    const { duplicate } = ingestPumpSession(s, dev, nowSec, settings);
    if (duplicate) {
      return c.json({ ok: true, event_id: s.event_id, duplicate: true }, 200);
    }

    // Short-cycling / stuck check-valve watchdog
    if (settings.thresholds.max_cycles_per_hour > 0) {
      const recentRuns = ctx.db
        .select({ id: schema.pumpSessions.id })
        .from(schema.pumpSessions)
        .where(
          and(
            eq(schema.pumpSessions.deviceId, dev.id),
            gte(schema.pumpSessions.startEpoch, nowSec - 3600)
          )
        )
        .all();
      if (recentRuns.length >= settings.thresholds.max_cycles_per_hour) {
        const recentAlert = ctx.db
          .select({ id: schema.alerts.id })
          .from(schema.alerts)
          .where(
            and(
              eq(schema.alerts.deviceId, dev.id),
              eq(schema.alerts.type, 'CYCLE_ANOMALY'),
              gte(schema.alerts.tsEpoch, nowSec - 3600)
            )
          )
          .limit(1)
          .get();
        if (!recentAlert) {
          const msg = `Short-cycling detected on "${dev.name}": ${recentRuns.length} pump runs in the last hour (limit: ${settings.thresholds.max_cycles_per_hour}/hr). Check float switch or check valve.`;
          ctx.db
            .insert(schema.alerts)
            .values({
              deviceId: dev.id,
              severity: 'WARNING',
              type: 'CYCLE_ANOMALY',
              message: msg,
              tsEpoch: nowSec,
              acknowledged: 0,
            })
            .run();
          void dispatchAlertNotifications(settings, {
            deviceId: dev.id,
            deviceName: dev.name,
            severity: 'WARNING',
            type: 'CYCLE_ANOMALY',
            message: msg,
            tsEpoch: nowSec,
          });
        }
      }
    }

    // Motor wear drift & maintenance service reminders (debounced 7 days)
    const health = computeDeviceHealth(ctx, dev.id, settings, nowSec);
    if (health) {
      const checkHealthAlert = (type: string, condition: boolean, msg: string) => {
        if (!condition) return;
        const prev = ctx.db
          .select({ id: schema.alerts.id })
          .from(schema.alerts)
          .where(
            and(
              eq(schema.alerts.deviceId, dev.id),
              eq(schema.alerts.type, type),
              gte(schema.alerts.tsEpoch, nowSec - 7 * 86400)
            )
          )
          .limit(1)
          .get();
        if (prev) return;
        ctx.db
          .insert(schema.alerts)
          .values({
            deviceId: dev.id,
            severity: 'WARNING',
            type,
            message: msg,
            tsEpoch: nowSec,
            acknowledged: 0,
          })
          .run();
        void dispatchAlertNotifications(settings, {
          deviceId: dev.id,
          deviceName: dev.name,
          severity: 'WARNING',
          type,
          message: msg,
          tsEpoch: nowSec,
        });
      };

      const warnPct = settings.thresholds.motor_drift_warn_pct || 20;
      checkHealthAlert(
        'MOTOR_WEAR_DRIFT',
        health.motor.sample_count >= 6 &&
          (health.motor.watts_drift_pct >= warnPct || health.motor.amps_drift_pct >= warnPct),
        `Motor wear drift on "${dev.name}": power ${health.motor.watts_drift_pct >= 0 ? '+' : ''}${health.motor.watts_drift_pct}% (${health.motor.baseline_watts}W -> ${health.motor.recent_watts}W), peak amps ${health.motor.amps_drift_pct >= 0 ? '+' : ''}${health.motor.amps_drift_pct}%.`
      );
      checkHealthAlert(
        'MAINTENANCE_DUE',
        health.maintenance.service_due,
        `Maintenance due on "${dev.name}": ${health.maintenance.hours_since_service} hrs / ${health.maintenance.cycles_since_service} cycles since last service.`
      );
    }

    return c.json({ ok: true, event_id: s.event_id, duplicate: false }, 201);
  });

  // 2b. POST /api/v1/devices/:device_id/sessions/batch
  const batchSessionsSchema = z.object({
    sessions: z.array(sessionSchema).min(1).max(50),
  });
  app.post('/devices/:device_id/sessions/batch', deviceAuth, async (c) => {
    const dev = c.get('device')!;
    const raw = await c.req.json().catch(() => null);
    const parsed = batchSessionsSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const settings = getGlobalSettings(ctx.db);
    let inserted = 0;
    let duplicates = 0;
    for (const s of parsed.data.sessions) {
      const { duplicate } = ingestPumpSession(s, dev, nowSec, settings);
      if (duplicate) duplicates++;
      else inserted++;
    }
    return c.json({ ok: true, inserted, duplicates }, 200);
  });

  // 3. POST /api/v1/devices/:device_id/alerts
  app.post('/devices/:device_id/alerts', deviceAuth, async (c) => {
    const dev = c.get('device')!;
    const raw = await c.req.json().catch(() => null);
    const parsed = alertSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const a = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const tsEpoch = a.ts_epoch >= 1_700_000_000 ? a.ts_epoch : nowSec;

    const dup = ctx.db
      .select({ id: schema.alerts.id })
      .from(schema.alerts)
      .where(
        and(
          eq(schema.alerts.deviceId, dev.id),
          eq(schema.alerts.type, a.type),
          gte(schema.alerts.tsEpoch, nowSec - 60)
        )
      )
      .limit(1)
      .get();
    if (dup) {
      return c.json({ ok: true, alert_id: dup.id, deduped: true }, 200);
    }

    const hourlyRow = ctx.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM alerts WHERE device_id = ? AND ts_epoch >= ?')
      .get(dev.id, nowSec - 3600) as { cnt: number };
    if ((hourlyRow?.cnt || 0) >= 30) {
      return c.json({ ok: false, error: 'Hourly device alert limit reached' }, 429);
    }

    const inserted = ctx.db
      .insert(schema.alerts)
      .values({
        deviceId: dev.id,
        severity: a.severity,
        type: a.type,
        message: a.message,
        tsEpoch,
        acknowledged: 0,
      })
      .returning({ id: schema.alerts.id })
      .get();

    if (a.type === 'SAFE_MODE') {
      ctx.db
        .update(schema.devices)
        .set({ onlineStatus: 'SAFE_MODE', lastPumpState: 'SAFE_MODE', updatedAt: nowSec })
        .where(eq(schema.devices.id, dev.id))
        .run();
    }

    // Fire outbound webhook notifications asynchronously so device HTTP response stays instant.
    const settings = getGlobalSettings(ctx.db);
    void dispatchAlertNotifications(settings, {
      deviceId: dev.id,
      deviceName: dev.name,
      severity: a.severity,
      type: a.type,
      message: a.message,
      tsEpoch,
    });

    return c.json({ ok: true, alert_id: inserted.id }, 201);
  });

  // 4. POST /api/v1/devices/:device_id/commands/:cmd_id/ack
  app.post('/devices/:device_id/commands/:cmd_id/ack', deviceAuth, async (c) => {
    const dev = c.get('device')!;
    const cmdId = c.req.param('cmd_id');
    const raw = await c.req.json().catch(() => null);
    const parsed = ackSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.flatten() }, 400);
    }

    const cmd = ctx.db
      .select()
      .from(schema.commands)
      .where(and(eq(schema.commands.id, cmdId), eq(schema.commands.deviceId, dev.id)))
      .get();

    if (!cmd) {
      return c.json({ ok: false, error: 'Command not found' }, 404);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    ctx.db
      .update(schema.commands)
      .set({
        status: parsed.data.status,
        ackedAt: nowSec,
        resultMsg: parsed.data.message,
      })
      .where(eq(schema.commands.id, cmdId))
      .run();

    // Mirror acknowledged config / calibration / relay updates into devices
    if (
      parsed.data.status === 'SUCCESS' &&
      (cmd.type === 'UPDATE_CONFIG' || cmd.type === 'UPDATE_CALIBRATION')
    ) {
      try {
        const currentCfg = JSON.parse(dev.configJson || '{}') as Record<string, unknown>;
        const deltaCfg = JSON.parse(cmd.payloadJson || '{}') as Record<string, unknown>;
        const merged = { ...currentCfg, ...deltaCfg };
        ctx.db
          .update(schema.devices)
          .set({ configJson: JSON.stringify(merged), updatedAt: nowSec })
          .where(eq(schema.devices.id, dev.id))
          .run();
      } catch {
        // Ignore non-object payloads
      }
    } else if (parsed.data.status === 'SUCCESS' && cmd.type === 'RELAY_OFF') {
      const nextPumpState =
        dev.lastPumpState.startsWith('LOCKOUT') || dev.lastPumpState === 'SAFE_MODE'
          ? dev.lastPumpState
          : 'IDLE';
      ctx.db
        .update(schema.devices)
        .set({
          lastRelayOn: 0,
          lastPumpState: nextPumpState,
          lastPowerW: 0,
          lastCurrentA: 0,
          lastSeen: nowSec,
          onlineStatus: dev.onlineStatus === 'OFFLINE' ? 'ONLINE' : dev.onlineStatus,
          updatedAt: nowSec,
        })
        .where(eq(schema.devices.id, dev.id))
        .run();
    } else if (parsed.data.status === 'SUCCESS' && cmd.type === 'RELAY_ON') {
      ctx.db
        .update(schema.devices)
        .set({
          lastRelayOn: 1,
          lastSeen: nowSec,
          onlineStatus: dev.onlineStatus === 'OFFLINE' ? 'ONLINE' : dev.onlineStatus,
          updatedAt: nowSec,
        })
        .where(eq(schema.devices.id, dev.id))
        .run();
    } else if (parsed.data.status === 'SUCCESS' && cmd.type === 'RESET_LOCKOUT') {
      let turnOn = 1;
      try {
        const payload = JSON.parse(cmd.payloadJson || '{}') as { relay_on?: unknown };
        if (payload && payload.relay_on === false) turnOn = 0;
      } catch {
        // Default to restoring relay ON on malformed payload
      }
      ctx.db
        .update(schema.devices)
        .set({
          lastRelayOn: turnOn,
          lastPumpState: 'IDLE',
          lastSeen: nowSec,
          onlineStatus: 'ONLINE',
          updatedAt: nowSec,
        })
        .where(eq(schema.devices.id, dev.id))
        .run();
    }

    return c.json({ ok: true });
  });

  // 5. GET /api/v1/ota/releases/:release_id/download (+ short /api/v1/ota/r/:release_id for ESP8266 URL limits)
  const serveOtaRelease = (c: {
    req: { param: (k: string) => string };
    json: (body: unknown, status?: number) => Response;
  }) => {
    const releaseId = Number(c.req.param('release_id'));
    if (!Number.isInteger(releaseId) || releaseId <= 0) {
      return c.json({ ok: false, error: 'Invalid release ID' }, 400);
    }

    const rel = ctx.db
      .select()
      .from(schema.otaReleases)
      .where(eq(schema.otaReleases.id, releaseId))
      .get();
    if (!rel) {
      return c.json({ ok: false, error: 'OTA release not found' }, 404);
    }

    const fullPath = path.join(env.otaDir, path.basename(rel.filename));
    if (!fs.existsSync(fullPath)) {
      return c.json({ ok: false, error: 'Firmware binary missing on disk' }, 404);
    }

    const stat = fs.statSync(fullPath);
    const stream = fs.createReadStream(fullPath);
    const safeBoard = rel.board.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeVer = rel.version.replace(/[^a-zA-Z0-9._-]/g, '');
    return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(stat.size),
        'Content-Disposition': `attachment; filename="${safeBoard}-${safeVer}.bin"`,
        'X-Firmware-Board': safeBoard,
        'X-Firmware-Version': safeVer,
        'X-Firmware-MD5': rel.md5,
        'X-Firmware-SHA256': rel.sha256,
      },
    });
  };

  app.get(
    '/ota/releases/:release_id/download',
    requireDeviceOrUserAuth(ctx.db, env.jwtSecret),
    (c) => serveOtaRelease(c as never)
  );
  app.get(
    '/ota/r/:release_id',
    requireDeviceOrUserAuth(ctx.db, env.jwtSecret),
    (c) => serveOtaRelease(c as never)
  );

  return app;
}
