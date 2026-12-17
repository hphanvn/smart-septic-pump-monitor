import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  HeartPulse,
  Wrench,
} from 'lucide-react';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  api,
  formatLocalTime,
  type DeviceHealthSummary,
  type DeviceInfo,
  type GlobalSettings,
} from '../api';
import { CHART_TOOLTIP_STYLE } from '../uiHelpers';
import { FieldLabel, InfoTooltip } from './InfoTooltip';

interface Props {
  device: DeviceInfo;
  settings: GlobalSettings;
}

export function HealthTab({ device, settings }: Props) {
  const [health, setHealth] = useState<DeviceHealthSummary | null>(null);
  const [intHrs, setIntHrs] = useState(500);
  const [intCyc, setIntCyc] = useState(5000);
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState('');

  const load = async () => {
    try {
      const res = await api.getHealth(device.id);
      setHealth(res.health);
      setIntHrs(res.health.maintenance.service_interval_hours);
      setIntCyc(res.health.maintenance.service_interval_cycles);
      setNotes(res.health.maintenance.service_notes);
    } catch {
      // Ignore transient errors
    }
  };

  useEffect(() => {
    load();
  }, [device.id]);

  const saveMaint = async (resetService: boolean) => {
    setMsg('');
    if (
      resetService &&
      !confirm('Mark maintenance completed today and reset hours/cycles since last service?')
    ) {
      return;
    }
    try {
      const res = await api.updateMaintenance(device.id, {
        service_interval_hours: intHrs,
        service_interval_cycles: intCyc,
        service_notes: notes,
        reset_service: resetService,
      });
      setHealth(res.health);
      setMsg(
        resetService
          ? 'Maintenance logged — service hour & cycle counters reset to 0.'
          : 'Maintenance reminder thresholds saved.'
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to save maintenance settings.');
    }
  };

  if (!health) {
    return (
      <div className="ui-card p-10 text-center text-xs text-zinc-500">
        Analyzing motor health &amp; service history...
      </div>
    );
  }

  const trendData = health.trend.map((p) => ({
    time: formatLocalTime(p.ts_epoch, settings.timezone).slice(5, 16),
    watts: p.avg_watts,
    amps: p.peak_amps,
    duration: p.duration_sec,
    baseline: p.baseline_watts,
  }));

  const statusTone =
    health.status === 'HEALTHY'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
      : health.status === 'DEGRADED'
        ? 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/35'
        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35';

  const statusLabel =
    health.status === 'HEALTHY'
      ? 'Healthy'
      : health.status === 'DEGRADED'
        ? 'Needs Attention'
        : health.status === 'WATCH'
          ? 'Monitor Closely'
          : 'Learning Baseline';

  const fmtDrift = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;

  return (
    <div className="space-y-5">
      {msg && (
        <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-3 text-xs text-sky-700 dark:text-sky-300">
          {msg}
        </div>
      )}

      {/* Health Score Banner */}
      <div className="ui-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-2xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
              <HeartPulse className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h2 className="text-base font-bold">Pump Health &amp; Early Wear Diagnostics</h2>
                <InfoTooltip
                  title="How Health Score Works"
                  text="Compares recent runs against your earlier healthy baseline. Rising watts, startup amps, or longer run times warn of worn bearings or a clogged impeller early."
                />
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Based on {health.motor.sample_count} normal pump cycle(s)
              </div>
            </div>
          </div>
          <span className={`px-3.5 py-1.5 rounded-full border text-xs font-bold ${statusTone}`}>
            {statusLabel} · {health.health_score}/100
          </span>
        </div>

        <div className="space-y-2">
          {health.findings.map((f, idx) => (
            <div key={idx} className="ui-subcard flex items-start gap-2.5 text-xs px-3.5 py-2.5">
              {health.status === 'HEALTHY' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              )}
              <span>{f}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 4 Health Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="ui-card p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Motor Power Drift</span>
            <InfoTooltip
              title="Running Power Drift"
              text="Compares recent average Watts to your healthy baseline. A +20% climb suggests mechanical drag or debris."
            />
          </div>
          <div
            className={`text-2xl font-bold tabular-nums mt-1.5 ${
              health.motor.watts_drift_pct >= health.motor.warn_threshold_pct
                ? 'text-red-500'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {fmtDrift(health.motor.watts_drift_pct)}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
            {health.motor.baseline_watts} W → {health.motor.recent_watts} W
          </div>
        </div>

        <div className="ui-card p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Startup Amps Drift</span>
            <InfoTooltip
              title="Peak Startup Current"
              text="Tracks peak amps at startup. Climbing startup amps can signal a weakening start capacitor or stiff impeller."
            />
          </div>
          <div
            className={`text-2xl font-bold tabular-nums mt-1.5 ${
              health.motor.amps_drift_pct >= health.motor.warn_threshold_pct
                ? 'text-red-500'
                : 'text-sky-600 dark:text-sky-400'
            }`}
          >
            {fmtDrift(health.motor.amps_drift_pct)}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
            {health.motor.baseline_amps} A → {health.motor.recent_amps} A
          </div>
        </div>

        <div className="ui-card p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Run Duration Drift</span>
            <InfoTooltip
              title="Cycle Duration Trend"
              text="If cycles take noticeably longer than usual, the impeller may be wearing or the discharge pipe partially blocked."
            />
          </div>
          <div
            className={`text-2xl font-bold tabular-nums mt-1.5 ${
              health.motor.duration_drift_pct >= 35
                ? 'text-amber-500'
                : 'text-violet-600 dark:text-violet-400'
            }`}
          >
            {fmtDrift(health.motor.duration_drift_pct)}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
            {health.motor.baseline_duration_sec}s → {health.motor.recent_duration_sec}s
          </div>
        </div>

        <div className="ui-card p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" /> Last Run
            </span>
            <InfoTooltip
              title="Pump Inactivity Watchdog"
              text="Warns if a normally active pump goes completely silent for too many hours (catches stuck-OFF float switches)."
            />
          </div>
          <div
            className={`text-2xl font-bold tabular-nums mt-1.5 ${
              health.inactivity.inactive_warning ? 'text-amber-500' : ''
            }`}
          >
            {health.inactivity.hours_since_last_run != null
              ? `${health.inactivity.hours_since_last_run} hrs ago`
              : 'No runs yet'}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            {health.inactivity.inactivity_alert_hours > 0
              ? `Alert after ${health.inactivity.inactivity_alert_hours} hrs quiet`
              : 'Alert off (set in Alerts & Reports)'}
          </div>
        </div>
      </div>

      {/* Motor Wear Trend Chart */}
      <div className="ui-card p-5">
        <div className="flex items-center gap-2 mb-4">
          <Activity className="w-4 h-4 text-sky-500" />
          <h3 className="text-sm font-bold">Motor Power &amp; Startup Amps Trend</h3>
          <InfoTooltip
            title="Wear Trend Graph"
            text="A healthy pump stays flat near the green dashed baseline. A steady upward slope means the motor is working harder over time."
          />
        </div>
        <div className="h-60">
          {trendData.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-zinc-500">
              Complete a few normal pump cycles to plot your motor baseline trend.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trendData}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                <XAxis dataKey="time" stroke="#71717a" fontSize={10} />
                <YAxis yAxisId="w" stroke="#0ea5e9" fontSize={11} unit="W" />
                <YAxis yAxisId="a" orientation="right" stroke="#f59e0b" fontSize={11} unit="A" />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                {health.motor.baseline_watts > 0 && (
                  <ReferenceLine
                    yAxisId="w"
                    y={health.motor.baseline_watts}
                    stroke="#10b981"
                    strokeDasharray="4 4"
                  />
                )}
                <Line yAxisId="w" type="monotone" dataKey="watts" name="Avg Watts (W)" stroke="#0ea5e9" strokeWidth={2} />
                <Line yAxisId="a" type="monotone" dataKey="amps" name="Peak Amps (A)" stroke="#f59e0b" strokeWidth={2} />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Maintenance & Inspection Reminders */}
      <div className="ui-card p-6 space-y-5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-amber-500" />
            <h3 className="text-sm font-bold">Maintenance &amp; Inspection Reminders</h3>
            <InfoTooltip
              title="Preventive Service Tracker"
              text="Tracks hours and cycles since you last inspected the check valve, float switch, and screen."
            />
          </div>
          <span className="text-zinc-500 dark:text-zinc-400">
            Last serviced:{' '}
            <strong className="text-zinc-900 dark:text-white">
              {health.maintenance.last_service_epoch
                ? formatLocalTime(health.maintenance.last_service_epoch, settings.timezone)
                : 'Not logged yet'}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="ui-subcard p-4 space-y-2">
            <div className="flex justify-between">
              <span className="font-medium text-zinc-600 dark:text-zinc-300">Duty Hours Since Service</span>
              <span className="font-mono font-semibold tabular-nums">
                {health.maintenance.hours_since_service} / {health.maintenance.service_interval_hours} hrs ({health.maintenance.hours_pct}%)
              </span>
            </div>
            <div className="h-2 bg-zinc-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  health.maintenance.hours_pct >= 100
                    ? 'bg-red-500'
                    : health.maintenance.hours_pct >= 80
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                }`}
                style={{ width: `${Math.min(100, Math.max(3, health.maintenance.hours_pct))}%` }}
              />
            </div>
          </div>

          <div className="ui-subcard p-4 space-y-2">
            <div className="flex justify-between">
              <span className="font-medium text-zinc-600 dark:text-zinc-300">Pump Cycles Since Service</span>
              <span className="font-mono font-semibold tabular-nums">
                {health.maintenance.cycles_since_service} / {health.maintenance.service_interval_cycles} ({health.maintenance.cycles_pct}%)
              </span>
            </div>
            <div className="h-2 bg-zinc-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  health.maintenance.cycles_pct >= 100
                    ? 'bg-red-500'
                    : health.maintenance.cycles_pct >= 80
                      ? 'bg-amber-400'
                      : 'bg-sky-500'
                }`}
                style={{ width: `${Math.min(100, Math.max(3, health.maintenance.cycles_pct))}%` }}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <FieldLabel
              label="Remind Every (Hours)"
              tip="Alert once the pump accumulates this many running hours. Set 0 to disable."
            />
            <input
              type="number"
              min={0}
              value={intHrs}
              onChange={(e) => setIntHrs(Number(e.target.value))}
              className="ui-input tabular-nums"
            />
          </div>
          <div>
            <FieldLabel
              label="Remind Every (Cycles)"
              tip="Alert after this many pump on/off cycles (e.g., 5,000). Set 0 to disable."
            />
            <input
              type="number"
              min={0}
              value={intCyc}
              onChange={(e) => setIntCyc(Number(e.target.value))}
              className="ui-input tabular-nums"
            />
          </div>
          <div>
            <FieldLabel
              label="Inspection Notes"
              tip="Optional note about what was checked or replaced during your last service."
            />
            <input
              placeholder="e.g., Cleaned sump pit & tested float"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="ui-input"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => saveMaint(false)}
            className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold"
          >
            Save Reminder Settings
          </button>
          <button
            type="button"
            onClick={() => saveMaint(true)}
            className="px-4 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-semibold"
          >
            Log Maintenance Done (Reset to 0)
          </button>
        </div>
      </div>
    </div>
  );
}
