import { and, desc, eq, gte, lte } from 'drizzle-orm';
import type { DbContext, GlobalAppSettings } from '../db/index.js';
import * as schema from '../db/schema.js';

export type TouTier = 'off_peak' | 'mid_peak' | 'on_peak';

export interface TouBreakdown {
  enabled: boolean;
  off_peak: { kwh: number; cost: number; rate: number };
  mid_peak: { kwh: number; cost: number; rate: number };
  on_peak: { kwh: number; cost: number; rate: number };
  total_kwh: number;
  total_cost: number;
  effective_rate: number;
}

export interface MaintenanceConfig {
  service_interval_hours: number;
  service_interval_cycles: number;
  last_service_epoch: number;
  last_service_runtime_sec: number;
  last_service_cycles: number;
  service_notes: string;
}

export interface DeviceHealthSummary {
  device_id: string;
  status: 'HEALTHY' | 'WATCH' | 'DEGRADED' | 'INSUFFICIENT_DATA';
  health_score: number;
  findings: string[];
  motor: {
    sample_count: number;
    baseline_watts: number;
    recent_watts: number;
    watts_drift_pct: number;
    baseline_amps: number;
    recent_amps: number;
    amps_drift_pct: number;
    baseline_duration_sec: number;
    recent_duration_sec: number;
    duration_drift_pct: number;
    warn_threshold_pct: number;
  };
  maintenance: {
    total_runtime_hours: number;
    total_cycles: number;
    hours_since_service: number;
    cycles_since_service: number;
    service_interval_hours: number;
    service_interval_cycles: number;
    hours_pct: number;
    cycles_pct: number;
    service_due: boolean;
    last_service_epoch: number;
    service_notes: string;
  };
  inactivity: {
    last_run_epoch: number;
    hours_since_last_run: number | null;
    inactivity_alert_hours: number;
    inactive_warning: boolean;
  };
  trend: Array<{
    ts_epoch: number;
    avg_watts: number;
    peak_amps: number;
    duration_sec: number;
    baseline_watts: number;
  }>;
}

export function getTouTier(
  epochSec: number,
  settings: GlobalAppSettings
): { tier: TouTier; rate: number } {
  const tou = settings.tou_rates;
  if (!tou || !tou.enabled) {
    return { tier: 'mid_peak', rate: settings.electricity_rate_per_kwh || 0.14 };
  }

  let hour = new Date(epochSec * 1000).getUTCHours();
  let isWeekend = false;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.timezone || 'UTC',
      hour: '2-digit',
      weekday: 'short',
      hour12: false,
    }).formatToParts(new Date(epochSec * 1000));
    const h = Number(parts.find((p) => p.type === 'hour')?.value || '0');
    const wd = parts.find((p) => p.type === 'weekday')?.value || '';
    hour = h === 24 ? 0 : h;
    isWeekend = wd === 'Sat' || wd === 'Sun';
  } catch {
    // Fallback to UTC
  }

  if (tou.weekends_off_peak && isWeekend) {
    return { tier: 'off_peak', rate: tou.off_peak_rate };
  }

  const inRange = (hr: number, start: number, end: number) =>
    start < end ? hr >= start && hr < end : hr >= start || hr < end;

  if (inRange(hour, tou.on_peak_start_hour, tou.on_peak_end_hour)) {
    return { tier: 'on_peak', rate: tou.on_peak_rate };
  }
  if (inRange(hour, tou.mid_peak_start_hour, tou.mid_peak_end_hour)) {
    return { tier: 'mid_peak', rate: tou.mid_peak_rate };
  }
  return { tier: 'off_peak', rate: tou.off_peak_rate };
}

