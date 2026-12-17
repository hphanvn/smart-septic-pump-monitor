import type Database from 'better-sqlite3';

export function floorToHour(epochSec: number): number {
  return Math.floor(epochSec / 3600) * 3600;
}

function getTzDateParts(
  epochSec: number,
  timezone = 'UTC'
): { year: number; month: number; day: number } {
  try {
    const s = new Date(epochSec * 1000).toLocaleDateString('en-CA', {
      timeZone: timezone || 'UTC',
    });
    const [y, m, d] = s.split('-').map(Number);
    if (y > 2000 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return { year: y, month: m, day: d };
    }
  } catch {
    // Fallback to UTC
  }
  const dt = new Date(epochSec * 1000);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

export function floorToDay(epochSec: number, timezone = 'UTC'): number {
  const { year, month, day } = getTzDateParts(epochSec, timezone);
  return Math.floor(Date.UTC(year, month - 1, day) / 1000);
}

export function floorToMonth(epochSec: number, timezone = 'UTC'): number {
  const { year, month } = getTzDateParts(epochSec, timezone);
  return Math.floor(Date.UTC(year, month - 1, 1) / 1000);
}

/**
 * Atomically folds a telemetry sample into hourly, daily, and monthly rollup tables
 * so multi-year dashboard queries stay O(buckets) and never scan millions of raw rows.
 */
export function recordTelemetryRollup(
  sqlite: Database.Database,
  deviceId: string,
  tsEpoch: number,
  voltageV: number,
  powerW: number,
  lifetimeKwh: number,
  timezone = 'UTC'
): void {
  const buckets: Array<['hourly' | 'daily' | 'monthly', number]> = [
    ['hourly', floorToHour(tsEpoch)],
    ['daily', floorToDay(tsEpoch, timezone)],
    ['monthly', floorToMonth(tsEpoch, timezone)],
  ];

  const stmt = sqlite.prepare(`
    INSERT INTO energy_rollups (
      device_id, granularity, bucket_epoch,
      avg_watts, peak_watts, avg_voltage, sample_count,
      min_lifetime_kwh, max_lifetime_kwh
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(device_id, granularity, bucket_epoch) DO UPDATE SET
      avg_watts = ((avg_watts * sample_count) + excluded.avg_watts) / (sample_count + 1),
      peak_watts = MAX(peak_watts, excluded.peak_watts),
      avg_voltage = ((avg_voltage * sample_count) + excluded.avg_voltage) / (sample_count + 1),
      sample_count = sample_count + 1,
      min_lifetime_kwh = CASE
        WHEN min_lifetime_kwh = 0 THEN excluded.min_lifetime_kwh
        ELSE MIN(min_lifetime_kwh, excluded.min_lifetime_kwh)
      END,
      max_lifetime_kwh = MAX(max_lifetime_kwh, excluded.max_lifetime_kwh)
  `);

  for (const [granularity, bucket] of buckets) {
    stmt.run(deviceId, granularity, bucket, powerW, powerW, voltageV, lifetimeKwh, lifetimeKwh);
  }
}

/**
 * Atomically folds a newly completed pump session into hourly, daily, and monthly rollups.
 */
export function recordSessionRollup(
  sqlite: Database.Database,
  deviceId: string,
  anchorEpoch: number,
  energyWh: number,
  durationSec: number,
  peakWatts: number,
  timezone = 'UTC'
): void {
  const buckets: Array<['hourly' | 'daily' | 'monthly', number]> = [
    ['hourly', floorToHour(anchorEpoch)],
    ['daily', floorToDay(anchorEpoch, timezone)],
    ['monthly', floorToMonth(anchorEpoch, timezone)],
  ];

  const stmt = sqlite.prepare(`
    INSERT INTO energy_rollups (
      device_id, granularity, bucket_epoch,
      energy_wh, runtime_sec, cycle_count, peak_watts
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(device_id, granularity, bucket_epoch) DO UPDATE SET
      energy_wh = energy_wh + excluded.energy_wh,
      runtime_sec = runtime_sec + excluded.runtime_sec,
      cycle_count = cycle_count + 1,
      peak_watts = MAX(peak_watts, excluded.peak_watts)
  `);

  for (const [granularity, bucket] of buckets) {
    stmt.run(deviceId, granularity, bucket, energyWh, durationSec, peakWatts);
  }
}
