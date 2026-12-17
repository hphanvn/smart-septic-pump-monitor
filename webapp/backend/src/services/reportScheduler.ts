import { and, gte, lt } from 'drizzle-orm';
import {
  type DbContext,
  getGlobalSettings,
  type GlobalAppSettings,
  saveGlobalSettings,
} from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  dispatchReportNotifications,
  formatLocalDateTime,
  type DispatchResult,
} from './notifier.js';
import { computeTouBreakdown } from './pumpHealth.js';

export type ReportPeriod = 'daily' | 'weekly' | 'monthly';

export interface DeviceReportRow {
  device_id: string;
  device_name: string;
  online_status: string;
  rssi_dbm: number | null;
  energy_kwh: number;
  prev_energy_kwh: number;
  delta_pct: number | null;
  cost: number;
  runtime_min: number;
  cycles: number;
  peak_watts: number;
  alerts_count: number;
}

export interface GeneratedReport {
  period: ReportPeriod;
  title: string;
  window_label: string;
  generated_at_local: string;
  timezone: string;
  currency: string;
  rate_per_kwh: number;
  totals: {
    energy_kwh: number;
    prev_energy_kwh: number;
    delta_pct: number | null;
    cost: number;
    runtime_min: number;
    cycles: number;
    alerts_count: number;
  };
  devices: DeviceReportRow[];
  text_body: string;
  html_body: string;
}

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  weekday: number; // 0=Sun..6=Sat
}

function getLocalParts(date: Date, timezone: string): LocalDateParts {
  const tz = timezone || 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(date);

  const get = (t: string) => parts.find((p) => p.type === t)?.value || '0';
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const hr = Number(get('hour'));
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: hr === 24 ? 0 : hr,
    weekday: wdMap[get('weekday')] ?? 0,
  };
}