export function computeTouBreakdown(
  ctx: DbContext,
  deviceId: string,
  settings: GlobalAppSettings,
  from = 0,
  to = 0
): TouBreakdown {
  const conds = [
    eq(schema.energyRollups.deviceId, deviceId),
    eq(schema.energyRollups.granularity, 'hourly'),
  ];
  if (from > 0) conds.push(gte(schema.energyRollups.bucketEpoch, from));
  if (to > 0) conds.push(lte(schema.energyRollups.bucketEpoch, to));

  const rows = ctx.db
    .select({
      bucketEpoch: schema.energyRollups.bucketEpoch,
      energyWh: schema.energyRollups.energyWh,
    })
    .from(schema.energyRollups)
    .where(and(...conds))
    .all();

  const tou = settings.tou_rates;
  const flatRate = settings.electricity_rate_per_kwh || 0.14;
  const acc = {
    off_peak: { kwh: 0, cost: 0 },
    mid_peak: { kwh: 0, cost: 0 },
    on_peak: { kwh: 0, cost: 0 },
  };

  for (const r of rows) {
    const kwh = (r.energyWh || 0) / 1000;
    const { tier, rate } = getTouTier(r.bucketEpoch, settings);
    acc[tier].kwh += kwh;
    acc[tier].cost += kwh * rate;
  }

  const totalKwh = acc.off_peak.kwh + acc.mid_peak.kwh + acc.on_peak.kwh;
  const totalCost = acc.off_peak.cost + acc.mid_peak.cost + acc.on_peak.cost;

  return {
    enabled: Boolean(tou?.enabled),
    off_peak: {
      kwh: Number(acc.off_peak.kwh.toFixed(4)),
      cost: Number(acc.off_peak.cost.toFixed(2)),
      rate: tou?.enabled ? tou.off_peak_rate : flatRate,
    },
    mid_peak: {
      kwh: Number(acc.mid_peak.kwh.toFixed(4)),
      cost: Number(acc.mid_peak.cost.toFixed(2)),
      rate: tou?.enabled ? tou.mid_peak_rate : flatRate,
    },
    on_peak: {
      kwh: Number(acc.on_peak.kwh.toFixed(4)),
      cost: Number(acc.on_peak.cost.toFixed(2)),
      rate: tou?.enabled ? tou.on_peak_rate : flatRate,
    },
    total_kwh: Number(totalKwh.toFixed(4)),
    total_cost: Number(totalCost.toFixed(2)),
    effective_rate: totalKwh > 0.0001 ? Number((totalCost / totalKwh).toFixed(4)) : flatRate,
  };
}

