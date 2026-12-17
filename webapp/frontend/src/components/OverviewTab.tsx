import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Power,
  RotateCcw,
  ShieldAlert,
  Timer,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  api,
  formatDuration,
  formatLocalTime,
  safeFormatTime,
  type CommandItem,
  type DeviceInfo,
  type GlobalSettings,
  type TelemetrySample,
} from '../api';
import { InfoTooltip } from './InfoTooltip';
import {
  CHART_TOOLTIP_STYLE,
  friendlyCommandType,
  friendlyPumpState,
  friendlyWifiQuality,
} from '../uiHelpers';

interface Props {
  device: DeviceInfo;
  settings: GlobalSettings;
  onRefresh: () => void;
}

export function OverviewTab({ device, settings, onRefresh }: Props) {
  const [samples, setSamples] = useState<TelemetrySample[]>([]);
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [confirmAction, setConfirmAction] = useState<
    null | { type: string; title: string; detail: string; payload?: Record<string, unknown> }
  >(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [elapsedRunSec, setElapsedRunSec] = useState(0);
  const [timerMin, setTimerMin] = useState(30);
  const [showDetails, setShowDetails] = useState(false);

  const pendingRelayCmd = commands.find(
    (c) =>
      (c.status === 'PENDING' || c.status === 'DELIVERED') &&
      (c.type === 'RELAY_ON' || c.type === 'RELAY_OFF' || c.type === 'RESET_LOCKOUT')
  );
  const hadPendingRef = React.useRef(false);

  const load = async () => {
    try {
      const [t, c] = await Promise.all([
        api.listTelemetry(device.id, 120),
        api.listCommands(device.id),
      ]);
      setSamples(t.samples);
      setCommands(c.commands);
      const stillPending = c.commands.some(
        (cmd) =>
          (cmd.status === 'PENDING' || cmd.status === 'DELIVERED') &&
          (cmd.type === 'RELAY_ON' || cmd.type === 'RELAY_OFF' || cmd.type === 'RESET_LOCKOUT')
      );
      if (hadPendingRef.current && !stillPending) {
        onRefresh();
      }
      hadPendingRef.current = stillPending;
    } catch {
      // Ignore transient poll errors
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, pendingRelayCmd ? 2500 : 5000);
    return () => clearInterval(id);
  }, [device.id, Boolean(pendingRelayCmd)]);

  useEffect(() => {
    const running =
      device.lastPumpState === 'RUNNING' ||
      device.lastPumpState === 'STOPPING_DEBOUNCE';
    if (!running) {
      setElapsedRunSec(0);
      return;
    }
    setElapsedRunSec(Math.round(device.lastCurrentRunSec || 0));
    const id = setInterval(() => setElapsedRunSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [device.lastPumpState, device.id, device.lastCurrentRunSec]);

  const executeConfirmed = async () => {
    if (!confirmAction) return;
    setBusy(true);
    setNotice('');
    try {
      await api.sendCommand(device.id, confirmAction.type, confirmAction.payload || {});
      setNotice(`Sent "${confirmAction.title.replace('?', '')}" — applies on the plug's next check-in.`);
      setConfirmAction(null);
      await load();
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const isLockedOut = device.lastPumpState.startsWith('LOCKOUT');
  const pumpUi = friendlyPumpState(device.lastPumpState);
  const wifiUi = friendlyWifiQuality(device.lastRssiDbm);
  const rate = settings.electricity_rate_per_kwh || 0.14;
  const maxAmps = Number(device.config?.max_amps || 13.5);
  const loadPct = Math.min(100, Math.round((device.lastCurrentA / Math.max(0.1, maxAmps)) * 100));
  const budgetKwh = settings.thresholds?.daily_kwh_budget || 0;
  const budgetPct =
    budgetKwh > 0 ? Math.min(100, Math.round((device.lastDailyKwh / budgetKwh) * 100)) : 0;

  const voltMin = settings.thresholds?.voltage_min_v || 105;
  const voltMax = settings.thresholds?.voltage_max_v || 130;
  const voltHealthy =
    device.lastVoltageV === 0 || (device.lastVoltageV >= voltMin && device.lastVoltageV <= voltMax);

  const chartData = samples.map((s) => ({
    time: safeFormatTime(s.tsEpoch, settings.timezone),
    watts: Number(s.powerW.toFixed(1)),
    amps: Number(s.currentA.toFixed(2)),
    voltage: Number(s.voltageV.toFixed(1)),
    pf: Number(s.powerFactor.toFixed(2)),
    rssi: s.rssiDbm ?? null,
    heapKb: s.freeHeapBytes != null ? Number((s.freeHeapBytes / 1024).toFixed(1)) : null,
  }));

  const heroAccent =
    pumpUi.tone === 'emerald'
      ? 'border-emerald-500/40'
      : pumpUi.tone === 'red'
        ? 'border-red-500/50'
        : pumpUi.tone === 'amber'
          ? 'border-amber-500/40'
          : '';

  return (
    <div className="space-y-5">
      {/* Hero Status & Power Control Card */}
      <div className={`ui-card p-6 ${heroAccent}`}>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-zinc-100 dark:bg-white/[0.07]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    pumpUi.tone === 'emerald'
                      ? 'bg-emerald-500 animate-pulse'
                      : pumpUi.tone === 'red'
                        ? 'bg-red-500 animate-pulse'
                        : pumpUi.tone === 'amber'
                          ? 'bg-amber-500'
                          : 'bg-sky-500'
                  }`}
                />
                {pumpUi.label}
              </span>
              <InfoTooltip
                title="Pump Activity Status"
                text="Automatically detects when your pump turns on from live wattage, and cuts power if it runs too long or overloads."
              />
              {elapsedRunSec > 0 && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  <Timer className="w-3.5 h-3.5" /> {formatDuration(elapsedRunSec)}
                </span>
              )}
              <span className={`inline-flex items-center gap-1 text-xs font-medium ${wifiUi.tone}`}>
                <Wifi className="w-3.5 h-3.5" />
                {wifiUi.label}
                <InfoTooltip title="Wi-Fi Signal Strength" text={wifiUi.tip} />
              </span>
            </div>

            <h2 className="text-lg sm:text-xl font-bold tracking-tight">
              {device.name}{' '}
              <span className="font-normal text-zinc-500 dark:text-zinc-400 text-base">
                — {pumpUi.headline}
              </span>
            </h2>

            <div className="text-xs text-zinc-500 dark:text-zinc-400 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Outlet:{' '}
                <strong
                  className={
                    device.lastRelayOn
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-500'
                  }
                >
                  {device.lastRelayOn ? 'Power ON' : 'Power OFF'}
                </strong>
              </span>
              <span>
                Updated:{' '}
                <strong className="text-zinc-700 dark:text-zinc-200 tabular-nums">
                  {device.lastSeen
                    ? formatLocalTime(device.lastSeen, settings.timezone)
                    : 'Waiting for plug...'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1">
                Firmware:{' '}
                <strong className="text-zinc-700 dark:text-zinc-200">
                  v{device.firmwareVersion}
                </strong>
                <InfoTooltip
                  title="Plug Software & Offline Buffer"
                  text={`Hardware: ${device.board}. Unsent offline runs stored in plug flash: ${device.lastQueuedSessions}.`}
                />
              </span>
            </div>
          </div>

          {/* Primary Power Action */}
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="flex flex-col items-center gap-1.5">
              {(() => {
                const isPending = Boolean(pendingRelayCmd) || busy;
                const pendingLbl =
                  pendingRelayCmd?.type === 'RELAY_OFF'
                    ? 'Turning OFF…'
                    : pendingRelayCmd?.type === 'RELAY_ON'
                      ? 'Turning ON…'
                      : pendingRelayCmd?.type === 'RESET_LOCKOUT'
                        ? 'Resetting…'
                        : 'Sending…';
                const btnTone = isPending
                  ? 'border-amber-500/70 bg-amber-500/15 text-amber-500 cursor-wait'
                  : isLockedOut
                    ? 'border-red-500/70 bg-red-500/15 text-red-500 opacity-85 cursor-not-allowed'
                    : device.lastRelayOn
                      ? 'border-emerald-400/80 bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-lg shadow-emerald-500/30 ring-4 ring-emerald-500/20 hover:brightness-105'
                      : 'border-red-500 bg-red-500/15 text-red-500 ring-4 ring-red-500/15 hover:bg-red-500/25';
                const tagTone = isPending
                  ? 'text-amber-500'
                  : isLockedOut || !device.lastRelayOn
                    ? 'text-red-500'
                    : 'text-emerald-600 dark:text-emerald-400';
                const tagText = isPending
                  ? pendingLbl
                  : isLockedOut
                    ? 'Locked OFF'
                    : device.lastRelayOn
                      ? 'Power ON'
                      : 'Power OFF';
                const titleText = isPending
                  ? pendingLbl
                  : isLockedOut
                    ? 'Safety lockout active — tap Reset Lockout'
                    : device.lastRelayOn
                      ? 'Power is ON — Tap to turn OFF'
                      : 'Power is OFF — Tap to turn ON';
                return (
                  <>
                    <button
                      type="button"
                      disabled={isPending || isLockedOut}
                      title={titleText}
                      aria-label={titleText}
                      onClick={() =>
                        setConfirmAction({
                          type: device.lastRelayOn ? 'RELAY_OFF' : 'RELAY_ON',
                          title: device.lastRelayOn ? 'Turn Outlet Power OFF?' : 'Turn Outlet Power ON?',
                          detail: device.lastRelayOn
                            ? 'Cuts electricity to the connected pump or appliance as soon as the plug checks in.'
                            : 'Restores electricity to the outlet (automatically blocked if a safety lockout is active).',
                        })
                      }
                      className={`relative w-16 h-16 rounded-full border-2 flex items-center justify-center transition active:scale-95 ${btnTone}`}
                    >
                      {isPending && (
                        <span className="pointer-events-none absolute -inset-1 rounded-full border-2 border-transparent border-t-amber-500 border-r-amber-500 animate-spin" />
                      )}
                      <Power className="w-7 h-7" strokeWidth={2.4} />
                    </button>
                    <span className={`text-[11px] font-bold tracking-wide uppercase ${tagTone}`}>
                      {tagText}
                    </span>
                  </>
                );
              })()}
            </div>

            {isLockedOut && !pendingRelayCmd && (
              <button
                onClick={() =>
                  setConfirmAction({
                    type: 'RESET_LOCKOUT',
                    title: 'Reset Safety Shutoff & Turn Back ON?',
                    detail:
                      'Confirm you checked the pump, float switch, and breaker. Clears the lockout and restores power.',
                    payload: { relay_on: true },
                  })
                }
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-bold transition"
              >
                <RotateCcw className="w-4 h-4" /> Reset Lockout
              </button>
            )}
          </div>
        </div>

        {/* Compact Quick Countdown Timer Strip */}
        <div className="mt-5 pt-4 border-t border-zinc-200 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Timer className="w-4 h-4 text-sky-500" />
            <span className="font-semibold">Quick Timer</span>
            <InfoTooltip
              title="One-Shot Countdown Timer"
              text="Runs directly inside the smart plug even if Wi-Fi drops. Turn power ON now and auto-OFF later, or pause power now and auto-ON later."
            />
            <div className="flex items-center gap-1 ml-1">
              {[15, 30, 60, 120].map((m) => (
                <button
                  key={m}
                  onClick={() => setTimerMin(m)}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition ${
                    timerMin === m
                      ? 'bg-sky-500 text-white'
                      : 'bg-zinc-100 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-white/[0.11]'
                  }`}
                >
                  {m >= 60 ? `${m / 60}h` : `${m}m`}
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={1440}
                value={timerMin}
                onChange={(e) => setTimerMin(Math.max(1, Number(e.target.value)))}
                className="ui-input !w-16 !py-1 text-center font-mono"
                aria-label="Timer minutes"
              />
              <span className="text-zinc-400">min</span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() =>
                setConfirmAction({
                  type: 'SET_TIMER',
                  title: `Run for ${timerMin} min then Turn OFF?`,
                  detail: `Turns power ON now and automatically shuts off after ${timerMin} minutes.`,
                  payload: { delay_sec: timerMin * 60, target_on: false, apply_immediate: true },
                })
              }
              className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-semibold transition"
            >
              Run {timerMin}m → Off
            </button>
            <button
              onClick={() =>
                setConfirmAction({
                  type: 'SET_TIMER',
                  title: `Pause for ${timerMin} min then Turn ON?`,
                  detail: `Turns power OFF now and restores it after ${timerMin} minutes.`,
                  payload: { delay_sec: timerMin * 60, target_on: true, apply_immediate: true },
                })
              }
              className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 font-semibold transition"
            >
              Pause {timerMin}m → On
            </button>
            <button
              onClick={async () => {
                setNotice('');
                try {
                  await api.sendCommand(device.id, 'SET_TIMER', { cancel: true });
                  setNotice('Cancel-timer sent — clears active countdown on next check-in.');
                  await load();
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to cancel timer');
                }
              }}
              className="ui-btn-secondary px-3 py-1.5 text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-3 text-xs text-sky-700 dark:text-sky-300">
          {notice}
        </div>
      )}

      {/* 4 Unified Primary Metric Cards (Load & Budget Bars Integrated — Zero Redundant Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="ui-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Live Power</span>
            <InfoTooltip
              title="Live Power & Load Margin"
              text="Watts drawn right now. The bottom bar tracks your electrical load against your safe amps cutoff."
            />
          </div>
          <div className="text-3xl font-bold tabular-nums text-sky-600 dark:text-sky-400 mt-2">
            {device.lastPowerW.toFixed(1)} <span className="text-base font-medium">W</span>
          </div>
          <div className="mt-2.5 space-y-1">
            <div className="flex justify-between text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              <span>{device.lastCurrentA.toFixed(2)} A</span>
              <span>{loadPct}% of {maxAmps} A</span>
            </div>
            <div className="h-1.5 bg-zinc-200 dark:bg-white/[0.07] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  loadPct > 85 ? 'bg-red-500' : loadPct > 60 ? 'bg-amber-400' : 'bg-sky-500'
                }`}
                style={{ width: `${Math.max(3, loadPct)}%` }}
              />
            </div>
          </div>
        </div>

        <div className="ui-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Today&apos;s Cost</span>
            <InfoTooltip
              title="Today's Electricity Use"
              text={`Energy used since local midnight at ${settings.currency} ${rate}/kWh. Configure a daily budget in Alerts & Reports.`}
            />
          </div>
          <div className="text-3xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-2">
            {settings.currency} {(device.lastDailyKwh * rate).toFixed(2)}
          </div>
          <div className="mt-2.5 space-y-1">
            <div className="flex justify-between text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              <span>{device.lastDailyKwh.toFixed(3)} kWh today</span>
              {budgetKwh > 0 && <span>{budgetPct}% of budget</span>}
            </div>
            {budgetKwh > 0 && (
              <div className="h-1.5 bg-zinc-200 dark:bg-white/[0.07] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    budgetPct >= 100
                      ? 'bg-red-500'
                      : budgetPct > 75
                        ? 'bg-amber-400'
                        : 'bg-emerald-500'
                  }`}
                  style={{ width: `${Math.max(3, budgetPct)}%` }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="ui-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Wall Voltage</span>
            <InfoTooltip
              title="Wall Outlet Voltage"
              text={`Healthy North American power is 110–125 V. Alerts trigger below ${voltMin} V or above ${voltMax} V.`}
            />
          </div>
          <div className="text-3xl font-bold tabular-nums mt-2">
            {device.lastVoltageV.toFixed(1)} <span className="text-base font-medium">V</span>
          </div>
          <div
            className={`text-xs font-medium mt-2.5 ${
              voltHealthy ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'
            }`}
          >
            {voltHealthy ? 'Healthy wall power' : 'Outside safe range'}
          </div>
        </div>

        <div className="ui-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Lifetime Total</span>
            <InfoTooltip
              title="Cumulative Energy"
              text="Permanent total stored in the plug's flash memory across reboots and power outages."
            />
          </div>
          <div className="text-3xl font-bold tabular-nums text-violet-600 dark:text-violet-400 mt-2">
            {device.lastLifetimeKwh.toFixed(2)} <span className="text-base font-medium">kWh</span>
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-2.5 tabular-nums">
            Est. {settings.currency} {(device.lastLifetimeKwh * rate).toFixed(2)} total
          </div>
        </div>
      </div>

      {/* Primary Live Power & Current Chart */}
      <div className="ui-card p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-sky-500" />
            <h3 className="text-sm font-bold">Live Power &amp; Current</h3>
            <InfoTooltip
              title="Real-Time Power Graph"
              text="Blue area = active Watts; amber line = electrical Amps. Each peak shows a pump cycle running."
            />
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Auto-updating · 5s
          </span>
        </div>
        <div className="h-64">
          {chartData.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">
              Waiting for live readings from your plug...
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData}>
                <defs>
                  <linearGradient id="powerGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                <XAxis dataKey="time" stroke="#71717a" fontSize={11} />
                <YAxis yAxisId="w" stroke="#0ea5e9" fontSize={11} unit="W" />
                <YAxis yAxisId="a" orientation="right" stroke="#f59e0b" fontSize={11} unit="A" />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Area
                  yAxisId="w"
                  type="monotone"
                  dataKey="watts"
                  name="Power (W)"
                  stroke="#0ea5e9"
                  fill="url(#powerGrad)"
                  strokeWidth={2}
                />
                <Line
                  yAxisId="a"
                  type="monotone"
                  dataKey="amps"
                  name="Current (A)"
                  stroke="#f59e0b"
                  dot={false}
                  strokeWidth={2}
                />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Collapsible Electrical & Plug Diagnostics */}
      <div className="ui-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowDetails((s) => !s)}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-zinc-50 dark:hover:bg-white/[0.02] transition"
        >
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-violet-500" />
            <span className="text-sm font-bold">Technical Diagnostics &amp; Action Log</span>
            <InfoTooltip
              title="Detailed Diagnostics"
              text="Power factor, free plug memory, voltage & Wi-Fi history charts, and confirmation status of recent remote commands."
            />
          </div>
          <span className="inline-flex items-center gap-1 text-xs text-zinc-500">
            {showDetails ? 'Hide' : 'Show'}
            {showDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {showDetails && (
          <div className="p-5 pt-4 space-y-5 border-t border-zinc-200 dark:border-white/[0.07]">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="ui-subcard p-3.5">
                <div className="flex items-center justify-between text-zinc-500 dark:text-zinc-400">
                  <span>Motor Power Factor</span>
                  <InfoTooltip
                    title="Power Factor (0.00–1.00)"
                    text="How efficiently the motor uses AC power. Healthy pump motors usually read 0.70–0.95 while pumping."
                  />
                </div>
                <div className="text-lg font-bold tabular-nums mt-1">
                  {device.lastPowerFactor.toFixed(2)}
                </div>
              </div>
              <div className="ui-subcard p-3.5">
                <div className="flex items-center justify-between text-zinc-500 dark:text-zinc-400">
                  <span>Plug Free Memory</span>
                  <InfoTooltip
                    title="Free RAM on Smart Plug"
                    text="Healthy SONOFF S31 units keep more than 20 KB free during steady operation."
                  />
                </div>
                <div className="text-lg font-bold tabular-nums mt-1">
                  {device.lastFreeHeapBytes != null
                    ? `${(device.lastFreeHeapBytes / 1024).toFixed(1)} KB`
                    : '--'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="ui-subcard p-4">
                <div className="flex items-center gap-1.5 text-xs font-bold mb-3">
                  <span>Wall Voltage (V) &amp; Power Factor</span>
                </div>
                <div className="h-48">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                      <XAxis dataKey="time" stroke="#71717a" fontSize={10} />
                      <YAxis yAxisId="v" domain={['auto', 'auto']} stroke="#8b5cf6" fontSize={10} unit="V" />
                      <YAxis yAxisId="pf" orientation="right" domain={[0, 1]} stroke="#10b981" fontSize={10} />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <ReferenceLine yAxisId="v" y={voltMin} stroke="#ef4444" strokeDasharray="4 4" />
                      <ReferenceLine yAxisId="v" y={voltMax} stroke="#ef4444" strokeDasharray="4 4" />
                      <Line yAxisId="v" type="monotone" dataKey="voltage" name="Voltage (V)" stroke="#8b5cf6" dot={false} strokeWidth={2} />
                      <Line yAxisId="pf" type="monotone" dataKey="pf" name="Power Factor" stroke="#10b981" dot={false} strokeWidth={1.5} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="ui-subcard p-4">
                <div className="flex items-center gap-1.5 text-xs font-bold mb-3">
                  <span>Wi-Fi Signal (dBm) &amp; Plug Memory (KB)</span>
                </div>
                <div className="h-48">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                      <XAxis dataKey="time" stroke="#71717a" fontSize={10} />
                      <YAxis yAxisId="r" domain={[-95, -20]} stroke="#10b981" fontSize={10} unit="dBm" />
                      <YAxis yAxisId="h" orientation="right" domain={[0, 35]} stroke="#0ea5e9" fontSize={10} unit="KB" />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <ReferenceLine yAxisId="r" y={-80} stroke="#f59e0b" strokeDasharray="4 4" />
                      <Line yAxisId="r" type="monotone" dataKey="rssi" name="Wi-Fi (dBm)" stroke="#10b981" dot={false} strokeWidth={2} connectNulls />
                      <Line yAxisId="h" type="monotone" dataKey="heapKb" name="Free RAM (KB)" stroke="#0ea5e9" dot={false} strokeWidth={1.5} connectNulls />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Recent Remote Commands */}
            <div>
              <div className="text-xs font-bold mb-2">Recent Remote Actions (Newest First)</div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-zinc-500 border-b border-zinc-200 dark:border-white/[0.07]">
                    <tr>
                      <th className="py-2 pr-3">Local Time</th>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-white/[0.05]">
                    {commands.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-3 text-zinc-500">
                          No remote actions sent yet.
                        </td>
                      </tr>
                    ) : (
                      commands.slice(0, 8).map((cmd) => (
                        <tr key={cmd.id}>
                          <td className="py-2 pr-3 font-mono text-zinc-500 tabular-nums">
                            {formatLocalTime(cmd.createdAt, settings.timezone)}
                          </td>
                          <td className="py-2 pr-3 font-medium">{friendlyCommandType(cmd.type)}</td>
                          <td className="py-2 pr-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                cmd.status === 'SUCCESS'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : cmd.status === 'FAILED'
                                    ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {cmd.status === 'SUCCESS'
                                ? 'Applied'
                                : cmd.status === 'FAILED'
                                  ? 'Failed'
                                  : 'Pending'}
                            </span>
                          </td>
                          <td className="py-2 text-zinc-500 dark:text-zinc-400">
                            {cmd.resultMsg || 'Waiting for plug...'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="ui-card w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-500 shrink-0">
                {confirmAction.type === 'RESET_LOCKOUT' ? (
                  <ShieldAlert className="w-5 h-5" />
                ) : (
                  <AlertTriangle className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-base font-bold">{confirmAction.title}</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
                  {confirmAction.detail}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmAction(null)}
                className="ui-btn-secondary px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                disabled={busy}
                onClick={executeConfirmed}
                className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs"
              >
                {busy ? 'Sending...' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
