import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  api,
  formatDuration,
  formatLocalTime,
  type DeviceInfo,
  type GlobalSettings,
  type PumpSession,
} from '../api';
import { InfoTooltip } from './InfoTooltip';
import { CHART_TOOLTIP_STYLE, friendlyStopReason } from '../uiHelpers';

interface Props {
  device: DeviceInfo;
  settings: GlobalSettings;
}

const STOP_REASONS = [
  'ALL',
  'NORMAL',
  'AUTO_SHUTOFF_MAX_TIME',
  'MANUAL_OFF',
  'OVERCURRENT',
  'POWER_LOSS',
];

function dateInputToEpoch(dateStr: string, endOfDay = false): number | undefined {
  if (!dateStr) return undefined;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  return Math.floor(
    (endOfDay ? new Date(y, m - 1, d, 23, 59, 59) : new Date(y, m - 1, d, 0, 0, 0)).getTime() /
      1000
  );
}

export function SessionsTab({ device, settings }: Props) {
  const [sessions, setSessions] = useState<PumpSession[]>([]);
  const [reason, setReason] = useState('ALL');
  const [days, setDays] = useState(30);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const from = fromDate
        ? dateInputToEpoch(fromDate, false)
        : days > 0
          ? Math.floor(Date.now() / 1000) - days * 86400
          : undefined;
      const to = toDate ? dateInputToEpoch(toDate, true) : undefined;
      const res = await api.listSessions(device.id, {
        from,
        to,
        stop_reason: reason,
        limit: 200,
      });
      setSessions(res.sessions);
    } catch {
      setSessions([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [device.id, reason, days, fromDate, toDate]);

  const exportUrl = () => {
    const q = new URLSearchParams();
    const from = fromDate
      ? dateInputToEpoch(fromDate, false)
      : days > 0
        ? Math.floor(Date.now() / 1000) - days * 86400
        : undefined;
    const to = toDate ? dateInputToEpoch(toDate, true) : undefined;
    if (from) q.set('from', String(from));
    if (to) q.set('to', String(to));
    if (reason !== 'ALL') q.set('stop_reason', reason);
    return `/api/v1/devices/${encodeURIComponent(device.id)}/sessions/export.csv?${q.toString()}`;
  };

  const maxDur = Math.max(1, ...sessions.map((s) => s.durationSec));
  const chartRuns = sessions
    .slice(0, 30)
    .reverse()
    .map((s) => ({
      label: formatLocalTime(s.startEpoch, settings.timezone).slice(5, 16),
      wh: Number(s.energyWh.toFixed(2)),
      dur: Number(s.durationSec.toFixed(0)),
      reason: s.stopReason,
    }));

  const reasonCounts = Object.entries(
    sessions.reduce<Record<string, number>>((acc, s) => {
      acc[s.stopReason] = (acc[s.stopReason] || 0) + 1;
      return acc;
    }, {})
  ).map(([code, value]) => ({
    code,
    name: friendlyStopReason(code).label,
    value,
    color: friendlyStopReason(code).color,
  }));

  const showPie = reasonCounts.length > 1;

  return (
    <div className="space-y-5">
      {/* Unified Filter Bar */}
      <div className="ui-card p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 bg-zinc-100 dark:bg-white/[0.05] p-1 rounded-xl border border-zinc-200 dark:border-white/[0.07]">
            {(
              [
                [1, '24h'],
                [7, '7d'],
                [30, '30d'],
                [365, '1y'],
                [0, 'All'],
              ] as const
            ).map(([d, lbl]) => (
              <button
                key={d}
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                  setDays(d);
                }}
                className={`px-2.5 py-1 rounded-lg font-semibold transition ${
                  !fromDate && days === d
                    ? 'bg-sky-500 text-white shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            title="Start date"
            className="ui-input !w-auto !py-1.5"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            title="End date"
            className="ui-input !w-auto !py-1.5"
          />
          <select
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="ui-input !w-auto !py-1.5"
          >
            {STOP_REASONS.map((r) => (
              <option key={r} value={r}>
                {r === 'ALL' ? 'All Stop Reasons' : friendlyStopReason(r).label}
              </option>
            ))}
          </select>
          <InfoTooltip
            title="Filter Run Log"
            text="Newest pump cycles appear first. Narrow down by date window or filter to see only safety cutoffs."
          />
        </div>

        <a
          href={exportUrl()}
          className="ui-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
        >
          <Download className="w-3.5 h-3.5" /> Export CSV
        </a>
      </div>

      {/* Visual Charts (Pie only shown when >1 stop reason exists) */}
      {sessions.length > 0 && (
        <div className={`grid grid-cols-1 ${showPie ? 'lg:grid-cols-3' : ''} gap-4`}>
          <div className={`${showPie ? 'lg:col-span-2' : ''} ui-card p-5`}>
            <div className="flex items-center gap-1.5 mb-3">
              <h3 className="text-sm font-bold">Energy Used per Run (Wh)</h3>
              <InfoTooltip
                title="Energy per Cycle"
                text="Each bar is one completed pump run. Green = normal cycle; red/orange = safety shutoff."
              />
            </div>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartRuns}>
                  <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                  <XAxis dataKey="label" stroke="#71717a" fontSize={10} />
                  <YAxis stroke="#71717a" fontSize={10} unit="Wh" />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Bar dataKey="wh" name="Energy (Wh)" radius={[4, 4, 0, 0]}>
                    {chartRuns.map((r, i) => (
                      <Cell key={i} fill={friendlyStopReason(r.reason).color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {showPie && (
            <div className="ui-card p-5">
              <div className="flex items-center gap-1.5 mb-3">
                <h3 className="text-sm font-bold">How Runs Ended</h3>
                <InfoTooltip
                  title="Stop Reason Breakdown"
                  text="Share of normal cycles vs manual shutoffs or safety cutoffs."
                />
              </div>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={reasonCounts}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={38}
                      outerRadius={66}
                      paddingAngle={2}
                    >
                      {reasonCounts.map((entry, idx) => (
                        <Cell key={idx} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sessions Table (Newest First) */}
      <div className="ui-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-zinc-50 dark:bg-white/[0.03] text-zinc-500 dark:text-zinc-400 border-b border-zinc-200 dark:border-white/[0.07]">
              <tr>
                <th className="py-3 px-4">Started ({settings.timezone})</th>
                <th className="py-3 px-3">Ended</th>
                <th className="py-3 px-3">Duration</th>
                <th className="py-3 px-3">Energy</th>
                <th className="py-3 px-3">Avg / Peak Power</th>
                <th className="py-3 px-3">Peak Amps</th>
                <th className="py-3 px-4">How It Ended</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/[0.05]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-zinc-500">
                    Loading pump runs...
                  </td>
                </tr>
              ) : sessions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-zinc-500">
                    No pump runs recorded in this window.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => {
                  const rUi = friendlyStopReason(s.stopReason);
                  return (
                    <tr key={s.eventId} className="hover:bg-zinc-50 dark:hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                        {formatLocalTime(s.startEpoch, settings.timezone)}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                        {formatLocalTime(s.endEpoch, settings.timezone)}
                      </td>
                      <td className="py-3 px-3 min-w-[120px]">
                        <div className="font-mono font-semibold tabular-nums">
                          {formatDuration(s.durationSec)}
                        </div>
                        <div className="h-1.5 bg-zinc-200 dark:bg-white/[0.08] rounded-full mt-1 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(5, (s.durationSec / maxDur) * 100)}%`,
                              backgroundColor: rUi.color,
                            }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                        {s.energyWh.toFixed(2)} Wh
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums">
                        {s.avgWatts.toFixed(0)} /{' '}
                        <span className="text-sky-600 dark:text-sky-400">
                          {s.peakWatts.toFixed(0)} W
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-amber-600 dark:text-amber-400">
                        {s.peakAmps.toFixed(2)} A
                      </td>
                      <td className="py-3 px-4">
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${rUi.pill}`}>
                          {rUi.label}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
