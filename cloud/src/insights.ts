import {
  resolveDeviceProfile,
  type ApplianceType,
  type DeviceProfile,
  type DeviceRow,
} from './types.js';

export interface InsightSessionRow {
  device_id: string;
  start_epoch: number;
  end_epoch: number;
  duration_sec: number;
  avg_watts: number;
  peak_watts: number;
  stop_reason: string;
}

export interface WatchdogWarning {
  code:
    | 'OFFLINE'
    | 'LOCKOUT'
    | 'POWER_OFF'
    | 'SHORT_CYCLING'
    | 'INACTIVITY'
    | 'STORM_SURGE'
    | 'MOTOR_DRIFT';
  severity: 'WARNING' | 'CRITICAL';
  title: string;
  detail: string;
}

export type HealthStatus = 'PROTECTED' | 'WATCH' | 'ACTION_REQUIRED';

export interface DeviceInsight {
  health_status: HealthStatus;
  headline: string;
  runs_today: number;
  runs_last_hour: number;
  last_run_epoch: number;
  last_run_duration_sec: number;
  motor_drift_pct: number;
  warnings: WatchdogWarning[];
}

export interface FleetHealthSummary {
  status: HealthStatus;
  headline: string;
  protected_count: number;
  watch_count: number;
  critical_count: number;
  total_count: number;
  total_runs_today: number;
  locations: string[];
}

function toLocalDateKey(epochSec: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'America/Edmonton',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(epochSec * 1000));
  } catch {
    return new Date(epochSec * 1000).toISOString().slice(0, 10);
  }
}

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = vals.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function applianceNoun(t: ApplianceType): string {
  switch (t) {
    case 'sump_pump':
      return 'Sump pump';
    case 'freezer':
      return 'Freezer';
    case 'well_pump':
      return 'Well pump';
    case 'heat_tape':
      return 'Heat tape';
    default:
      return 'Appliance';
  }
}

function shortCycleGuidance(t: ApplianceType): string {
  switch (t) {
    case 'sump_pump':
      return 'Possible leaking check valve or stuck float switch.';
    case 'freezer':
      return 'Door seal may be open or condenser coils obstructed.';
    case 'well_pump':
      return 'Pressure tank may be waterlogged or losing prime.';
    default:
      return 'Frequent start/stop cycles detected.';
  }
}

function inactivityGuidance(t: ApplianceType): string {
  switch (t) {
    case 'freezer':
      return 'No compressor cooling run detected — check thermostat or compressor.';
    case 'well_pump':
      return 'No well pump cycle recorded within expected window.';
    case 'sump_pump':
      return 'No pump cycle recently — verify float switch moves freely during wet weather.';
    default:
      return 'No activity recorded within your watchdog threshold.';
  }
}

