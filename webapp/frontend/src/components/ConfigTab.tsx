import React, { useEffect, useState } from 'react';
import {
  BellRing,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  KeyRound,
  Radio,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Wrench,
} from 'lucide-react';
import { api, type DeviceInfo } from '../api';
import { getBrowserTimezone, ianaToPosixTz } from '../timezone';
import { FieldLabel, InfoTooltip } from './InfoTooltip';
import { TimezoneAutocomplete } from './TimezoneAutocomplete';

interface Props {
  device: DeviceInfo;
  onRefresh: () => void;
  onRequestRemove: () => void;
}

interface SchedSlot {
  enabled: boolean;
  time: string;
  mask: number;
  turnOn: boolean;
}

const DAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function parseSchedules(raw: string): SchedSlot[] {
  const parts = (raw || '').split(';');
  const defaults: SchedSlot[] = [
    { enabled: false, time: '06:00', mask: 127, turnOn: true },
    { enabled: false, time: '22:00', mask: 127, turnOn: false },
    { enabled: false, time: '00:00', mask: 127, turnOn: true },
    { enabled: false, time: '00:00', mask: 127, turnOn: false },
  ];
  return defaults.map((def, i) => {
    const m = (parts[i] || '').match(/^(\d+),(\d+):(\d+),(\d+),(\d+)$/);
    if (!m) return def;
    const hh = String(Math.min(23, Math.max(0, Number(m[2])))).padStart(2, '0');
    const mm = String(Math.min(59, Math.max(0, Number(m[3])))).padStart(2, '0');
    return {
      enabled: Number(m[1]) === 1,
      time: `${hh}:${mm}`,
      mask: Number(m[4]) & 127,
      turnOn: Number(m[5]) === 1,
    };
  });
}

function serializeSchedules(slots: SchedSlot[]): string {
  return slots
    .map((s) => `${s.enabled ? 1 : 0},${s.time || '00:00'},${s.mask},${s.turnOn ? 1 : 0}`)
    .join(';');
}

