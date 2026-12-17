import React, { useEffect, useState } from 'react';
import {
  Bell,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Eye,
  Mail,
  Save,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  api,
  formatLocalTime,
  type AlertItem,
  type GlobalSettings,
  type ReportPreview,
} from '../api';
import { getBrowserTimezone } from '../timezone';
import { friendlyAlertType } from '../uiHelpers';
import { FieldLabel, InfoTooltip } from './InfoTooltip';
import { TimezoneAutocomplete } from './TimezoneAutocomplete';

interface Props {
  settings: GlobalSettings;
  onSettingsChanged: (next: GlobalSettings) => void;
  onAlertsUpdated: () => void;
}

const ALERT_TYPE_OPTIONS: Array<{
  key: keyof GlobalSettings['alert_subscriptions']['enabled_types'];
  label: string;
  tip: string;
}> = [
  { key: 'AUTO_SHUTOFF_MAX_TIME', label: 'Pump Ran Too Long (Shutoff)', tip: 'Urgent alert when the plug cuts power past max run duration.' },
  { key: 'OVERCURRENT', label: 'Electrical Overload Cutoff', tip: 'Urgent alert when current exceeded your safe amps limit.' },
  { key: 'DRY_RUN', label: 'Dry-Run Warning', tip: 'Warns if the pump runs with unusually low watts.' },
  { key: 'SAFE_MODE', label: 'Safe Recovery Mode', tip: 'Notifies if the plug paused control after repeated unexpected restarts.' },
  { key: 'BOOT_RECOVERY', label: 'Unexpected Restart', tip: 'Alerts after power flickers or unexpected reboots.' },
  { key: 'DEVICE_OFFLINE', label: 'Plug Lost Connection', tip: 'Alerts if a plug stops checking in over Wi-Fi.' },
  { key: 'DEVICE_ONLINE', label: 'Plug Back Online', tip: 'Confirmation when an offline plug reconnects.' },
  { key: 'VOLTAGE_OUT_OF_RANGE', label: 'Voltage Too Low / High', tip: 'Warns about utility brownouts or power surges.' },
  { key: 'DAILY_BUDGET_EXCEEDED', label: 'Daily Energy Budget Reached', tip: 'Alerts if daily kWh exceeds your target.' },
  { key: 'CYCLE_ANOMALY', label: 'Frequent Short-Cycling', tip: 'Warns if the pump starts too often in one hour.' },
  { key: 'PUMP_INACTIVITY', label: 'Pump Has Not Run Recently', tip: 'Catches a stuck-OFF float switch during wet weather.' },
  { key: 'MOTOR_WEAR_DRIFT', label: 'Motor Wear / Power Drift', tip: 'Early warning when average watts or amps climb over baseline.' },
  { key: 'MAINTENANCE_DUE', label: 'Maintenance Reminder Due', tip: 'Reminds you when service hours or cycles are reached.' },
];

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatHourAmPm(h: number): string {
  const hr = ((h % 24) + 24) % 24;
  return `${hr % 12 === 0 ? 12 : hr % 12}:00 ${hr >= 12 ? 'PM' : 'AM'}`;
}

type ChannelKey = 'ntfy' | 'discord' | 'pushover' | 'telegram' | 'smtp';

