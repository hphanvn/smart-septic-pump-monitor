import { and, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { type AppDb, getGlobalSettings } from '../db/index.js';
import * as schema from '../db/schema.js';
import { dispatchAlertNotifications } from './notifier.js';

export function startOfflineMonitor(db: AppDb): NodeJS.Timeout {
  let lastPruneSec = 0;

  const check = async () => {
    try {
      const settings = getGlobalSettings(db);
      const timeoutSec = Math.max(60, settings.offline_timeout_sec || 300);
      const nowSec = Math.floor(Date.now() / 1000);
      const cutoff = nowSec - timeoutSec;

      // 1. Offline Heartbeat Watchdog (covers both ONLINE and SAFE_MODE plugs)
      const staleDevices = db
        .select()
        .from(schema.devices)
        .where(
          and(
            inArray(schema.devices.onlineStatus, ['ONLINE', 'SAFE_MODE']),
            lt(schema.devices.lastSeen, cutoff),
            isNull(schema.devices.offlineAlertedAt)
          )
        )
        .all();

      for (const dev of staleDevices) {
        const missedSec = dev.lastSeen ? nowSec - dev.lastSeen : timeoutSec;
        const severity =
          dev.onlineStatus === 'SAFE_MODE' || dev.lastPumpState === 'RUNNING'
            ? 'CRITICAL'
            : 'WARNING';
        const msg = `Device "${dev.name}" missed heartbeats for ${Math.round(missedSec / 60)} min while ${dev.onlineStatus === 'SAFE_MODE' ? 'in SAFE MODE' : dev.lastPumpState} (offline threshold: ${Math.round(timeoutSec / 60)} min).`;

        db.update(schema.devices)
          .set({
            onlineStatus: 'OFFLINE',
            offlineAlertedAt: nowSec,
            updatedAt: nowSec,
          })
          .where(eq(schema.devices.id, dev.id))
          .run();

        db.insert(schema.alerts)
          .values({
            deviceId: dev.id,
            severity,
            type: 'DEVICE_OFFLINE',
            message: msg,
            tsEpoch: nowSec,
            acknowledged: 0,
          })
          .run();

        await dispatchAlertNotifications(settings, {
          deviceId: dev.id,
          deviceName: dev.name,
          severity,
          type: 'DEVICE_OFFLINE',
          message: msg,
          tsEpoch: nowSec,
        });
      }

      // 2. Pump-Inactivity ("Hasn't Run") Watchdog — catches stuck-OFF float switch
      const inactHours = settings.thresholds?.inactivity_alert_hours || 0;
      if (inactHours > 0) {
        const onlineDevs = db
          .select()
          .from(schema.devices)
          .where(eq(schema.devices.onlineStatus, 'ONLINE'))
          .all();

        for (const dev of onlineDevs) {
          const lastSess = db
            .select({ startEpoch: schema.pumpSessions.startEpoch })
            .from(schema.pumpSessions)
            .where(eq(schema.pumpSessions.deviceId, dev.id))
            .orderBy(desc(schema.pumpSessions.startEpoch))
            .limit(1)
            .get();

          if (!lastSess || !lastSess.startEpoch) continue;
          const idleHours = (nowSec - lastSess.startEpoch) / 3600;
          if (idleHours < inactHours) continue;

          // Debounce to at most once every 24h per device
          const recentInact = db
            .select({ id: schema.alerts.id })
            .from(schema.alerts)
            .where(
              and(
                eq(schema.alerts.deviceId, dev.id),
                eq(schema.alerts.type, 'PUMP_INACTIVITY'),
                gte(schema.alerts.tsEpoch, nowSec - 86400)
              )
            )
            .limit(1)
            .get();
          if (recentInact) continue;

          const msg = `Pump inactivity alert on "${dev.name}": 0 pump runs in the last ${idleHours.toFixed(1)} hrs (threshold: ${inactHours} hrs). Check float switch or breaker.`;
          db.insert(schema.alerts)
            .values({
              deviceId: dev.id,
              severity: 'WARNING',
              type: 'PUMP_INACTIVITY',
              message: msg,
              tsEpoch: nowSec,
              acknowledged: 0,
            })
            .run();

          await dispatchAlertNotifications(settings, {
            deviceId: dev.id,
            deviceName: dev.name,
            severity: 'WARNING',
            type: 'PUMP_INACTIVITY',
            message: msg,
            tsEpoch: nowSec,
          });
        }
      }

      // 3. Hourly DB hygiene: prune raw high-frequency telemetry older than 30 days (rollups kept indefinitely) & stale pairing tokens
      if (nowSec - lastPruneSec >= 3600) {
        lastPruneSec = nowSec;
        db.delete(schema.telemetrySamples)
          .where(lt(schema.telemetrySamples.tsEpoch, nowSec - 30 * 86400))
          .run();
        db.delete(schema.pairingTokens)
          .where(lt(schema.pairingTokens.expiresAt, nowSec - 86400))
          .run();
      }
    } catch (err) {
      console.error('[offlineMonitor] error:', err);
    }
  };

  return setInterval(check, 30_000);
}