export function ConfigTab({ device, onRefresh, onRequestRemove }: Props) {
  const cfg = device.config || {};
  const [form, setForm] = useState({
    start_threshold_w: Number(cfg.start_threshold_w ?? 50),
    start_debounce_ms: Number(cfg.start_debounce_ms ?? 2000),
    stop_threshold_w: Number(cfg.stop_threshold_w ?? 15),
    stop_debounce_ms: Number(cfg.stop_debounce_ms ?? 2000),
    max_run_minutes: Number(cfg.max_run_minutes ?? 10),
    lockout_mode: String(cfg.lockout_mode ?? 'MANUAL_RESET'),
    cooldown_minutes: Number(cfg.cooldown_minutes ?? 30),
    max_amps: Number(cfg.max_amps ?? 13.5),
    overcurrent_ms: Number(cfg.overcurrent_ms ?? 3000),
    dry_run_min_watts: Number(cfg.dry_run_min_watts ?? 0),
    relay_boot_policy: String(cfg.relay_boot_policy ?? 'ALWAYS_ON'),
    button_single_tap_enabled: Boolean(cfg.button_single_tap_enabled ?? false),
    timezone_posix: String(cfg.timezone_posix ?? 'MST7MDT,M3.2.0,M11.1.0'),
    direct_alert_enabled: Boolean(cfg.direct_alert_enabled ?? false),
    direct_alert_url: String(cfg.direct_alert_url ?? ''),
    mqtt_enabled: Boolean(cfg.mqtt_enabled ?? false),
    mqtt_host: String(cfg.mqtt_host ?? ''),
    mqtt_port: Number(cfg.mqtt_port ?? 1883),
    mqtt_user: String(cfg.mqtt_user ?? ''),
    mqtt_password: '',
    mqtt_prefix: String(cfg.mqtt_prefix ?? 'smartpump'),
    mqtt_ha_discovery: Boolean(cfg.mqtt_ha_discovery ?? true),
    schedules: String(
      cfg.schedules ?? '0,06:00,127,1;0,22:00,127,0;0,00:00,127,1;0,00:00,127,0'
    ),
  });

  const [slots, setSlots] = useState<SchedSlot[]>(() => parseSchedules(form.schedules));
  const [baseForm, setBaseForm] = useState<Record<string, unknown>>(() => ({ ...form }));
  const [cal, setCal] = useState({
    voltage_cal: Number(cfg.voltage_cal ?? 1.0),
    current_cal: Number(cfg.current_cal ?? 1.0),
    power_cal: Number(cfg.power_cal ?? 1.0),
  });

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [selectedIana, setSelectedIana] = useState('');
  const [msg, setMsg] = useState('');
  const [rotatedKey, setRotatedKey] = useState('');
  const [migUrl, setMigUrl] = useState('');
  const [migKey, setMigKey] = useState('');

  useEffect(() => {
    const c = device.config || {};
    const schedStr = String(
      c.schedules ?? '0,06:00,127,1;0,22:00,127,0;0,00:00,127,1;0,00:00,127,0'
    );
    const nextForm = {
      start_threshold_w: Number(c.start_threshold_w ?? 50),
      start_debounce_ms: Number(c.start_debounce_ms ?? 2000),
      stop_threshold_w: Number(c.stop_threshold_w ?? 15),
      stop_debounce_ms: Number(c.stop_debounce_ms ?? 2000),
      max_run_minutes: Number(c.max_run_minutes ?? 10),
      lockout_mode: String(c.lockout_mode ?? 'MANUAL_RESET'),
      cooldown_minutes: Number(c.cooldown_minutes ?? 30),
      max_amps: Number(c.max_amps ?? 13.5),
      overcurrent_ms: Number(c.overcurrent_ms ?? 3000),
      dry_run_min_watts: Number(c.dry_run_min_watts ?? 0),
      relay_boot_policy: String(c.relay_boot_policy ?? 'ALWAYS_ON'),
      button_single_tap_enabled: Boolean(c.button_single_tap_enabled ?? false),
      timezone_posix: String(c.timezone_posix ?? 'MST7MDT,M3.2.0,M11.1.0'),
      direct_alert_enabled: Boolean(c.direct_alert_enabled ?? false),
      direct_alert_url: String(c.direct_alert_url ?? ''),
      mqtt_enabled: Boolean(c.mqtt_enabled ?? false),
      mqtt_host: String(c.mqtt_host ?? ''),
      mqtt_port: Number(c.mqtt_port ?? 1883),
      mqtt_user: String(c.mqtt_user ?? ''),
      mqtt_password: '',
      mqtt_prefix: String(c.mqtt_prefix ?? 'smartpump'),
      mqtt_ha_discovery: Boolean(c.mqtt_ha_discovery ?? true),
      schedules: schedStr,
    };
    setForm(nextForm);
    setBaseForm({ ...nextForm });
    setSlots(parseSchedules(schedStr));
    setCal({
      voltage_cal: Number(c.voltage_cal ?? 1.0),
      current_cal: Number(c.current_cal ?? 1.0),
      power_cal: Number(c.power_cal ?? 1.0),
    });
  }, [device.id]);

  const updateSlot = (idx: number, patch: Partial<SchedSlot>) => {
    const next = slots.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setSlots(next);
    setForm((f) => ({ ...f, schedules: serializeSchedules(next) }));
  };

  const toggleSlotDay = (idx: number, bit: number) => {
    updateSlot(idx, { mask: slots[idx].mask ^ (1 << bit) });
  };

  const matchBrowserTz = () => {
    const iana = getBrowserTimezone();
    const posix = ianaToPosixTz(iana || 'UTC');
    setSelectedIana(iana);
    setForm((f) => ({ ...f, timezone_posix: posix }));
    setMsg(`Matched your computer timezone (${iana || 'Local'}) → ${posix}. Click Save Settings to apply.`);
  };

  const pushConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      const candidate: Record<string, unknown> = {
        ...form,
        schedules: serializeSchedules(slots),
      };
      const changed: Array<[string, unknown]> = [];
      for (const [k, v] of Object.entries(candidate)) {
        if (k === 'mqtt_password') {
          if (typeof v === 'string' && v.length > 0) changed.push([k, v]);
        } else if (v !== baseForm[k]) {
          changed.push([k, v]);
        }
      }
      if (changed.length === 0) {
        setMsg('No configuration changes to save.');
        return;
      }

      const encoder = new TextEncoder();
      const chunks: Array<Record<string, unknown>> = [];
      let current: Record<string, unknown> = {};
      for (const [k, v] of changed) {
        const next = { ...current, [k]: v };
        if (
          Object.keys(current).length > 0 &&
          encoder.encode(JSON.stringify(next)).length > 200
        ) {
          chunks.push(current);
          current = { [k]: v };
        } else {
          current = next;
        }
      }
      if (Object.keys(current).length > 0) {
        chunks.push(current);
      }

      for (const chunk of chunks) {
        if (encoder.encode(JSON.stringify(chunk)).length > 220) {
          setMsg('A single setting value is too long (must stay under 220 bytes).');
          return;
        }
        await api.sendCommand(device.id, 'UPDATE_CONFIG', chunk);
      }
      setBaseForm({ ...candidate, mqtt_password: '' });
      setForm((f) => ({ ...f, mqtt_password: '' }));
      setMsg(
        `Settings queued (${chunks.length} update packet${chunks.length > 1 ? 's' : ''}) for ${device.name} — saved permanently on next check-in.`
      );
      onRefresh();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to send settings');
    }
  };

  const pushCal = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await api.sendCommand(device.id, 'UPDATE_CALIBRATION', cal);
      setMsg('Power meter calibration sent — applies on next check-in.');
      onRefresh();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to send calibration');
    }
  };

  const sendReboot = async () => {
    if (!confirm(`Restart ${device.name} cleanly? Energy totals are saved before reboot.`)) return;
    setMsg('');
    try {
      await api.sendCommand(device.id, 'REBOOT', {});
      setMsg(`Clean restart queued for ${device.name}.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to queue reboot');
    }
  };

  const rotateKey = async () => {
    if (!confirm(`Generate a new API key for ${device.name}? You will need to re-pair or paste the key.`)) return;
    setMsg('');
    try {
      const res = await api.rotateDeviceKey(device.id);
      setRotatedKey(res.api_key);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to rotate API key');
    }
  };

  const migrateServer = async (unpair: boolean) => {
    setMsg('');
    try {
      if (unpair) {
        if (!confirm(`Disconnect ${device.name} from this server remotely? The plug stays working in standalone mode.`)) return;
        await api.migrateDeviceServer(device.id, { unpair: true });
        setMsg(`Queued remote disconnect for ${device.name} — applies on next check-in.`);
        return;
      }
      if (!migUrl.trim() || !migKey.trim()) {
        setMsg('Enter both the new Server URL and the device API key from the new server.');
        return;
      }
      if (!confirm(`Switch ${device.name} remotely to ${migUrl.trim()}?`)) return;
      await api.migrateDeviceServer(device.id, {
        backend_url: migUrl.trim(),
        api_key: migKey.trim(),
      });
      setMsg(`Remote server switch queued! ${device.name} will move to ${migUrl.trim()} on its next check-in.`);
      setMigUrl('');
      setMigKey('');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to queue migration');
    }
  };

  return (
    <div className="space-y-5">
      {msg && (
        <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-3 text-xs text-sky-700 dark:text-sky-300">
          {msg}
        </div>
      )}

      <form onSubmit={pushConfig} className="space-y-5">
        {/* 1. Pump Safety & Automatic Shutoff */}
        <div className="ui-card p-6 space-y-5">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              Pump Safety &amp; Automatic Shutoff
              <InfoTooltip
                align="left"
                title="Built-In Hardware Safety"
                text="Runs directly inside the smart plug — protects your pump from burnout even if Wi-Fi or internet goes down."
              />
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Define how the plug detects your pump running and when it cuts power to protect the motor.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <FieldLabel
                label="Pump Start Power (Watts)"
                tip="Power level that tells the plug your pump turned ON (default 50 W)."
              />
              <input
                type="number"
                step={1}
                min={1}
                value={form.start_threshold_w}
                onChange={(e) => setForm({ ...form, start_threshold_w: Number(e.target.value) })}
                className="ui-input tabular-nums"
              />
            </div>

            <div>
              <FieldLabel
                label="Pump Stop Power (Watts)"
                tip="When power drops below this wattage, the cycle finishes (default 15 W)."
              />
              <input
                type="number"
                step={1}
                min={0}
                value={form.stop_threshold_w}
                onChange={(e) => setForm({ ...form, stop_threshold_w: Number(e.target.value) })}
                className="ui-input tabular-nums"
              />
            </div>

            <div>
              <FieldLabel
                label="Max Run Time Before Shutoff (min)"
                tip="Cuts power automatically if the pump runs longer than this (e.g. stuck float switch). 0 = disabled."
              />
              <input
                type="number"
                step={0.5}
                min={0}
                value={form.max_run_minutes}
                onChange={(e) => setForm({ ...form, max_run_minutes: Number(e.target.value) })}
                className="ui-input tabular-nums"
              />
            </div>

            <div>
              <FieldLabel
                label="Overload Limit (Amps)"
                tip="Cuts power if electrical amps exceed this limit (SONOFF S31 max is 15 A; 13.5 A recommended)."
              />
              <input
                type="number"
                step={0.1}
                min={1}
                max={15}
                value={form.max_amps}
                onChange={(e) => setForm({ ...form, max_amps: Number(e.target.value) })}
                className="ui-input tabular-nums"
              />
            </div>

            <div>
              <FieldLabel
                label="After a Safety Shutoff"
                tip="Stay OFF until you inspect & reset (safest), or automatically retry after a cooldown."
              />
              <select
                value={form.lockout_mode}
                onChange={(e) => setForm({ ...form, lockout_mode: e.target.value })}
                className="ui-input"
              >
                <option value="MANUAL_RESET">Stay OFF until I reset it (Safest)</option>
                <option value="AUTO_COOLDOWN">Wait, then turn back ON automatically</option>
              </select>
            </div>

            <div>
              <FieldLabel
                label="Cooldown Wait (Minutes)"
                tip="Only used when Auto-retry is chosen above."
              />
              <input
                type="number"
                step={1}
                min={1}
                disabled={form.lockout_mode !== 'AUTO_COOLDOWN'}
                value={form.cooldown_minutes}
                onChange={(e) => setForm({ ...form, cooldown_minutes: Number(e.target.value) })}
                className="ui-input tabular-nums disabled:opacity-45"
              />
            </div>

            <div>
              <FieldLabel
                label="Dry-Run Low-Load Alert (Watts)"
                tip="Optional: alerts if the pump draws unusually low power (pumping air). Leave 0 to disable."
              />
              <input
                type="number"
                step={1}
                min={0}
                value={form.dry_run_min_watts}
                onChange={(e) => setForm({ ...form, dry_run_min_watts: Number(e.target.value) })}
                className="ui-input tabular-nums"
              />
            </div>

            <div>
              <FieldLabel
                label="After a Power Outage"
                tip="What the outlet does when power returns. 'Turn ON automatically' keeps pumps protected."
              />
              <select
                value={form.relay_boot_policy}
                onChange={(e) => setForm({ ...form, relay_boot_policy: e.target.value })}
                className="ui-input"
              >
                <option value="ALWAYS_ON">Turn outlet ON automatically (Best for pumps)</option>
                <option value="RESTORE_LAST">Restore previous ON/OFF state</option>
                <option value="ALWAYS_OFF">Keep outlet OFF until turned on</option>
              </select>
            </div>

            <div>
              <FieldLabel
                label="Physical Side Button on Plug"
                tip="Requiring a 3-second hold prevents kids or pets from accidentally switching off your pump."
              />
              <select
                value={String(form.button_single_tap_enabled)}
                onChange={(e) =>
                  setForm({ ...form, button_single_tap_enabled: e.target.value === 'true' })
                }
                className="ui-input"
              >
                <option value="false">Require 3-sec hold (Safer)</option>
                <option value="true">Single tap toggles power</option>
              </select>
            </div>
          </div>
        </div>

        {/* 2. Offline Daily Schedules */}
        <div className="ui-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold">
            <CalendarClock className="w-4 h-4 text-sky-500" />
            Daily Automatic Schedules (Works Offline)
            <InfoTooltip
              align="left"
              title="Built-In Daily Schedules"
              text="Up to 4 recurring ON/OFF rules stored directly inside the plug using its local clock."
            />
          </div>

          <div className="space-y-2">
            {slots.map((slot, idx) => (
              <div
                key={idx}
                className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3 transition ${
                  slot.enabled
                    ? 'border-sky-500/40 bg-sky-500/[0.06]'
                    : 'ui-subcard opacity-75'
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={slot.enabled}
                      onChange={(e) => updateSlot(idx, { enabled: e.target.checked })}
                    />
                    Rule #{idx + 1}
                  </label>
                  <input
                    type="time"
                    value={slot.time}
                    onChange={(e) => updateSlot(idx, { time: e.target.value })}
                    className="ui-input !w-32 tabular-nums"
                  />
                  <select
                    value={slot.turnOn ? '1' : '0'}
                    onChange={(e) => updateSlot(idx, { turnOn: e.target.value === '1' })}
                    className="ui-input !w-36"
                  >
                    <option value="1">Turn Outlet ON</option>
                    <option value="0">Turn Outlet OFF</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {DAY_LABELS.map((dayLbl, bit) => {
                    const active = (slot.mask & (1 << bit)) !== 0;
                    return (
                      <button
                        key={dayLbl}
                        type="button"
                        onClick={() => toggleSlotDay(idx, bit)}
                        className={`w-8 h-7 rounded-lg text-[11px] font-semibold transition ${
                          active
                            ? 'bg-sky-500 text-white'
                            : 'bg-zinc-200/70 dark:bg-white/[0.06] text-zinc-500 dark:text-zinc-400 hover:bg-zinc-300 dark:hover:bg-white/[0.12]'
                        }`}
                      >
                        {dayLbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 3. Direct Phone Alerts & Home Assistant */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="ui-card p-6 space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold">
              <BellRing className="w-4 h-4 text-amber-500" />
              Direct-to-Phone Alerts (No Server Needed)
              <InfoTooltip
                align="left"
                title="Backup Push Alerts from the Plug"
                text="Sends emergency alerts straight from the plug to the free ntfy phone app even if your PC/server is turned off."
              />
            </div>
            <div className="space-y-3">
              <div>
                <FieldLabel label="Direct Phone Alerts" tip="Turn on for standalone phone alerts." />
                <select
                  value={String(form.direct_alert_enabled)}
                  onChange={(e) =>
                    setForm({ ...form, direct_alert_enabled: e.target.value === 'true' })
                  }
                  className="ui-input"
                >
                  <option value="false">Off</option>
                  <option value="true">On — Send directly from plug</option>
                </select>
              </div>
              {form.direct_alert_enabled && (
                <div>
                  <FieldLabel
                    label="ntfy Topic URL"
                    tip="Plain http://ntfy.sh/your-secret-topic is fastest and uses the least memory on SONOFF S31."
                  />
                  <input
                    placeholder="http://ntfy.sh/my-home-pump-alerts"
                    value={form.direct_alert_url}
                    onChange={(e) => setForm({ ...form, direct_alert_url: e.target.value })}
                    className="ui-input font-mono"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="ui-card p-6 space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Radio className="w-4 h-4 text-violet-500" />
              Home Assistant (MQTT)
              <InfoTooltip
                align="left"
                title="Smart Home Integration"
                text="Optional local MQTT integration with Home Assistant Auto-Discovery. Uses 0 bytes of plug RAM when Off."
              />
            </div>
            <div className="space-y-3">
              <div>
                <FieldLabel label="MQTT Connection" tip="Enable only if you run an MQTT broker." />
                <select
                  value={String(form.mqtt_enabled)}
                  onChange={(e) => setForm({ ...form, mqtt_enabled: e.target.value === 'true' })}
                  className="ui-input"
                >
                  <option value="false">Off</option>
                  <option value="true">On — Connect to Broker</option>
                </select>
              </div>
              {form.mqtt_enabled && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <FieldLabel label="Broker IP / Address" tip="e.g., 192.168.1.50" />
                    <input
                      placeholder="192.168.1.50"
                      value={form.mqtt_host}
                      onChange={(e) => setForm({ ...form, mqtt_host: e.target.value })}
                      className="ui-input font-mono"
                    />
                  </div>
                  <div>
                    <FieldLabel label="Port" tip="Default is 1883." />
                    <input
                      type="number"
                      value={form.mqtt_port}
                      onChange={(e) => setForm({ ...form, mqtt_port: Number(e.target.value) })}
                      className="ui-input font-mono"
                    />
                  </div>
                  <div>
                    <FieldLabel label="Topic Prefix" tip="Default: smartpump" />
                    <input
                      value={form.mqtt_prefix}
                      onChange={(e) => setForm({ ...form, mqtt_prefix: e.target.value })}
                      className="ui-input font-mono"
                    />
                  </div>
                  <div>
                    <FieldLabel label="Broker Username" tip="Optional MQTT username." />
                    <input
                      value={form.mqtt_user}
                      onChange={(e) => setForm({ ...form, mqtt_user: e.target.value })}
                      placeholder="Optional"
                      className="ui-input font-mono"
                    />
                  </div>
                  <div>
                    <FieldLabel label="Broker Password" tip="Write-only; leave blank to keep existing." />
                    <input
                      type="password"
                      value={form.mqtt_password}
                      onChange={(e) => setForm({ ...form, mqtt_password: e.target.value })}
                      placeholder="Leave blank to keep"
                      className="ui-input font-mono"
                    />
                  </div>
                  <div className="col-span-2 flex items-center gap-2 pt-1">
                    <input
                      id="mqtt_ha_discovery"
                      type="checkbox"
                      checked={form.mqtt_ha_discovery}
                      onChange={(e) => setForm({ ...form, mqtt_ha_discovery: e.target.checked })}
                      className="accent-sky-500"
                    />
                    <label htmlFor="mqtt_ha_discovery" className="text-xs text-zinc-700 dark:text-zinc-300">
                      Publish Home Assistant Auto-Discovery entities
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 4. Plug Clock & Local Timezone */}
        <div className="ui-card p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Clock className="w-4 h-4 text-sky-500" />
              Plug Local Clock &amp; Timezone
              <InfoTooltip
                align="left"
                title="Local Timezone"
                text="Keeps daily energy resets at local midnight, schedules on time, and Daylight Saving automatic."
              />
            </div>
            <button
              type="button"
              onClick={matchBrowserTz}
              className="text-xs font-semibold text-sky-600 dark:text-sky-400 hover:underline"
            >
              Match My Computer Timezone
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <FieldLabel label="Search City / Region (IANA)" tip="Type any city or region to fill the automatic daylight-saving rule." />
              <TimezoneAutocomplete
                value={selectedIana}
                onChange={(tz) => {
                  setSelectedIana(tz);
                  if (tz.includes('/') || tz === 'UTC') {
                    setForm((f) => ({ ...f, timezone_posix: ianaToPosixTz(tz) }));
                  }
                }}
              />
            </div>
            <div>
              <FieldLabel label="Timezone Rule (POSIX TZ)" tip="Standard automatic DST string sent directly to the plug." />
              <input
                value={form.timezone_posix}
                onChange={(e) => setForm({ ...form, timezone_posix: e.target.value })}
                className="ui-input font-mono"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Changes persist atomically in the plug&apos;s internal flash memory.
          </p>
          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs shadow-sm shadow-sky-500/20"
          >
            <Save className="w-4 h-4" /> Save Settings to Plug
          </button>
        </div>
      </form>

      {/* 5. Collapsible Advanced, Calibration & Remote Server Switch */}
      <div className="ui-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-zinc-50 dark:hover:bg-white/[0.02] transition"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            <Wrench className="w-4 h-4 text-zinc-400" />
            Advanced: Debounce, Meter Calibration, Restart &amp; Cloud Migration
          </div>
          {showAdvanced ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {showAdvanced && (
          <div className="px-6 pb-6 pt-4 border-t border-zinc-200 dark:border-white/[0.07] space-y-6">
            {/* Debounce Timing */}
            <div className="space-y-3">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Detection Delays (saved with Settings button above)
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <FieldLabel label="Start Delay (ms)" tip="Prevents brief electrical spikes from logging a cycle." />
                  <input
                    type="number"
                    step={100}
                    min={0}
                    value={form.start_debounce_ms}
                    onChange={(e) => setForm({ ...form, start_debounce_ms: Number(e.target.value) })}
                    className="ui-input tabular-nums"
                  />
                </div>
                <div>
                  <FieldLabel label="Stop Delay (ms)" tip="Confirms pump has fully stopped before closing a cycle." />
                  <input
                    type="number"
                    step={100}
                    min={0}
                    value={form.stop_debounce_ms}
                    onChange={(e) => setForm({ ...form, stop_debounce_ms: Number(e.target.value) })}
                    className="ui-input tabular-nums"
                  />
                </div>
                <div>
                  <FieldLabel label="Overload Grace (ms)" tip="Allows brief motor startup inrush (default 3000 ms)." />
                  <input
                    type="number"
                    step={100}
                    min={100}
                    value={form.overcurrent_ms}
                    onChange={(e) => setForm({ ...form, overcurrent_ms: Number(e.target.value) })}
                    className="ui-input tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Calibration */}
            <form
              onSubmit={pushCal}
              className="pt-4 border-t border-zinc-200 dark:border-white/[0.07] space-y-3"
            >
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Power Meter Calibration
                <InfoTooltip
                  align="left"
                  title="Accuracy Fine-Tuning"
                  text="Leave at 1.000 unless matching against a reference Kill-A-Watt or multimeter."
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {(
                  [
                    ['Voltage Multiplier', 'voltage_cal'],
                    ['Current Multiplier', 'current_cal'],
                    ['Power Multiplier', 'power_cal'],
                  ] as const
                ).map(([lbl, k]) => (
                  <div key={k}>
                    <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">{lbl}</label>
                    <input
                      type="number"
                      step="0.001"
                      min="0.1"
                      max="10"
                      value={cal[k]}
                      onChange={(e) => setCal({ ...cal, [k]: Number(e.target.value) })}
                      className="ui-input font-mono tabular-nums"
                    />
                  </div>
                ))}
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs"
              >
                <Save className="w-3.5 h-3.5" /> Apply Calibration
              </button>
            </form>

            {/* Maintenance & Key */}
            <div className="pt-4 border-t border-zinc-200 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-bold">Restart &amp; Security</div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Restart the plug cleanly or rotate its API credential.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={sendReboot}
                  className="ui-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Clean Restart
                </button>
                <button
                  type="button"
                  onClick={rotateKey}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-xs font-semibold text-amber-700 dark:text-amber-300 border border-amber-500/35"
                >
                  <KeyRound className="w-3.5 h-3.5" /> Rotate API Key
                </button>
              </div>
              {rotatedKey && (
                <div className="w-full rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-3 font-mono text-xs text-emerald-700 dark:text-emerald-300">
                  New API Key (shown once): <strong>{rotatedKey}</strong>
                </div>
              )}
            </div>

            {/* Remote Server Migration (Local <-> Cloud) */}
            <div className="pt-4 border-t border-zinc-200 dark:border-white/[0.07] space-y-3">
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Remote Server Switch (Local ↔ Cloud)
                <InfoTooltip
                  align="left"
                  title="Migrate Without Touching Hardware"
                  text="Move this plug from your home PC to a Cloud server (e.g., https://api.yourbrand.com) remotely on its next heartbeat."
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  value={migUrl}
                  onChange={(e) => setMigUrl(e.target.value)}
                  placeholder="New Server URL (e.g., https://api.yourbrand.com)"
                  className="ui-input font-mono"
                />
                <input
                  value={migKey}
                  onChange={(e) => setMigKey(e.target.value)}
                  placeholder="Device API Key on new server"
                  type="password"
                  className="ui-input font-mono"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => migrateServer(false)}
                  className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs"
                >
                  Switch Server Remotely
                </button>
                <button
                  type="button"
                  onClick={() => migrateServer(true)}
                  className="ui-btn-secondary px-4 py-2 text-xs"
                >
                  Disconnect Plug (Standalone)
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 6. Danger Zone — Remove Device */}
      <div className="ui-card border-red-500/25 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-bold text-red-600 dark:text-red-400">Remove Smart Plug</div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Deletes <strong>{device.name}</strong> and its stored server history from this Web App. Your physical plug keeps running safely on its own.
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestRemove}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/15 hover:bg-red-500 hover:text-white text-red-600 dark:text-red-400 border border-red-500/35 text-xs font-semibold transition"
        >
          <Trash2 className="w-3.5 h-3.5" /> Remove Plug
        </button>
      </div>
    </div>
  );
}