function fmtDelta(pct: number | null): string {
  if (pct == null) return 'n/a';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPeriodicReport(
  ctx: DbContext,
  period: ReportPeriod,
  settings: GlobalAppSettings,
  nowSec = Math.floor(Date.now() / 1000)
): GeneratedReport {
  const spanSec =
    period === 'daily' ? 86400 : period === 'weekly' ? 7 * 86400 : 30 * 86400;
  const fromSec = nowSec - spanSec;
  const prevFromSec = fromSec - spanSec;
  const rate = settings.electricity_rate_per_kwh || 0.14;
  const tz = settings.timezone || 'UTC';

  const allDevices = ctx.db.select().from(schema.devices).orderBy(schema.devices.name).all();

  const curSessions = ctx.db
    .select()
    .from(schema.pumpSessions)
    .where(and(gte(schema.pumpSessions.startEpoch, fromSec), lt(schema.pumpSessions.startEpoch, nowSec)))
    .all();

  const prevSessions = ctx.db
    .select()
    .from(schema.pumpSessions)
    .where(and(gte(schema.pumpSessions.startEpoch, prevFromSec), lt(schema.pumpSessions.startEpoch, fromSec)))
    .all();

  const curAlerts = ctx.db
    .select()
    .from(schema.alerts)
    .where(and(gte(schema.alerts.tsEpoch, fromSec), lt(schema.alerts.tsEpoch, nowSec)))
    .all();

  const curRollups = ctx.sqlite
    .prepare(
      `SELECT device_id, SUM(energy_wh) AS wh, SUM(runtime_sec) AS rt, SUM(cycle_count) AS cyc, MAX(peak_watts) AS pk
       FROM energy_rollups WHERE granularity = 'hourly' AND bucket_epoch >= ? AND bucket_epoch < ? GROUP BY device_id`
    )
    .all(fromSec, nowSec) as Array<{
    device_id: string;
    wh: number;
    rt: number;
    cyc: number;
    pk: number;
  }>;

  const prevRollups = ctx.sqlite
    .prepare(
      `SELECT device_id, SUM(energy_wh) AS wh FROM energy_rollups
       WHERE granularity = 'hourly' AND bucket_epoch >= ? AND bucket_epoch < ? GROUP BY device_id`
    )
    .all(prevFromSec, fromSec) as Array<{ device_id: string; wh: number }>;

  const curRMap = new Map(curRollups.map((r) => [r.device_id, r]));
  const prevRMap = new Map(prevRollups.map((r) => [r.device_id, r]));

  const rows: DeviceReportRow[] = allDevices.map((dev) => {
    const ds = curSessions.filter((s) => s.deviceId === dev.id);
    const pds = prevSessions.filter((s) => s.deviceId === dev.id);
    const da = curAlerts.filter((a) => a.deviceId === dev.id);
    const cr = curRMap.get(dev.id);
    const pr = prevRMap.get(dev.id);

    const wh = Math.max(
      cr?.wh || 0,
      ds.reduce((acc, s) => acc + s.energyWh, 0)
    );
    const prevWh = Math.max(
      pr?.wh || 0,
      pds.reduce((acc, s) => acc + s.energyWh, 0)
    );
    const kwh = wh / 1000;
    const prevKwh = prevWh / 1000;
    const deltaPct = prevKwh > 0.0001 ? ((kwh - prevKwh) / prevKwh) * 100 : null;
    const rtSec = Math.max(
      cr?.rt || 0,
      ds.reduce((acc, s) => acc + s.durationSec, 0)
    );
    const cycles = Math.max(cr?.cyc || 0, ds.length);
    const peakW = Math.max(cr?.pk || 0, ...ds.map((s) => s.peakWatts), 0);

    const tou = settings.tou_rates?.enabled
      ? computeTouBreakdown(ctx, dev.id, settings, fromSec, nowSec)
      : null;
    const cost =
      tou && tou.total_kwh > 0.0001
        ? tou.total_cost
        : Number((kwh * rate).toFixed(2));

    return {
      device_id: dev.id,
      device_name: dev.name,
      online_status: dev.onlineStatus,
      rssi_dbm: dev.lastRssiDbm,
      energy_kwh: Number(kwh.toFixed(4)),
      prev_energy_kwh: Number(prevKwh.toFixed(4)),
      delta_pct: deltaPct != null ? Number(deltaPct.toFixed(1)) : null,
      cost,
      runtime_min: Number((rtSec / 60).toFixed(1)),
      cycles,
      peak_watts: Number(peakW.toFixed(1)),
      alerts_count: da.length,
    };
  });

  const totalKwh = rows.reduce((a, r) => a + r.energy_kwh, 0);
  const prevTotalKwh = rows.reduce((a, r) => a + r.prev_energy_kwh, 0);
  const totalDelta =
    prevTotalKwh > 0.0001 ? Number((((totalKwh - prevTotalKwh) / prevTotalKwh) * 100).toFixed(1)) : null;
  const totalCost = Number(rows.reduce((a, r) => a + r.cost, 0).toFixed(2));
  const totalRuntimeMin = Number(rows.reduce((a, r) => a + r.runtime_min, 0).toFixed(1));
  const totalCycles = rows.reduce((a, r) => a + r.cycles, 0);
  const totalAlerts = rows.reduce((a, r) => a + r.alerts_count, 0);

  const periodCap = period[0].toUpperCase() + period.slice(1);
  const windowLabel = `${formatLocalDateTime(fromSec, tz).slice(0, 16)} -> ${formatLocalDateTime(nowSec, tz).slice(0, 16)} (${tz})`;
  const title = `Smart Pump ${periodCap} Energy & Health Report`;

  const lines = [
    `Window: ${windowLabel}`,
    `Total Energy: ${totalKwh.toFixed(3)} kWh (${settings.currency} ${totalCost.toFixed(2)}) | vs prev: ${fmtDelta(totalDelta)}`,
    `Total Runtime: ${(totalRuntimeMin / 60).toFixed(2)} hrs | Cycles: ${totalCycles} | Alerts: ${totalAlerts}`,
    '',
    ...rows.map(
      (r) =>
        `• ${r.device_name} [${r.online_status}${r.rssi_dbm != null ? ` ${r.rssi_dbm}dBm` : ''}]: ${r.energy_kwh.toFixed(3)} kWh (${settings.currency} ${r.cost.toFixed(2)}, ${fmtDelta(r.delta_pct)}), ${r.cycles} runs, ${r.runtime_min.toFixed(1)} min, peak ${r.peak_watts} W, alerts ${r.alerts_count}`
    ),
  ];

  const htmlRows = rows
    .map(
      (r) =>
        `<tr><td style="padding:6px;border-bottom:1px solid #334155"><b>${escapeHtml(r.device_name)}</b><br><small>${escapeHtml(r.online_status)}${r.rssi_dbm != null ? ` (${r.rssi_dbm} dBm)` : ''}</small></td>` +
        `<td style="padding:6px;border-bottom:1px solid #334155">${r.energy_kwh.toFixed(3)} kWh (${escapeHtml(fmtDelta(r.delta_pct))})</td>` +
        `<td style="padding:6px;border-bottom:1px solid #334155">${escapeHtml(settings.currency)} ${r.cost.toFixed(2)}</td>` +
        `<td style="padding:6px;border-bottom:1px solid #334155">${r.cycles} / ${r.runtime_min.toFixed(1)}m</td>` +
        `<td style="padding:6px;border-bottom:1px solid #334155">${r.alerts_count}</td></tr>`
    )
    .join('');

  const htmlBody = `
  <div style="font-family:system-ui,sans-serif;background:#0f172a;color:#f1f5f9;padding:20px;border-radius:10px">
    <h2 style="margin:0 0 6px;color:#38bdf8">${escapeHtml(title)}</h2>
    <p style="margin:0 0 14px;color:#94a3b8;font-size:13px">${escapeHtml(windowLabel)}</p>
    <p style="font-size:14px"><b>Total:</b> ${totalKwh.toFixed(3)} kWh (${escapeHtml(settings.currency)} ${totalCost.toFixed(2)}, ${escapeHtml(fmtDelta(totalDelta))} vs prior) &bull; <b>Cycles:</b> ${totalCycles} &bull; <b>Runtime:</b> ${(totalRuntimeMin / 60).toFixed(2)} hrs &bull; <b>Alerts:</b> ${totalAlerts}</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:12px">
      <thead><tr style="color:#94a3b8;text-align:left"><th style="padding:6px">Device</th><th style="padding:6px">Energy</th><th style="padding:6px">Est. Cost</th><th style="padding:6px">Cycles / Min</th><th style="padding:6px">Alerts</th></tr></thead>
      <tbody>${htmlRows || '<tr><td colspan="5" style="padding:8px">No devices configured.</td></tr>'}</tbody>
    </table>
  </div>`;

  return {
    period,
    title,
    window_label: windowLabel,
    generated_at_local: formatLocalDateTime(nowSec, tz),
    timezone: tz,
    currency: settings.currency,
    rate_per_kwh: rate,
    totals: {
      energy_kwh: Number(totalKwh.toFixed(4)),
      prev_energy_kwh: Number(prevTotalKwh.toFixed(4)),
      delta_pct: totalDelta,
      cost: totalCost,
      runtime_min: totalRuntimeMin,
      cycles: totalCycles,
      alerts_count: totalAlerts,
    },
    devices: rows,
    text_body: lines.join('\n'),
    html_body: htmlBody,
  };
}

export async function sendPeriodicReportNow(
  ctx: DbContext,
  period: ReportPeriod
): Promise<{ report: GeneratedReport; results: DispatchResult[] }> {
  const settings = getGlobalSettings(ctx.db);
  const nowSec = Math.floor(Date.now() / 1000);
  const report = buildPeriodicReport(ctx, period, settings, nowSec);
  const results = await dispatchReportNotifications(settings, {
    title: report.title,
    period,
    textBody: report.text_body,
    htmlBody: report.html_body,
    tsEpoch: nowSec,
  });
  return { report, results };
}

export function startReportScheduler(ctx: DbContext): NodeJS.Timeout {
  const check = async () => {
    try {
      const settings = getGlobalSettings(ctx.db);
      const now = new Date();
      const nowSec = Math.floor(now.getTime() / 1000);
      const local = getLocalParts(now, settings.timezone);
      const dayKey = `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`;
      const monthKey = `${local.year}-${String(local.month).padStart(2, '0')}`;

      const due: Array<{ period: ReportPeriod; key: string }> = [];

      if (
        settings.reports.daily.enabled &&
        local.hour >= settings.reports.daily.hour_local &&
        settings.reports.daily.last_sent_key !== dayKey
      ) {
        due.push({ period: 'daily', key: dayKey });
      }

      if (
        settings.reports.weekly.enabled &&
        local.weekday === settings.reports.weekly.day_of_week &&
        local.hour >= settings.reports.weekly.hour_local &&
        settings.reports.weekly.last_sent_key !== dayKey
      ) {
        due.push({ period: 'weekly', key: dayKey });
      }

      if (
        settings.reports.monthly.enabled &&
        local.day === settings.reports.monthly.day_of_month &&
        local.hour >= settings.reports.monthly.hour_local &&
        settings.reports.monthly.last_sent_key !== monthKey
      ) {
        due.push({ period: 'monthly', key: monthKey });
      }

      let changed = false;
      for (const item of due) {
        const report = buildPeriodicReport(ctx, item.period, settings, nowSec);
        const results = await dispatchReportNotifications(settings, {
          title: report.title,
          period: item.period,
          textBody: report.text_body,
          htmlBody: report.html_body,
          tsEpoch: nowSec,
        });
        if (results.length === 0 || results.some((r) => r.ok)) {
          settings.reports[item.period].last_sent_key = item.key;
          changed = true;
        }
      }

      if (changed) {
        saveGlobalSettings(ctx.db, settings);
      }
    } catch (err) {
      console.error('[reportScheduler] error:', err);
    }
  };

  return setInterval(check, 60_000);
}