export function computeFleetInsights(
  devices: Array<
    Pick<
      DeviceRow,
      | 'id'
      | 'name'
      | 'online_status'
      | 'last_seen'
      | 'last_pump_state'
      | 'last_relay_on'
      | 'created_at'
    > & { updated_at?: number; last_daily_cycles?: number }
  >,
  sessions: InsightSessionRow[],
  profiles: Record<string, DeviceProfile>,
  timezone: string,
  nowSec = Math.floor(Date.now() / 1000)
): {
  fleet_health: FleetHealthSummary;
  device_insights: Record<string, { profile: DeviceProfile; insight: DeviceInsight }>;
} {
  const byDev = new Map<string, InsightSessionRow[]>();
  for (const s of sessions) {
    const arr = byDev.get(s.device_id);
    if (arr) arr.push(s);
    else byDev.set(s.device_id, [s]);
  }

  const todayKey = toLocalDateKey(nowSec, timezone);
  const hourAgo = nowSec - 3600;
  const insightWindowCutoff = nowSec - 14 * 86400;
  const deviceInsights: Record<string, { profile: DeviceProfile; insight: DeviceInsight }> = {};
  const locSet = new Set<string>();

  let protectedCount = 0;
  let watchCount = 0;
  let criticalCount = 0;
  let totalRunsToday = 0;

  for (const dev of devices) {
    const profile = resolveDeviceProfile(profiles, dev.id);
    if (profile.location) locSet.add(profile.location);

    const devSessions = (byDev.get(dev.id) || []).slice().sort((a, b) => b.start_epoch - a.start_epoch);
    let sessionRunsToday = 0;
    let runsLastHour = 0;
    let priorTotalRuns = 0;

    for (const s of devSessions) {
      const dk = toLocalDateKey(s.start_epoch, timezone);
      if (dk === todayKey) {
        sessionRunsToday++;
      } else {
        priorTotalRuns++;
      }
      if (s.start_epoch >= hourAgo) {
        runsLastHour++;
      }
    }

    const lastSeenToday = dev.last_seen != null && toLocalDateKey(dev.last_seen, timezone) === todayKey;
    const meterCyclesToday = lastSeenToday ? Number(dev.last_daily_cycles || 0) : 0;
    const runsToday = Math.max(sessionRunsToday, meterCyclesToday);
    totalRunsToday += runsToday;

    const latest = devSessions[0];
    const lastRunEpoch = latest ? (latest.end_epoch || latest.start_epoch) : 0;
    const lastRunDur = latest ? Math.round(latest.duration_sec || 0) : 0;

    // Motor drift compares medians of >=10s non-manual runs (catches both overload & dry/sheared impeller)
    const steadySessions = devSessions.filter(
      (s) => s.duration_sec >= 10 && s.stop_reason !== 'MANUAL_OFF' && s.avg_watts > 0
    );
    let motorDriftPct = 0;
    if (steadySessions.length >= 6) {
      const recentMed = median(steadySessions.slice(0, 3).map((s) => Number(s.avg_watts || 0)));
      const baseMed = median(steadySessions.slice(3).map((s) => Number(s.avg_watts || 0)));
      if (baseMed > 20) {
        motorDriftPct = Math.round(((recentMed - baseMed) / baseMed) * 100);
      }
    }

    const warnings: WatchdogWarning[] = [];
    const noun = applianceNoun(profile.appliance_type);
    const isLockedOut = String(dev.last_pump_state || '').startsWith('LOCKOUT');
    const awaitingFirstTelemetry =
      dev.created_at > 0 &&
      dev.last_seen === dev.created_at &&
      (dev.updated_at === undefined || dev.updated_at === dev.created_at) &&
      dev.last_pump_state === 'IDLE';

    if (dev.online_status === 'OFFLINE') {
      warnings.push({
        code: 'OFFLINE',
        severity: 'CRITICAL',
        title: 'Plug Offline',
        detail: `${noun} stopped checking in — check tripped GFCI breaker, Wi-Fi, or home power.`,
      });
    } else if (dev.online_status === 'SAFE_MODE') {
      warnings.push({
        code: 'OFFLINE',
        severity: 'CRITICAL',
        title: 'Safe Recovery Mode',
        detail: `${noun} plug entered safe recovery after repeated unexpected power flickers.`,
      });
    }

    if (isLockedOut) {
      warnings.push({
        code: 'LOCKOUT',
        severity: 'CRITICAL',
        title: 'Safety Shutoff Active',
        detail: `${noun} outlet cut power automatically to protect the motor. Inspect before resetting.`,
      });
    } else if (!dev.last_relay_on && !awaitingFirstTelemetry) {
      warnings.push({
        code: 'POWER_OFF',
        severity: 'WARNING',
        title: 'Outlet Switched Off',
        detail: `${noun} power is currently turned off remotely or manually.`,
      });
    }

    if (profile.short_cycle_limit_hr > 0 && runsLastHour >= profile.short_cycle_limit_hr) {
      warnings.push({
        code: 'SHORT_CYCLING',
        severity: 'WARNING',
        title: `Short-Cycling (${runsLastHour}x/hr)`,
        detail: shortCycleGuidance(profile.appliance_type),
      });
    }

    // Inactivity only triggers when plug is ONLINE, powered ON, and not actively RUNNING
    if (
      profile.inactivity_warn_hours > 0 &&
      dev.online_status === 'ONLINE' &&
      !isLockedOut &&
      Boolean(dev.last_relay_on) &&
      dev.last_pump_state !== 'RUNNING'
    ) {
      if (lastRunEpoch > 0) {
        const silentHrs = (nowSec - lastRunEpoch) / 3600;
        if (silentHrs >= profile.inactivity_warn_hours) {
          warnings.push({
            code: 'INACTIVITY',
            severity: 'WARNING',
            title: `Silent for ${Math.floor(silentHrs)}h`,
            detail: inactivityGuidance(profile.appliance_type),
          });
        }
      } else if (dev.created_at > 0 && dev.created_at < insightWindowCutoff) {
        warnings.push({
          code: 'INACTIVITY',
          severity: 'WARNING',
          title: 'No run in 14+ days',
          detail: inactivityGuidance(profile.appliance_type),
        });
      } else if (dev.created_at > 0) {
        const silentHrs = (nowSec - dev.created_at) / 3600;
        if (silentHrs >= profile.inactivity_warn_hours) {
          warnings.push({
            code: 'INACTIVITY',
            severity: 'WARNING',
            title: `Silent for ${Math.floor(silentHrs)}h`,
            detail: inactivityGuidance(profile.appliance_type),
          });
        }
      }
    }

    // Storm surge compares today's cycles against the true calendar denominator (up to 13 prior days)
    const deviceAgeDays = dev.created_at > 0 ? Math.floor((nowSec - dev.created_at) / 86400) : 13;
    const priorCalendarDays = Math.min(13, Math.max(0, deviceAgeDays));
    if (priorCalendarDays >= 2 && runsToday >= 15) {
      const avgPrior = priorTotalRuns / priorCalendarDays;
      if (avgPrior >= 1 && runsToday >= avgPrior * 2.5) {
        warnings.push({
          code: 'STORM_SURGE',
          severity: 'WARNING',
          title: `High Activity (${runsToday} runs today)`,
          detail: 'Running significantly more often than recent daily average.',
        });
      }
    }

    if (motorDriftPct >= 20) {
      warnings.push({
        code: 'MOTOR_DRIFT',
        severity: 'WARNING',
        title: `Power Draw +${motorDriftPct}%`,
        detail: `${noun} is drawing more watts than baseline — check impeller or compressor load.`,
      });
    } else if (motorDriftPct <= -25) {
      warnings.push({
        code: 'MOTOR_DRIFT',
        severity: 'WARNING',
        title: `Power Draw ${motorDriftPct}%`,
        detail: `${noun} wattage dropped sharply vs baseline — check for dry-run, air-lock, or worn impeller.`,
      });
    }

    let healthStatus: HealthStatus = 'PROTECTED';
    if (warnings.some((w) => w.severity === 'CRITICAL')) {
      healthStatus = 'ACTION_REQUIRED';
      criticalCount++;
    } else if (warnings.length > 0) {
      healthStatus = 'WATCH';
      watchCount++;
    } else {
      protectedCount++;
    }

    let headline = `Protected · Normal activity`;
    if (warnings.length > 0) {
      headline = warnings[0].title;
    } else if (dev.last_pump_state === 'RUNNING') {
      headline = `${noun} running cleanly`;
    } else if (runsToday > 0) {
      headline = `Protected · ${runsToday} ${runsToday === 1 ? 'run' : 'runs'} today`;
    }

    deviceInsights[dev.id] = {
      profile,
      insight: {
        health_status: healthStatus,
        headline,
        runs_today: runsToday,
        runs_last_hour: runsLastHour,
        last_run_epoch: lastRunEpoch,
        last_run_duration_sec: lastRunDur,
        motor_drift_pct: motorDriftPct,
        warnings,
      },
    };
  }

  let fleetStatus: HealthStatus = 'PROTECTED';
  let fleetHeadline = 'All Systems Protected';
  if (devices.length === 0) {
    fleetHeadline = 'Ready to Protect Your First Plug';
  } else if (criticalCount > 0) {
    fleetStatus = 'ACTION_REQUIRED';
    fleetHeadline = `${criticalCount} ${criticalCount === 1 ? 'Appliance Needs' : 'Appliances Need'} Attention`;
  } else if (watchCount > 0) {
    fleetStatus = 'WATCH';
    fleetHeadline = `${watchCount} Early-Warning ${watchCount === 1 ? 'Insight' : 'Insights'}`;
  }

  return {
    fleet_health: {
      status: fleetStatus,
      headline: fleetHeadline,
      protected_count: protectedCount,
      watch_count: watchCount,
      critical_count: criticalCount,
      total_count: devices.length,
      total_runs_today: totalRunsToday,
      locations: Array.from(locSet).sort((a, b) => a.localeCompare(b)),
    },
    device_insights: deviceInsights,
  };
}
