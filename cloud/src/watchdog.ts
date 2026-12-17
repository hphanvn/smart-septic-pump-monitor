import { computeFleetInsights, type InsightSessionRow } from './insights.js';
import { dispatchCustomerAlert } from './notifier.js';
import { parseNotifySettings, type CloudEnv, type DeviceRow } from './types.js';

interface StaleDeviceJoinRow {
  id: string;
  owner_id: string;
  name: string;
  last_seen: number;
  email: string;
  timezone: string;
  offline_timeout_sec: number;
  notify_json: string;
}

/**
 * Executed every minute by Cloudflare Cron Trigger (`* * * * *`).
 * Detects any plug that stopped sending heartbeats beyond its owner's timeout,
 * marks it OFFLINE atomically in bounded batches, and notifies owners in chunks.
 */
export async function runOfflineWatchdog(
  env: CloudEnv,
  nowSec = Math.floor(Date.now() / 1000),
  fetchImpl: typeof fetch = fetch
): Promise<{ checked: number; alerted: number }> {
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.owner_id, d.name, d.last_seen,
            a.email, a.timezone, a.offline_timeout_sec, a.notify_json
     FROM devices d
     INNER JOIN accounts a ON a.id = d.owner_id
     WHERE d.online_status != 'OFFLINE'
       AND d.last_seen IS NOT NULL
       AND d.last_seen < ?
       AND (? - d.last_seen) > a.offline_timeout_sec
     ORDER BY d.last_seen ASC
     LIMIT 200`
  )
    .bind(nowSec - 60, nowSec)
    .all<StaleDeviceJoinRow>();

  let alerted = 0;

  for (let i = 0; i < results.length; i += 10) {
    const chunk = results.slice(i, i + 10);
    const chunkResults = await Promise.allSettled(
      chunk.map(async (row) => {
        const minsAgo = Math.max(1, Math.round((nowSec - row.last_seen) / 60));
        const message = `Power or Wi-Fi connection lost on "${row.name}" — last heard from ${minsAgo} min ago.`;

        // Atomic status transition guard prevents duplicate alerts if two cron invocations overlap
        const upd = await env.DB.prepare(
          `UPDATE devices
           SET online_status = 'OFFLINE', offline_alerted_at = ?, updated_at = ?
           WHERE id = ? AND online_status != 'OFFLINE'`
        )
          .bind(nowSec, nowSec, row.id)
          .run();

        const changed = upd.meta?.changes ?? 0;
        if (changed === 0) return false;

        await env.DB.prepare(
          `INSERT INTO alerts (device_id, owner_id, severity, type, message, ts_epoch, acknowledged)
           VALUES (?, ?, 'CRITICAL', 'DEVICE_OFFLINE', ?, ?, 0)`
        )
          .bind(row.id, row.owner_id, message, nowSec)
          .run();

        try {
          await dispatchCustomerAlert(
            env,
            {
              id: row.owner_id,
              email: row.email,
              timezone: row.timezone,
              notify_json: row.notify_json,
            },
            {
              deviceId: row.id,
              deviceName: row.name,
              severity: 'CRITICAL',
              type: 'DEVICE_OFFLINE',
              message,
              tsEpoch: nowSec,
            },
            fetchImpl
          );
        } catch (err) {
          console.warn('[watchdog] alert dispatch failed for', row.id, err);
        }
        return true;
      })
    );
    for (const r of chunkResults) {
      if (r.status === 'fulfilled' && r.value) alerted++;
    }
  }

  return { checked: results.length, alerted };
}

/**
 * Executed periodically (every 5 minutes) to dispatch proactive push/email alerts
 * for SHORT_CYCLING, INACTIVITY, MOTOR_DRIFT, and STORM_SURGE (cooldown 12h per device+code).
 */
export async function runProactiveInsightAlerts(
  env: CloudEnv,
  nowSec = Math.floor(Date.now() / 1000),
  fetchImpl: typeof fetch = fetch
): Promise<{ checked: number; alerted: number }> {
  const { results: devRows } = await env.DB.prepare(
    `SELECT d.id, d.owner_id, d.name, d.online_status, d.last_seen,
            d.last_pump_state, d.last_relay_on, d.last_daily_cycles,
            d.created_at, d.updated_at,
            a.email, a.timezone, a.notify_json
     FROM devices d
     INNER JOIN accounts a ON a.id = d.owner_id
     WHERE d.online_status = 'ONLINE'
     ORDER BY d.last_seen DESC
     LIMIT 100`
  ).all<
    Pick<
      DeviceRow,
      | 'id'
      | 'owner_id'
      | 'name'
      | 'online_status'
      | 'last_seen'
      | 'last_pump_state'
      | 'last_relay_on'
      | 'last_daily_cycles'
      | 'created_at'
      | 'updated_at'
    > & { email: string; timezone: string; notify_json: string }
  >();

  if (devRows.length === 0) return { checked: 0, alerted: 0 };

  const cutoff = nowSec - 14 * 86400;
  const byOwner = new Map<string, typeof devRows>();
  for (const row of devRows) {
    const list = byOwner.get(row.owner_id);
    if (list) list.push(row);
    else byOwner.set(row.owner_id, [row]);
  }

  let alerted = 0;
  const insightCodes = new Set(['SHORT_CYCLING', 'INACTIVITY', 'MOTOR_DRIFT', 'STORM_SURGE']);
  const cooldownCutoff = nowSec - 12 * 3600;

  for (const [ownerId, ownerDevices] of byOwner.entries()) {
    const sample = ownerDevices[0];
    const notify = parseNotifySettings(sample.notify_json, sample.email);
    const { results: sessRows } = await env.DB.prepare(
      `SELECT device_id, start_epoch, end_epoch, duration_sec, avg_watts, peak_watts, stop_reason
       FROM (
         SELECT device_id, start_epoch, end_epoch, duration_sec, avg_watts, peak_watts, stop_reason,
                ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY start_epoch DESC, id DESC) AS rn
         FROM pump_sessions
         WHERE owner_id = ? AND start_epoch >= ?
       )
       WHERE rn <= 200`
    )
      .bind(ownerId, cutoff)
      .all<InsightSessionRow>();

    const { device_insights } = computeFleetInsights(
      ownerDevices,
      sessRows,
      notify.device_profiles,
      sample.timezone,
      nowSec
    );

    for (const dev of ownerDevices) {
      const ins = device_insights[dev.id]?.insight;
      if (!ins) continue;
      for (const w of ins.warnings) {
        if (!insightCodes.has(w.code)) continue;
        try {
          const prev = await env.DB.prepare(
            `SELECT last_sent_at FROM insight_alerts WHERE device_id = ? AND code = ?`
          )
            .bind(dev.id, w.code)
            .first<{ last_sent_at: number }>();
          if (prev && prev.last_sent_at > cooldownCutoff) continue;

          await env.DB.prepare(
            `INSERT INTO insight_alerts (device_id, code, last_sent_at)
             VALUES (?, ?, ?)
             ON CONFLICT(device_id, code) DO UPDATE SET last_sent_at = excluded.last_sent_at`
          )
            .bind(dev.id, w.code, nowSec)
            .run();

          const msg = `${w.title}: ${w.detail}`;
          await env.DB.prepare(
            `INSERT INTO alerts (device_id, owner_id, severity, type, message, ts_epoch, acknowledged)
             VALUES (?, ?, 'WARNING', ?, ?, ?, 0)`
          )
            .bind(dev.id, ownerId, w.code, msg, nowSec)
            .run();

          await dispatchCustomerAlert(
            env,
            {
              id: ownerId,
              email: sample.email,
              timezone: sample.timezone,
              notify_json: sample.notify_json,
            },
            {
              deviceId: dev.id,
              deviceName: dev.name,
              severity: 'WARNING',
              type: w.code,
              message: msg,
              tsEpoch: nowSec,
            },
            fetchImpl
          );
          alerted++;
        } catch (err) {
          console.warn('[insights-cron] error for', dev.id, w.code, err);
        }
      }
    }
  }

  return { checked: devRows.length, alerted };
}

export async function pruneOldCloudRecords(
  env: CloudEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<void> {
  const cutoff = nowSec - 90 * 86400;
  try {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM commands WHERE created_at < ?`).bind(cutoff),
      env.DB.prepare(`DELETE FROM alerts WHERE ts_epoch < ?`).bind(cutoff),
      env.DB.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(nowSec - 7200),
      env.DB.prepare(`DELETE FROM pairing_codes WHERE expires_at < ?`).bind(nowSec - 86400),
    ]);
  } catch (err) {
    console.warn('[prune] cleanup error:', err);
  }
}
