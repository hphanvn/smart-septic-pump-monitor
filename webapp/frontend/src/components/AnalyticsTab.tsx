import React, { useEffect, useState } from 'react';
import { AlertCircle, Calendar } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, type AnalyticsResponse, type DeviceInfo } from '../api';
import { CHART_TOOLTIP_STYLE } from '../uiHelpers';
import { InfoTooltip } from './InfoTooltip';

interface Props {
  device: DeviceInfo;
}

const GRANULARITIES = [
  { key: 'hourly', label: 'Hourly' },
  { key: 'daily', label: 'Day' },
  { key: 'weekly', label: 'Week' },
  { key: 'monthly', label: 'Month' },
  { key: 'yearly', label: 'Year' },
];

function dateInputToEpoch(dateStr: string, endOfDay = false): number | undefined {
  if (!dateStr) return undefined;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  const dt = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59)
    : new Date(y, m - 1, d, 0, 0, 0);
  return Math.floor(dt.getTime() / 1000);
}

function daysAgoStr(n: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function AnalyticsTab({ device }: Props) {
  const [gran, setGran] = useState('daily');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [energyMode, setEnergyMode] = useState<'period' | 'cumulative'>('period');
  const [data, setData] = useState<AnalyticsResponse | null>(null);

  useEffect(() => {
    const fromEp = dateInputToEpoch(fromDate, false);
    const toEp = dateInputToEpoch(toDate, true);
    api.getAnalytics(device.id, gran, fromEp, toEp).then(setData).catch(() => {});
  }, [device.id, gran, fromDate, toDate]);

  const applyQuick = (preset: 'today' | '7d' | '30d' | '1y' | 'all') => {
    setToDate('');
    if (preset === 'all') {
      setFromDate('');
      setGran('daily');
    } else if (preset === 'today') {
      setFromDate(daysAgoStr(0));
      setGran('hourly');
    } else if (preset === '7d') {
      setFromDate(daysAgoStr(7));
      setGran('daily');
    } else if (preset === '30d') {
      setFromDate(daysAgoStr(30));
      setGran('daily');
    } else if (preset === '1y') {
      setFromDate(daysAgoStr(365));
      setGran('monthly');
    }
  };

  const anomalyCount = data?.series.filter((b) => b.anomaly).length || 0;

  return (
    <div className="space-y-5">
      {/* Streamlined Single Filter Toolbar */}
      <div className="ui-card p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-zinc-100 dark:bg-white/[0.05] p-1 rounded-xl border border-zinc-200 dark:border-white/[0.07]">
            {GRANULARITIES.map((g) => (
              <button
                key={g.key}
                onClick={() => setGran(g.key)}
                className={`px-3 py-1 rounded-lg font-semibold transition ${
                  gran === g.key
                    ? 'bg-sky-500 text-white shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['today', 'Today'],
                ['7d', '7d'],
                ['30d', '30d'],
                ['1y', '1 Year'],
                ['all', 'All'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => applyQuick(k)}
                className="ui-btn-secondary px-2.5 py-1 text-xs"
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2.5 border-t border-zinc-200 dark:border-white/[0.07]">
          <Calendar className="w-4 h-4 text-sky-500 shrink-0" />
          <label className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
            <span>Since</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="ui-input !w-auto !py-1"
            />
          </label>
          <label className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
            <span>Until</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="ui-input !w-auto !py-1"
            />
          </label>
          <InfoTooltip
            title="Custom Billing Window"
            text="Pick any start date (such as your utility billing date) to see exact energy used and total estimated cost since that day."
          />
        </div>
      </div>

      {data && (
        <>
          {/* Clean 4-Card KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="ui-card p-4">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{fromDate ? `Energy Since ${fromDate}` : 'Total Energy'}</span>
                <InfoTooltip
                  title="Total Energy (kWh)"
                  text="Total kilowatt-hours used across your selected date range."
                />
              </div>
              <div className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1.5">
                {data.summary.total_kwh.toFixed(3)} <span className="text-xs font-medium">kWh</span>
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
                Avg {data.summary.avg_daily_kwh.toFixed(3)} kWh / day
              </div>
            </div>

            <div className="ui-card p-4">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>Estimated Cost</span>
                <InfoTooltip
                  title="Electricity Bill Estimate"
                  text={`Calculated using ${data.currency} ${data.rate_per_kwh}/kWh (or your Time-of-Use schedule when enabled).`}
                />
              </div>
              <div className="text-2xl font-bold tabular-nums text-sky-600 dark:text-sky-400 mt-1.5">
                {data.currency} {data.summary.total_cost.toFixed(2)}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
                @ {data.rate_per_kwh}/kWh
              </div>
            </div>

            <div className="ui-card p-4">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>Monthly Projection</span>
                <InfoTooltip
                  title="30-Day Bill Projection"
                  text="Estimates a full 30-day utility cost based on the daily average in this window."
                />
              </div>
              <div className="text-2xl font-bold tabular-nums text-cyan-600 dark:text-cyan-400 mt-1.5">
                {data.currency} {data.summary.projected_monthly_cost.toFixed(2)}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
                ~{data.summary.projected_monthly_kwh.toFixed(1)} kWh / mo
              </div>
            </div>

            <div className="ui-card p-4">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>Pump Activity</span>
                <InfoTooltip
                  title="Runs & Active Time"
                  text="Total completed pump cycles and active hours in this date window."
                />
              </div>
              <div className="text-2xl font-bold tabular-nums text-violet-600 dark:text-violet-400 mt-1.5">
                {data.summary.total_cycles}{' '}
                <span className="text-xs font-medium">runs</span>
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
                {(data.summary.total_runtime_min / 60).toFixed(2)} hrs active runtime
              </div>
            </div>
          </div>

          {anomalyCount > 0 && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0" />
              Detected {anomalyCount} period(s) with unusually frequent pump activity (amber bars below).
            </div>
          )}

          {/* Row 1: Consolidated Energy & Cost (Per Period / Running Total toggle) + Cycles & Runtime */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="ui-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-sm font-bold">
                    {energyMode === 'period' ? `Energy & Cost (${data.currency})` : 'Running Total (kWh)'}
                  </h3>
                  <InfoTooltip
                    title="Electricity Consumption"
                    text="Switch between per-period bars + cost and a cumulative running total curve since your start date."
                  />
                </div>
                <div className="flex gap-1 bg-zinc-100 dark:bg-white/[0.05] p-0.5 rounded-lg text-[11px]">
                  <button
                    onClick={() => setEnergyMode('period')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      energyMode === 'period'
                        ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-white shadow-sm'
                        : 'text-zinc-500'
                    }`}
                  >
                    Per Period
                  </button>
                  <button
                    onClick={() => setEnergyMode('cumulative')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      energyMode === 'cumulative'
                        ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-white shadow-sm'
                        : 'text-zinc-500'
                    }`}
                  >
                    Running Total
                  </button>
                </div>
              </div>

              <div className="h-64">
                {data.series.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                    No usage recorded in this period yet.
                  </div>
                ) : energyMode === 'period' ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data.series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                      <XAxis dataKey="label" stroke="#71717a" fontSize={11} />
                      <YAxis yAxisId="kwh" stroke="#10b981" fontSize={11} />
                      <YAxis yAxisId="cost" orientation="right" stroke="#0ea5e9" fontSize={11} />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Bar yAxisId="kwh" dataKey="energy_kwh" name="Energy (kWh)" fill="#10b981" radius={[5, 5, 0, 0]} />
                      <Line yAxisId="cost" type="monotone" dataKey="cost" name={`Cost (${data.currency})`} stroke="#0ea5e9" strokeWidth={2} dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.series}>
                      <defs>
                        <linearGradient id="cumGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.32} />
                          <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                      <XAxis dataKey="label" stroke="#71717a" fontSize={11} />
                      <YAxis stroke="#8b5cf6" fontSize={11} unit=" kWh" />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                      <Area
                        type="monotone"
                        dataKey="cumulative_kwh"
                        name="Cumulative (kWh)"
                        stroke="#8b5cf6"
                        fill="url(#cumGrad)"
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="ui-card p-5">
              <div className="flex items-center gap-1.5 mb-4">
                <h3 className="text-sm font-bold">Pump Cycles &amp; Runtime</h3>
                <InfoTooltip
                  title="Pump Activity & Spikes"
                  text="Blue bars show pump starts (amber = unusual spike); violet line tracks total active minutes."
                />
              </div>
              <div className="h-64">
                {data.series.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                    No cycle history yet.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data.series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                      <XAxis dataKey="label" stroke="#71717a" fontSize={11} />
                      <YAxis yAxisId="c" stroke="#0ea5e9" fontSize={11} allowDecimals={false} />
                      <YAxis yAxisId="m" orientation="right" stroke="#8b5cf6" fontSize={11} unit="m" />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Bar yAxisId="c" dataKey="cycle_count" name="Pump Runs" radius={[5, 5, 0, 0]}>
                        {data.series.map((entry, idx) => (
                          <Cell key={idx} fill={entry.anomaly ? '#f59e0b' : '#0ea5e9'} />
                        ))}
                      </Bar>
                      <Line yAxisId="m" type="monotone" dataKey="runtime_min" name="Runtime (min)" stroke="#8b5cf6" strokeWidth={2} dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Row 2: 24-Hour Time-of-Day Pattern + Time-of-Use Split */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 ui-card p-5">
              <div className="flex items-center gap-1.5 mb-4">
                <h3 className="text-sm font-bold">Busiest Hours of the Day ({data.timezone})</h3>
                <InfoTooltip
                  title="24-Hour Pattern"
                  text="Reveals which hours of the day use the most electricity—great for spotting peak utility hours."
                />
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.hourly_distribution || []}>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                    <XAxis dataKey="hour" stroke="#71717a" fontSize={10} />
                    <YAxis yAxisId="k" stroke="#10b981" fontSize={11} />
                    <YAxis yAxisId="c" orientation="right" stroke="#0ea5e9" fontSize={11} allowDecimals={false} />
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar yAxisId="k" dataKey="energy_kwh" name="Energy (kWh)" fill="#10b981" radius={[4, 4, 0, 0]} />
                    <Line yAxisId="c" type="monotone" dataKey="cycles" name="Runs" stroke="#0ea5e9" strokeWidth={2} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="ui-card p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <h3 className="text-sm font-bold">Time-of-Use Cost Split</h3>
                  <InfoTooltip
                    title="Time-of-Use Billing"
                    text="Splits usage across Off-Peak, Mid-Peak, and On-Peak utility pricing tiers. Configure rates in Alerts & Reports."
                  />
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400 mb-4">
                  {data.tou_breakdown?.enabled
                    ? `Blended rate: ${data.currency} ${data.tou_breakdown.effective_rate.toFixed(4)}/kWh`
                    : 'Flat rate active (enable TOU in Alerts & Reports)'}
                </div>
              </div>
              {data.tou_breakdown && (
                <div className="space-y-3 text-xs">
                  {(
                    [
                      ['Off-Peak', data.tou_breakdown.off_peak, 'bg-emerald-500', 'text-emerald-600 dark:text-emerald-400'],
                      ['Mid-Peak', data.tou_breakdown.mid_peak, 'bg-amber-400', 'text-amber-600 dark:text-amber-400'],
                      ['On-Peak', data.tou_breakdown.on_peak, 'bg-red-500', 'text-red-600 dark:text-red-400'],
                    ] as const
                  ).map(([lbl, tier, barCol, txtCol]) => {
                    const pct =
                      data.tou_breakdown && data.tou_breakdown.total_kwh > 0
                        ? Math.round((tier.kwh / data.tou_breakdown.total_kwh) * 100)
                        : 0;
                    return (
                      <div key={lbl} className="space-y-1">
                        <div className="flex justify-between">
                          <span className={`font-semibold ${txtCol}`}>
                            {lbl} (@ {tier.rate}/kWh)
                          </span>
                          <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                            {tier.kwh.toFixed(3)} kWh · {data.currency} {tier.cost.toFixed(2)} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 bg-zinc-200 dark:bg-white/[0.07] rounded-full overflow-hidden">
                          <div className={`h-full rounded-full ${barCol}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