export function AlertsTab({ settings, onSettingsChanged, onAlertsUpdated }: Props) {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [sevFilter, setSevFilter] = useState<'ALL' | 'CRITICAL' | 'WARNING' | 'INFO'>('ALL');
  const [draft, setRawDraft] = useState<GlobalSettings>(settings);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [showAlertTypes, setShowAlertTypes] = useState(false);
  const [openChannel, setOpenChannel] = useState<ChannelKey | null>(null);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwMsg, setPwMsg] = useState('');

  const setDraft: React.Dispatch<React.SetStateAction<GlobalSettings>> = (next) => {
    setDirty(true);
    setRawDraft(next);
  };

  const loadAlerts = async () => {
    try {
      const res = await api.listAlerts();
      setAlerts(res.alerts);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to load alerts.');
    }
  };

  useEffect(() => {
    loadAlerts();
  }, []);

  useEffect(() => {
    if (!dirty) {
      setRawDraft(settings);
    }
  }, [settings, dirty]);

  const ack = async (id: number) => {
    try {
      await api.ackAlert(id);
      await loadAlerts();
      onAlertsUpdated();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to acknowledge alert.');
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      const res = await api.saveSettings(draft);
      setDirty(false);
      setRawDraft(res.settings);
      onSettingsChanged(res.settings);
      setMsg(
        res.synced_devices && res.synced_devices > 0
          ? `Settings saved & auto-synced timezone to ${res.synced_devices} paired plug${res.synced_devices === 1 ? '' : 's'}.`
          : 'All alert rules, report schedules, rates, and notification channels saved.'
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const browserTz = getBrowserTimezone();
  const autoDetectAndSync = async () => {
    if (!browserTz) return;
    const nextDraft = { ...draft, timezone: browserTz };
    setRawDraft(nextDraft);
    setMsg('Syncing timezone...');
    try {
      const res = await api.saveSettings({ ...nextDraft, sync_devices: true });
      setDirty(false);
      setRawDraft(res.settings);
      onSettingsChanged(res.settings);
      setMsg(
        res.synced_devices && res.synced_devices > 0
          ? `Synced ${browserTz} (${res.timezone_posix}) to ${res.synced_devices} paired plug${res.synced_devices === 1 ? '' : 's'}.`
          : `Saved browser timezone (${browserTz}).`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to sync timezone.');
    }
  };

  const sendTest = async () => {
    setMsg('Sending test notification...');
    try {
      const res = await api.testWebhook();
      if (res.results.length === 0) {
        setMsg('Enable at least one notification channel below and click Save first.');
      } else {
        setMsg(
          res.results
            .map((r) => `${r.provider.toUpperCase()}: ${r.ok ? 'Delivered!' : `Failed (${r.error})`}`)
            .join('  •  ')
        );
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to send test notification.');
    }
  };

  const doPreview = async (period: 'daily' | 'weekly' | 'monthly') => {
    try {
      const res = await api.previewReport(period);
      setPreview(res.report);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to generate preview.');
    }
  };

  const doSendReport = async (period: 'daily' | 'weekly' | 'monthly') => {
    setMsg(`Sending ${period} summary report...`);
    try {
      const res = await api.sendReportNow(period);
      setPreview(res.report);
      if (res.results.length === 0) {
        setMsg(`Preview generated below — enable Email, ntfy, or another channel to deliver.`);
      } else {
        setMsg(
          `Sent ${period} report → ` +
            res.results
              .map((r) => `${r.provider.toUpperCase()}: ${r.ok ? 'OK' : `Failed (${r.error})`}`)
              .join('  •  ')
        );
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : `Failed to send ${period} report.`);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg('');
    if (newPw.length < 10) {
      setPwMsg('New password must be at least 10 characters.');
      return;
    }
    try {
      await api.changePassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
      setPwMsg('Admin password updated — existing sessions were rotated safely.');
    } catch (err) {
      setPwMsg(err instanceof Error ? err.message : 'Password change failed.');
    }
  };

  const unackedCount = alerts.filter((a) => !a.acknowledged).length;
  const visibleAlerts =
    sevFilter === 'ALL' ? alerts : alerts.filter((a) => a.severity === sevFilter);
  const enabledTypesCount = ALERT_TYPE_OPTIONS.filter(
    (o) => draft.alert_subscriptions.enabled_types[o.key]
  ).length;

  return (
    <div className="space-y-5">
      {/* 1. Alert Feed */}
      <div className="ui-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Bell className="w-4 h-4 text-amber-500" />
            Recent Alerts
            {unackedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-bold">
                {unackedCount} new
              </span>
            )}
            <InfoTooltip
              align="left"
              title="Alert Feed"
              text="Newest events appear first in your local time. Tap Mark Read once you have checked an alert."
            />
          </div>

          <div className="flex gap-1 bg-zinc-100 dark:bg-white/[0.05] p-1 rounded-xl border border-zinc-200 dark:border-white/[0.07] text-[11px]">
            {(
              [
                ['ALL', 'All'],
                ['CRITICAL', 'Urgent'],
                ['WARNING', 'Warnings'],
                ['INFO', 'Info'],
              ] as const
            ).map(([code, lbl]) => (
              <button
                key={code}
                type="button"
                onClick={() => setSevFilter(code)}
                className={`px-2.5 py-1 rounded-lg font-semibold transition ${
                  sevFilter === code
                    ? 'bg-sky-500 text-white shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
          {visibleAlerts.length === 0 ? (
            <div className="text-xs text-zinc-500 py-5 text-center">
              All quiet — no alerts recorded.
            </div>
          ) : (
            visibleAlerts.map((a) => (
              <div
                key={a.id}
                className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                  a.acknowledged
                    ? 'ui-subcard opacity-65'
                    : a.severity === 'CRITICAL'
                      ? 'border-red-500/40 bg-red-500/10'
                      : a.severity === 'WARNING'
                        ? 'border-amber-500/40 bg-amber-500/10'
                        : 'border-sky-500/35 bg-sky-500/10'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold">{friendlyAlertType(a.type)}</span>
                    <span className="px-2 py-0.5 rounded-full bg-zinc-200/70 dark:bg-white/[0.07] text-[10px] font-mono">
                      {a.deviceId}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                      {formatLocalTime(a.tsEpoch, settings.timezone)}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-zinc-300">{a.message}</div>
                </div>
                {!a.acknowledged && (
                  <button
                    type="button"
                    onClick={() => ack(a.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Mark Read
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      <form onSubmit={save} className="space-y-5 text-xs">
        {msg && (
          <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-3 text-sky-700 dark:text-sky-300">
            {msg}
          </div>
        )}

        {/* 2. Scheduled Reports */}
        <div className="ui-card p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-bold">
              <CalendarClock className="w-4 h-4 text-emerald-500" />
              Scheduled Summary Reports
              <InfoTooltip
                align="left"
                title="Automatic Digests"
                text="Receive Daily, Weekly, or Monthly electricity & pump health summaries on your phone or email."
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => doPreview(p)}
                  className="ui-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 capitalize"
                >
                  <Eye className="w-3.5 h-3.5 text-sky-500" /> Preview {p}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className={`rounded-xl border p-4 space-y-3 ${draft.reports.daily.enabled ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'ui-subcard'}`}>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.reports.daily.enabled}
                    onChange={(e) =>
                      setDraft({ ...draft, reports: { ...draft.reports, daily: { ...draft.reports.daily, enabled: e.target.checked } } })
                    }
                  />
                  Daily
                </label>
                <button type="button" onClick={() => doSendReport('daily')} className="text-[11px] font-semibold text-sky-500 hover:underline">
                  Send now
                </button>
              </div>
              <div>
                <FieldLabel label={`Time (${formatHourAmPm(draft.reports.daily.hour_local)})`} tip="Local hour (0–23)." />
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={draft.reports.daily.hour_local}
                  onChange={(e) =>
                    setDraft({ ...draft, reports: { ...draft.reports, daily: { ...draft.reports.daily, hour_local: Number(e.target.value) } } })
                  }
                  className="ui-input tabular-nums"
                />
              </div>
            </div>

            <div className={`rounded-xl border p-4 space-y-3 ${draft.reports.weekly.enabled ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'ui-subcard'}`}>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.reports.weekly.enabled}
                    onChange={(e) =>
                      setDraft({ ...draft, reports: { ...draft.reports, weekly: { ...draft.reports.weekly, enabled: e.target.checked } } })
                    }
                  />
                  Weekly
                </label>
                <button type="button" onClick={() => doSendReport('weekly')} className="text-[11px] font-semibold text-sky-500 hover:underline">
                  Send now
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={draft.reports.weekly.day_of_week}
                  onChange={(e) =>
                    setDraft({ ...draft, reports: { ...draft.reports, weekly: { ...draft.reports.weekly, day_of_week: Number(e.target.value) } } })
                  }
                  className="ui-input"
                >
                  {WEEKDAYS.map((d, idx) => (
                    <option key={d} value={idx}>{d}</option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={draft.reports.weekly.hour_local}
                  onChange={(e) =>
                    setDraft({ ...draft, reports: { ...draft.reports, weekly: { ...draft.reports.weekly, hour_local: Number(e.target.value) } } })
                  }
                  className="ui-input tabular-nums"
                  title="Send hour (0-23)"
                />
              </div>
            </div>

            <div className={`rounded-xl border p-4 space-y-3 ${draft.reports.monthly.enabled ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'ui-subcard'}`}>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.reports.monthly.enabled}
                    onChange={(e) =>
                      setDraft({ ...draft, reports: { ...draft.reports, monthly: { ...draft.reports.monthly, enabled: e.target.checked } } })
                    }
                  />
                  Monthly
                </label>
                <button type="button" onClick={() => doSendReport('monthly')} className="text-[11px] font-semibold text-sky-500 hover:underline">
                  Send now
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={draft.reports.monthly.day_of_month}
                  onChange={(e) =>
                    setDraft({ ...draft, reports: { ...draft.reports, monthly: { ...draft.reports.monthly, day_of_month: Number(e.target.value) } } })
                  }
                  className="ui-input tabular-nums"
                  title="Day of month (1-28)"
                />
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={draft.reports.monthly.hour_local}
                  onChange={(e) =>
                    setDraft({ ...draft, reports: { ...draft.reports, monthly: { ...draft.reports.monthly, hour_local: Number(e.target.value) } } })
                  }
                  className="ui-input tabular-nums"
                  title="Send hour (0-23)"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-zinc-500 dark:text-zinc-400 font-medium">Send reports via:</span>
            {([['smtp', 'Email'], ['ntfy', 'ntfy'], ['telegram', 'Telegram'], ['discord', 'Discord'], ['pushover', 'Pushover']] as const).map(([ch, lbl]) => (
              <label
                key={ch}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer font-semibold transition ${
                  draft.reports.channels[ch]
                    ? 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                    : 'border-zinc-200 dark:border-white/[0.08] text-zinc-500'
                }`}
              >
                <input
                  type="checkbox"
                  checked={draft.reports.channels[ch]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      reports: { ...draft.reports, channels: { ...draft.reports.channels, [ch]: e.target.checked } },
                    })
                  }
                />
                {lbl}
              </label>
            ))}
          </div>

          {preview && (
            <div className="ui-subcard p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-emerald-600 dark:text-emerald-400">{preview.title}</strong>
                <span className="text-zinc-500">{preview.window_label}</span>
              </div>
              <pre className="whitespace-pre-wrap font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                {preview.text_body}
              </pre>
            </div>
          )}
        </div>

        {/* 3. Smart Watchdogs & Subscriptions */}
        <div className="ui-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-bold">
              <ShieldAlert className="w-4 h-4 text-amber-500" />
              Smart Watchdogs &amp; Alert Priority
            </div>
            <select
              value={draft.alert_subscriptions.min_severity}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  alert_subscriptions: {
                    ...draft.alert_subscriptions,
                    min_severity: e.target.value as 'INFO' | 'WARNING' | 'CRITICAL',
                  },
                })
              }
              className="ui-input !w-auto"
              title="Minimum priority for push alerts"
            >
              <option value="INFO">Notify: All Alerts</option>
              <option value="WARNING">Notify: Warnings &amp; Urgent</option>
              <option value="CRITICAL">Notify: Urgent Emergencies Only</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <FieldLabel label="Daily Budget (kWh)" tip="Warn if daily use passes this limit (0 = off)." />
              <input type="number" step="0.1" min={0} value={draft.thresholds.daily_kwh_budget} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, daily_kwh_budget: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Low Voltage (V)" tip="Brownout warning limit (default 105 V)." />
              <input type="number" min={0} value={draft.thresholds.voltage_min_v} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, voltage_min_v: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="High Voltage (V)" tip="Surge warning limit (default 130 V)." />
              <input type="number" min={0} value={draft.thresholds.voltage_max_v} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, voltage_max_v: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Short-Cycle Limit (/hr)" tip="Warns on leaking check valve (0 = off)." />
              <input type="number" min={0} value={draft.thresholds.max_cycles_per_hour} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, max_cycles_per_hour: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Inactivity Watchdog (hrs)" tip="Alert if 0 runs for X hours (catches stuck-OFF float; 0 = off)." />
              <input type="number" min={0} value={draft.thresholds.inactivity_alert_hours} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, inactivity_alert_hours: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Motor Drift Warn (%)" tip="Alert when watts/amps rise over baseline (default 20%)." />
              <input type="number" min={5} max={100} value={draft.thresholds.motor_drift_warn_pct} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, motor_drift_warn_pct: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Service Interval (hrs)" tip="Default maintenance hours reminder." />
              <input type="number" min={0} value={draft.thresholds.default_service_interval_hours} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, default_service_interval_hours: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Service Interval (runs)" tip="Default maintenance cycle reminder." />
              <input type="number" min={0} value={draft.thresholds.default_service_interval_cycles} onChange={(e) => setDraft({ ...draft, thresholds: { ...draft.thresholds, default_service_interval_cycles: Number(e.target.value) } })} className="ui-input tabular-nums" />
            </div>
          </div>

          <div className="pt-2 border-t border-zinc-200 dark:border-white/[0.07]">
            <button
              type="button"
              onClick={() => setShowAlertTypes((v) => !v)}
              className="flex items-center gap-2 font-semibold text-zinc-600 dark:text-zinc-300 hover:text-sky-500"
            >
              {showAlertTypes ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              Customize Individual Alert Types ({enabledTypesCount}/{ALERT_TYPE_OPTIONS.length} enabled)
            </button>
            {showAlertTypes && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mt-3">
                {ALERT_TYPE_OPTIONS.map(({ key, label, tip }) => (
                  <label
                    key={key}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 cursor-pointer ${
                      draft.alert_subscriptions.enabled_types[key]
                        ? 'border-sky-500/35 bg-sky-500/[0.06]'
                        : 'ui-subcard opacity-70'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={draft.alert_subscriptions.enabled_types[key]}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            alert_subscriptions: {
                              ...draft.alert_subscriptions,
                              enabled_types: {
                                ...draft.alert_subscriptions.enabled_types,
                                [key]: e.target.checked,
                              },
                            },
                          })
                        }
                      />
                      {label}
                    </span>
                    <InfoTooltip title={label} text={tip} align="right" />
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 4. Electricity Rates & Local Timezone */}
        <div className="ui-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Coins className="w-4 h-4 text-emerald-500" />
            Electricity Rate, Time-of-Use &amp; Timezone
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <FieldLabel label="Flat Rate ($/kWh)" tip="Your standard utility price per kWh." />
              <input type="number" step="0.001" value={draft.electricity_rate_per_kwh} onChange={(e) => setDraft({ ...draft, electricity_rate_per_kwh: Number(e.target.value) })} className="ui-input tabular-nums" />
            </div>
            <div>
              <FieldLabel label="Currency" tip="e.g., CAD, USD, EUR." />
              <input value={draft.currency} onChange={(e) => setDraft({ ...draft, currency: e.target.value })} className="ui-input" />
            </div>
            <div>
              <FieldLabel
                label="Local Timezone"
                tip="Used for all charts, alerts, and reports. Saving a new timezone automatically syncs the clock & DST rule to all paired plugs."
                rightSlot={
                  <button
                    type="button"
                    onClick={autoDetectAndSync}
                    className="text-[11px] font-semibold text-sky-500 hover:underline"
                  >
                    Auto-Detect &amp; Sync
                  </button>
                }
              />
              <TimezoneAutocomplete
                value={draft.timezone}
                onChange={(tz) => setDraft({ ...draft, timezone: tz })}
              />
              {browserTz && draft.timezone !== browserTz && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                  Browser is in {browserTz} — click Auto-Detect &amp; Sync to update all plugs.
                </p>
              )}
            </div>
            <div>
              <FieldLabel label="Offline Timeout (sec)" tip="Seconds without heartbeat before marking offline (default 300s)." />
              <input type="number" min="60" value={draft.offline_timeout_sec} onChange={(e) => setDraft({ ...draft, offline_timeout_sec: Number(e.target.value) })} className="ui-input tabular-nums" />
            </div>
          </div>

          <div className="ui-subcard p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.tou_rates.enabled}
                  onChange={(e) => setDraft({ ...draft, tou_rates: { ...draft.tou_rates, enabled: e.target.checked } })}
                />
                Enable Time-of-Use (Peak / Off-Peak) Pricing
                <InfoTooltip
                  align="left"
                  title="Time-of-Use Plans"
                  text="Turn on if your power company charges cheaper overnight/weekend rates and higher late-afternoon rates."
                />
              </label>
              {draft.tou_rates.enabled && (
                <label className="flex items-center gap-2 text-zinc-500 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.tou_rates.weekends_off_peak}
                    onChange={(e) => setDraft({ ...draft, tou_rates: { ...draft.tou_rates, weekends_off_peak: e.target.checked } })}
                  />
                  Weekends All Off-Peak
                </label>
              )}
            </div>
            {draft.tou_rates.enabled && (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {(
                  [
                    ['Off-Peak', 'off_peak_rate', 0.001],
                    ['Mid-Peak', 'mid_peak_rate', 0.001],
                    ['On-Peak', 'on_peak_rate', 0.001],
                    ['Mid Start', 'mid_peak_start_hour', 1],
                    ['Mid End', 'mid_peak_end_hour', 1],
                    ['Peak Start', 'on_peak_start_hour', 1],
                    ['Peak End', 'on_peak_end_hour', 1],
                  ] as const
                ).map(([lbl, key, step]) => (
                  <div key={key}>
                    <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">{lbl}</label>
                    <input
                      type="number"
                      step={step}
                      value={draft.tou_rates[key] as number}
                      onChange={(e) => setDraft({ ...draft, tou_rates: { ...draft.tou_rates, [key]: Number(e.target.value) } })}
                      className="ui-input tabular-nums"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 5. Compact Expandable Notification Channels */}
        <div className="ui-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Mail className="w-4 h-4 text-sky-500" />
            Delivery Channels (Phone, Chat &amp; Email)
            <InfoTooltip
              align="left"
              title="Clean Channel Setup"
              text="Enable only the apps you use. Click Configure on any channel to enter its settings."
            />
          </div>

          <div className="space-y-2.5">
            {(
              [
                ['ntfy', 'ntfy Phone Push (Free & Easiest)', 'Install the free ntfy phone app, subscribe to a private topic name, and enter it here.', draft.webhooks.ntfy.enabled],
                ['smtp', 'Email (SMTP — Alerts & HTML Reports)', 'Works with Gmail App Passwords, Outlook, or any SMTP server.', draft.webhooks.smtp.enabled],
                ['discord', 'Discord Webhook', 'Paste a Discord Channel Webhook URL.', draft.webhooks.discord.enabled],
                ['telegram', 'Telegram Bot', 'Create a bot with @BotFather and enter Bot Token + Chat ID.', draft.webhooks.telegram.enabled],
                ['pushover', 'Pushover Emergency Push', 'Supports loud alerts that bypass Do Not Disturb.', draft.webhooks.pushover.enabled],
              ] as Array<[ChannelKey, string, string, boolean]>
            ).map(([ch, title, tip, enabled]) => {
              const expanded = openChannel === ch || enabled;
              return (
                <div
                  key={ch}
                  className={`rounded-xl border p-4 transition ${
                    enabled ? 'border-emerald-500/40 bg-emerald-500/[0.05]' : 'ui-subcard'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 font-bold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          if (checked) setOpenChannel(ch);
                          setDraft({
                            ...draft,
                            webhooks: {
                              ...draft.webhooks,
                              [ch]: { ...draft.webhooks[ch], enabled: checked },
                            },
                          });
                        }}
                      />
                      {title}
                      <InfoTooltip title={title} text={tip} />
                    </label>
                    <div className="flex items-center gap-2">
                      {enabled && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold">
                          Active
                        </span>
                      )}
                      {!enabled && (
                        <button
                          type="button"
                          onClick={() => setOpenChannel(openChannel === ch ? null : ch)}
                          className="text-sky-500 hover:underline font-semibold text-[11px]"
                        >
                          {openChannel === ch ? 'Hide' : 'Configure'}
                        </button>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 pt-3 border-t border-zinc-200 dark:border-white/[0.07]">
                      {ch === 'ntfy' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <input placeholder="Server URL (https://ntfy.sh)" value={draft.webhooks.ntfy.url} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, ntfy: { ...draft.webhooks.ntfy, url: e.target.value } } })} className="ui-input" />
                          <input placeholder="Private topic name (e.g., my-pump-9283)" value={draft.webhooks.ntfy.topic} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, ntfy: { ...draft.webhooks.ntfy, topic: e.target.value } } })} className="ui-input" />
                          <input placeholder="Access Token (optional)" type="password" value={draft.webhooks.ntfy.token} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, ntfy: { ...draft.webhooks.ntfy, token: e.target.value } } })} className="ui-input" />
                        </div>
                      )}
                      {ch === 'discord' && (
                        <input placeholder="https://discord.com/api/webhooks/..." value={draft.webhooks.discord.webhookUrl} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, discord: { ...draft.webhooks.discord, webhookUrl: e.target.value } } })} className="ui-input" />
                      )}
                      {ch === 'telegram' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input placeholder="Bot Token" value={draft.webhooks.telegram.botToken} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, telegram: { ...draft.webhooks.telegram, botToken: e.target.value } } })} className="ui-input" />
                          <input placeholder="Chat ID" value={draft.webhooks.telegram.chatId} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, telegram: { ...draft.webhooks.telegram, chatId: e.target.value } } })} className="ui-input" />
                        </div>
                      )}
                      {ch === 'pushover' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input placeholder="App API Token" value={draft.webhooks.pushover.appToken} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, pushover: { ...draft.webhooks.pushover, appToken: e.target.value } } })} className="ui-input" />
                          <input placeholder="User Key" value={draft.webhooks.pushover.userKey} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, pushover: { ...draft.webhooks.pushover, userKey: e.target.value } } })} className="ui-input" />
                        </div>
                      )}
                      {ch === 'smtp' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <input placeholder="SMTP Host (e.g., smtp.gmail.com)" value={draft.webhooks.smtp.host} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, host: e.target.value } } })} className="ui-input" />
                          <input placeholder="Port (587)" type="number" value={draft.webhooks.smtp.port} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, port: Number(e.target.value) } } })} className="ui-input tabular-nums" />
                          <input placeholder="Recipients (a@x.com, b@y.com)" value={draft.webhooks.smtp.to} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, to: e.target.value } } })} className="ui-input" />
                          <input placeholder="SMTP Username" value={draft.webhooks.smtp.user} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, user: e.target.value } } })} className="ui-input" />
                          <input placeholder="SMTP Password / App Password" type="password" value={draft.webhooks.smtp.pass} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, pass: e.target.value } } })} className="ui-input" />
                          <input placeholder="From address" value={draft.webhooks.smtp.from} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, from: e.target.value } } })} className="ui-input" />
                          <label className="sm:col-span-3 flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                            <input type="checkbox" checked={Boolean(draft.webhooks.smtp.secure)} onChange={(e) => setDraft({ ...draft, webhooks: { ...draft.webhooks, smtp: { ...draft.webhooks.smtp, secure: e.target.checked } } })} className="accent-sky-500" />
                            Use implicit TLS / SSL (usually port 465; leave unchecked for STARTTLS on port 587)
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs shadow-sm shadow-sky-500/20"
            >
              <Save className="w-4 h-4" /> Save All Settings
            </button>
            <button
              type="button"
              onClick={sendTest}
              className="ui-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
            >
              <Send className="w-4 h-4 text-sky-500" /> Send Test Notification
            </button>
          </div>
        </div>
      </form>

      {/* Account Security */}
      <form onSubmit={handlePasswordChange} className="ui-card p-5 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold">
            <ShieldAlert className="w-4 h-4 text-sky-500" />
            Account Security — Change Admin Password
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input
            type="password"
            required
            placeholder="Current Password"
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
            className="ui-input"
          />
          <input
            type="password"
            required
            minLength={10}
            placeholder="New Password (min 10 chars)"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            className="ui-input"
          />
          <button
            type="submit"
            className="ui-btn-secondary px-4 py-2 font-semibold"
          >
            Update Password
          </button>
        </div>
        {pwMsg && <p className="text-sky-600 dark:text-sky-400 font-medium">{pwMsg}</p>}
      </form>
    </div>
  );
}