export function extractMaintenanceConfig(
  configJson: string,
  settings: GlobalAppSettings
): MaintenanceConfig {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(configJson || '{}') as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  const m = (parsed.maintenance as Partial<MaintenanceConfig> | undefined) || {};
  return {
    service_interval_hours:
      typeof m.service_interval_hours === 'number' && m.service_interval_hours >= 0
        ? m.service_interval_hours
        : settings.thresholds.default_service_interval_hours,
    service_interval_cycles:
      typeof m.service_interval_cycles === 'number' && m.service_interval_cycles >= 0
        ? m.service_interval_cycles
        : settings.thresholds.default_service_interval_cycles,
    last_service_epoch: typeof m.last_service_epoch === 'number' ? m.last_service_epoch : 0,
    last_service_runtime_sec:
      typeof m.last_service_runtime_sec === 'number' ? m.last_service_runtime_sec : 0,
    last_service_cycles:
      typeof m.last_service_cycles === 'number' ? m.last_service_cycles : 0,
    service_notes: typeof m.service_notes === 'string' ? m.service_notes : '',
  };
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function computeDeviceHealth(
  ctx: DbContext,
  deviceId: string,
  settings: GlobalAppSettings,
  nowSec = Math.floor(Date.now() / 1000)
): DeviceHealthSummary | null {
  const dev = ctx.db
    .select()
    .from(schema.devices)
    .where(eq(schema.devices.id, deviceId))
    .get();
  if (!dev) return null;

  const totalsRow = ctx.sqlite
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS rt, COALESCE(MAX(start_epoch), 0) AS last_ep
       FROM pump_sessions WHERE device_id = ?`
    )
    .get(deviceId) as { cnt: number; rt: number; last_ep: number };

  const normalRuns = ctx.db
    .select()
    .from(schema.pumpSessions)
    .where(
      and(
        eq(schema.pumpSessions.deviceId, deviceId),
        eq(schema.pumpSessions.stopReason, 'NORMAL')
      )
    )
    .orderBy(desc(schema.pumpSessions.startEpoch))
    .limit(120)
    .all()
    .reverse(); // chronological oldest -> newest

  const maint = extractMaintenanceConfig(dev.configJson, settings);
  const totalRuntimeHours = (totalsRow.rt || 0) / 3600;
  const totalCycles = totalsRow.cnt || 0;
  const hoursSinceService = Math.max(0, ((totalsRow.rt || 0) - maint.last_service_runtime_sec) / 3600);
  const cyclesSinceService = Math.max(0, totalCycles - maint.last_service_cycles);
  const hoursPct =
    maint.service_interval_hours > 0
      ? Math.round((hoursSinceService / maint.service_interval_hours) * 100)
      : 0;
  const cyclesPct =
    maint.service_interval_cycles > 0
      ? Math.round((cyclesSinceService / maint.service_interval_cycles) * 100)
      : 0;
  const serviceDue =
    (maint.service_interval_hours > 0 && hoursSinceService >= maint.service_interval_hours) ||
    (maint.service_interval_cycles > 0 && cyclesSinceService >= maint.service_interval_cycles);

  const lastRunEpoch = totalsRow.last_ep || 0;
  const hoursSinceLastRun =
    lastRunEpoch > 0 ? Number(((nowSec - lastRunEpoch) / 3600).toFixed(1)) : null;
  const inactLimit = settings.thresholds.inactivity_alert_hours || 0;
  const inactiveWarning =
    inactLimit > 0 && hoursSinceLastRun != null && hoursSinceLastRun >= inactLimit;

  const warnPct = settings.thresholds.motor_drift_warn_pct || 20;
  let baselineWatts = 0;
  let recentWatts = 0;
  let baselineAmps = 0;
  let recentAmps = 0;
  let baselineDur = 0;
  let recentDur = 0;
  let wattsDrift = 0;
  let ampsDrift = 0;
  let durDrift = 0;

  if (normalRuns.length >= 6) {
    const recentSlice = normalRuns.slice(-Math.min(10, Math.floor(normalRuns.length / 2)));
    const baseSlice = normalRuns.slice(0, normalRuns.length - recentSlice.length);
    baselineWatts = avg(baseSlice.map((r) => r.avgWatts));
    recentWatts = avg(recentSlice.map((r) => r.avgWatts));
    baselineAmps = avg(baseSlice.map((r) => r.peakAmps));
    recentAmps = avg(recentSlice.map((r) => r.peakAmps));
    baselineDur = avg(baseSlice.map((r) => r.durationSec));
    recentDur = avg(recentSlice.map((r) => r.durationSec));

    wattsDrift = baselineWatts > 1 ? ((recentWatts - baselineWatts) / baselineWatts) * 100 : 0;
    ampsDrift = baselineAmps > 0.1 ? ((recentAmps - baselineAmps) / baselineAmps) * 100 : 0;
    durDrift = baselineDur > 1 ? ((recentDur - baselineDur) / baselineDur) * 100 : 0;
  } else if (normalRuns.length > 0) {
    baselineWatts = recentWatts = avg(normalRuns.map((r) => r.avgWatts));
    baselineAmps = recentAmps = avg(normalRuns.map((r) => r.peakAmps));
    baselineDur = recentDur = avg(normalRuns.map((r) => r.durationSec));
  }

  const findings: string[] = [];
  let score = 100;
  if (normalRuns.length < 6) {
    findings.push(`Collecting motor baseline (${normalRuns.length}/6 normal runs recorded).`);
  } else {
    if (wattsDrift >= warnPct) {
      findings.push(
        `Average running power rose +${wattsDrift.toFixed(1)}% vs baseline (${baselineWatts.toFixed(0)} W -> ${recentWatts.toFixed(0)} W) — check bearings, impeller, or discharge line.`
      );
      score -= 30;
    } else if (wattsDrift >= warnPct * 0.6) {
      findings.push(
        `Moderate power increase (+${wattsDrift.toFixed(1)}%) — keep an eye on pump load.`
      );
      score -= 12;
    }
    if (ampsDrift >= warnPct) {
      findings.push(
        `Peak current rose +${ampsDrift.toFixed(1)}% (${baselineAmps.toFixed(2)} A -> ${recentAmps.toFixed(2)} A) — possible start capacitor or mechanical drag.`
      );
      score -= 25;
    }
    if (durDrift >= 35) {
      findings.push(
        `Average cycle duration grew +${durDrift.toFixed(1)}% (${baselineDur.toFixed(0)}s -> ${recentDur.toFixed(0)}s) — check impeller wear or partially blocked pipe.`
      );
      score -= 15;
    }
  }
  if (serviceDue) {
    findings.push('Scheduled pump maintenance interval reached — inspect check valve & float switch.');
    score -= 15;
  }
  if (inactiveWarning) {
    findings.push(
      `No pump cycles recorded in ${hoursSinceLastRun} hrs (threshold: ${inactLimit} hrs) — verify float switch is not stuck OFF.`
    );
    score -= 20;
  }
  score = Math.max(0, Math.min(100, score));

  const status: DeviceHealthSummary['status'] =
    normalRuns.length < 6 && !serviceDue && !inactiveWarning
      ? 'INSUFFICIENT_DATA'
      : score >= 85
        ? 'HEALTHY'
        : score >= 60
          ? 'WATCH'
          : 'DEGRADED';

  if (findings.length === 0) {
    findings.push('Motor power, inrush amps, cycle duration, and service counters are all within healthy baseline.');
  }

  const trend = normalRuns.slice(-40).map((r) => ({
    ts_epoch: r.startEpoch,
    avg_watts: Number(r.avgWatts.toFixed(1)),
    peak_amps: Number(r.peakAmps.toFixed(2)),
    duration_sec: Number(r.durationSec.toFixed(1)),
    baseline_watts: Number(baselineWatts.toFixed(1)),
  }));

  return {
    device_id: deviceId,
    status,
    health_score: score,
    findings,
    motor: {
      sample_count: normalRuns.length,
      baseline_watts: Number(baselineWatts.toFixed(1)),
      recent_watts: Number(recentWatts.toFixed(1)),
      watts_drift_pct: Number(wattsDrift.toFixed(1)),
      baseline_amps: Number(baselineAmps.toFixed(2)),
      recent_amps: Number(recentAmps.toFixed(2)),
      amps_drift_pct: Number(ampsDrift.toFixed(1)),
      baseline_duration_sec: Number(baselineDur.toFixed(1)),
      recent_duration_sec: Number(recentDur.toFixed(1)),
      duration_drift_pct: Number(durDrift.toFixed(1)),
      warn_threshold_pct: warnPct,
    },
    maintenance: {
      total_runtime_hours: Number(totalRuntimeHours.toFixed(2)),
      total_cycles: totalCycles,
      hours_since_service: Number(hoursSinceService.toFixed(2)),
      cycles_since_service: cyclesSinceService,
      service_interval_hours: maint.service_interval_hours,
      service_interval_cycles: maint.service_interval_cycles,
      hours_pct: hoursPct,
      cycles_pct: cyclesPct,
      service_due: serviceDue,
      last_service_epoch: maint.last_service_epoch,
      service_notes: maint.service_notes,
    },
    inactivity: {
      last_run_epoch: lastRunEpoch,
      hours_since_last_run: hoursSinceLastRun,
      inactivity_alert_hours: inactLimit,
      inactive_warning: inactiveWarning,
    },
    trend,
  };
}
