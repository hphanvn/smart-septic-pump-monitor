export interface DiscoveredPlug {
  ip: string;
  device_id: string;
  device_name: string;
  board: string;
  firmware_version: string;
  rssi_dbm: number | null;
  relay_on: boolean;
  pump_state: string;
  paired: boolean;
  backend_url: string;
  local_auth_required: boolean;
  already_in_app: boolean;
}

export interface ServerNetworkInfo {
  mode: 'cloud' | 'local';
  server_url: string;
  lan_urls: string[];
  lan_ips: string[];
  timezone?: string;
  timezone_posix?: string;
}

export interface PairingCodeResponse {
  ok: boolean;
  code: string;
  formatted_code: string;
  expires_at: number;
  expires_in_sec: number;
  server_url: string;
  mode: 'cloud' | 'local';
}

export interface DeviceInfo {
  id: string;
  name: string;
  board: string;
  firmwareVersion: string;
  lastSeen: number | null;
  onlineStatus: 'ONLINE' | 'OFFLINE' | 'SAFE_MODE' | string;
  lastPumpState: string;
  lastRelayOn: boolean;
  lastPowerW: number;
  lastVoltageV: number;
  lastCurrentA: number;
  lastPowerFactor: number;
  lastLifetimeKwh: number;
  lastDailyKwh: number;
  lastRssiDbm: number | null;
  lastFreeHeapBytes: number | null;
  lastQueuedSessions: number;
  lastCurrentRunSec?: number;
  lastDailyCycles?: number;
  lastDailyRuntimeSec?: number;
  lastTotalCycles?: number;
  config: Record<string, unknown>;
}

export interface PumpSession {
  id: number;
  deviceId: string;
  eventId: string;
  startEpoch: number;
  endEpoch: number;
  durationSec: number;
  energyWh: number;
  avgWatts: number;
  peakWatts: number;
  peakAmps: number;
  avgVoltage: number;
  stopReason: string;
}

export interface TelemetrySample {
  id: number;
  tsEpoch: number;
  voltageV: number;
  currentA: number;
  powerW: number;
  apparentVa: number;
  powerFactor: number;
  lifetimeKwh: number;
  pumpState: string;
  rssiDbm?: number | null;
  freeHeapBytes?: number | null;
}

export interface AnalyticsBucket {
  bucket_epoch: number;
  label: string;
  energy_kwh: number;
  cumulative_kwh: number;
  cost: number;
  runtime_min: number;
  cycle_count: number;
  avg_watts: number;
  peak_watts: number;
  anomaly: boolean;
}

export interface HourlyDistributionBucket {
  hour: string;
  energy_kwh: number;
  cycles: number;
  runtime_min: number;
}

export interface TouBreakdown {
  enabled: boolean;
  off_peak: { kwh: number; cost: number; rate: number };
  mid_peak: { kwh: number; cost: number; rate: number };
  on_peak: { kwh: number; cost: number; rate: number };
  total_kwh: number;
  total_cost: number;
  effective_rate: number;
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

export interface AnalyticsResponse {
  ok: boolean;
  granularity: string;
  timezone: string;
  rate_per_kwh: number;
  currency: string;
  summary: {
    total_kwh: number;
    total_cost: number;
    total_runtime_min: number;
    total_cycles: number;
    avg_cycles_per_bucket: number;
    avg_daily_kwh: number;
    projected_monthly_kwh: number;
    projected_monthly_cost: number;
  };
  series: AnalyticsBucket[];
  hourly_distribution: HourlyDistributionBucket[];
  tou_breakdown?: TouBreakdown;
}

export interface CommandItem {
  id: string;
  deviceId: string;
  type: string;
  payload: Record<string, unknown>;
  status: string;
  createdAt: number;
  ackedAt: number | null;
  resultMsg: string | null;
}

export interface AlertItem {
  id: number;
  deviceId: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | string;
  type: string;
  message: string;
  tsEpoch: number;
  acknowledged: boolean;
}

export interface OtaRelease {
  id: number;
  board: string;
  version: string;
  filename: string;
  md5: string;
  sha256: string;
  sizeBytes: number;
  notes: string;
  uploadedAt: number;
}

export interface ReportPreview {
  period: 'daily' | 'weekly' | 'monthly';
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
  devices: Array<{
    device_id: string;
    device_name: string;
    online_status: string;
    rssi_dbm: number | null;
    energy_kwh: number;
    delta_pct: number | null;
    cost: number;
    runtime_min: number;
    cycles: number;
    peak_watts: number;
    alerts_count: number;
  }>;
  text_body: string;
}

export interface GlobalSettings {
  electricity_rate_per_kwh: number;
  currency: string;
  timezone: string;
  offline_timeout_sec: number;
  webhooks: {
    ntfy: { enabled: boolean; url: string; topic: string; token: string };
    pushover: { enabled: boolean; appToken: string; userKey: string };
    discord: { enabled: boolean; webhookUrl: string };
    telegram: { enabled: boolean; botToken: string; chatId: string };
    smtp: {
      enabled: boolean;
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
      from: string;
      to: string;
    };
  };
  tou_rates: {
    enabled: boolean;
    off_peak_rate: number;
    mid_peak_rate: number;
    on_peak_rate: number;
    mid_peak_start_hour: number;
    mid_peak_end_hour: number;
    on_peak_start_hour: number;
    on_peak_end_hour: number;
    weekends_off_peak: boolean;
  };
  thresholds: {
    daily_kwh_budget: number;
    voltage_min_v: number;
    voltage_max_v: number;
    max_cycles_per_hour: number;
    inactivity_alert_hours: number;
    motor_drift_warn_pct: number;
    default_service_interval_hours: number;
    default_service_interval_cycles: number;
  };
  alert_subscriptions: {
    min_severity: 'INFO' | 'WARNING' | 'CRITICAL';
    enabled_types: {
      AUTO_SHUTOFF_MAX_TIME: boolean;
      OVERCURRENT: boolean;
      DRY_RUN: boolean;
      SAFE_MODE: boolean;
      BOOT_RECOVERY: boolean;
      DEVICE_OFFLINE: boolean;
      DEVICE_ONLINE: boolean;
      VOLTAGE_OUT_OF_RANGE: boolean;
      DAILY_BUDGET_EXCEEDED: boolean;
      CYCLE_ANOMALY: boolean;
      PUMP_INACTIVITY: boolean;
      MOTOR_WEAR_DRIFT: boolean;
      MAINTENANCE_DUE: boolean;
    };
  };
  reports: {
    daily: { enabled: boolean; hour_local: number; last_sent_key: string };
    weekly: { enabled: boolean; day_of_week: number; hour_local: number; last_sent_key: string };
    monthly: { enabled: boolean; day_of_month: number; hour_local: number; last_sent_key: string };
    channels: {
      ntfy: boolean;
      pushover: boolean;
      discord: boolean;
      telegram: boolean;
      smtp: boolean;
    };
  };
}

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof data?.error === 'string'
        ? data.error
        : `Request failed (HTTP ${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export const api = {
  me: () => req<{ ok: boolean; user: { username: string; role: string } }>('/auth/me'),
  login: (username: string, password: string) =>
    req<{ ok: boolean; user: { username: string; role: string } }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  changePassword: (current_password: string, new_password: string) =>
    req<{ ok: boolean }>('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),
  logout: () => req<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  listDevices: () => req<{ ok: boolean; devices: DeviceInfo[] }>('/devices'),
  createDevice: (id: string, name: string, board: string) =>
    req<{ ok: boolean; device: { id: string; name: string; board: string }; api_key: string }>(
      '/devices',
      { method: 'POST', body: JSON.stringify({ id, name, board }) }
    ),
  rotateDeviceKey: (id: string) =>
    req<{ ok: boolean; api_key: string }>(`/devices/${encodeURIComponent(id)}/rotate-key`, {
      method: 'POST',
    }),
  deleteDevice: (id: string) =>
    req<{ ok: boolean }>(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Effortless remote pairing (1-Click LAN discovery + Cloud 6-digit codes + Server migration)
  getServerPairInfo: () => req<{ ok: boolean } & ServerNetworkInfo>('/pair/server-info'),
  discoverLanPlugs: (deep = false) =>
    req<{ ok: boolean; plugs: DiscoveredPlug[]; server_info: ServerNetworkInfo }>(
      `/pair/discover${deep ? '?deep=1' : ''}`
    ),
  pairLanPlug: (payload: {
    ip: string;
    name?: string;
    local_password?: string;
    backend_url?: string;
  }) =>
    req<{
      ok: boolean;
      device: { id: string; name: string; board: string; firmwareVersion: string; ip: string };
      backend_url: string;
    }>('/pair/lan', { method: 'POST', body: JSON.stringify(payload) }),
  createPairingCode: (name?: string) =>
    req<PairingCodeResponse>('/pair/codes', {
      method: 'POST',
      body: JSON.stringify({ name: name || '' }),
    }),
  checkPairingCode: (code: string) =>
    req<{
      ok: boolean;
      code: string;
      status: 'pending' | 'claimed' | 'expired';
      claimed_device_id: string | null;
      expires_at: number;
    }>(`/pair/codes/${encodeURIComponent(code)}`),
  migrateDeviceServer: (
    id: string,
    payload: { backend_url?: string; api_key?: string; tls_mode?: string; unpair?: boolean }
  ) =>
    req<{ ok: boolean; command_id: string }>(`/devices/${encodeURIComponent(id)}/migrate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listTelemetry: (id: string, limit = 180) =>
    req<{ ok: boolean; samples: TelemetrySample[] }>(
      `/devices/${encodeURIComponent(id)}/telemetry?limit=${limit}`
    ),
  listSessions: (
    id: string,
    params: { from?: number; to?: number; stop_reason?: string; limit?: number } = {}
  ) => {
    const q = new URLSearchParams();
    if (params.from) q.set('from', String(params.from));
    if (params.to) q.set('to', String(params.to));
    if (params.stop_reason && params.stop_reason !== 'ALL') {
      q.set('stop_reason', params.stop_reason);
    }
    if (params.limit) q.set('limit', String(params.limit));
    return req<{ ok: boolean; sessions: PumpSession[] }>(
      `/devices/${encodeURIComponent(id)}/sessions?${q.toString()}`
    );
  },
  getAnalytics: (id: string, granularity: string, from?: number, to?: number) => {
    const q = new URLSearchParams({ granularity });
    if (from && from > 0) q.set('from', String(from));
    if (to && to > 0) q.set('to', String(to));
    return req<AnalyticsResponse>(
      `/devices/${encodeURIComponent(id)}/analytics?${q.toString()}`
    );
  },
  getHealth: (id: string) =>
    req<{ ok: boolean; health: DeviceHealthSummary }>(
      `/devices/${encodeURIComponent(id)}/health`
    ),
  updateMaintenance: (
    id: string,
    payload: {
      service_interval_hours?: number;
      service_interval_cycles?: number;
      service_notes?: string;
      reset_service?: boolean;
    }
  ) =>
    req<{ ok: boolean; health: DeviceHealthSummary }>(
      `/devices/${encodeURIComponent(id)}/maintenance`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  listCommands: (id: string) =>
    req<{ ok: boolean; commands: CommandItem[] }>(`/devices/${encodeURIComponent(id)}/commands`),
  sendCommand: (id: string, type: string, payload: Record<string, unknown> = {}) =>
    req<{ ok: boolean; id: string }>(`/devices/${encodeURIComponent(id)}/commands`, {
      method: 'POST',
      body: JSON.stringify({ type, payload }),
    }),

  listAlerts: (deviceId?: string) => {
    const q = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    return req<{ ok: boolean; alerts: AlertItem[] }>(`/alerts${q}`);
  },
  ackAlert: (alertId: number) =>
    req<{ ok: boolean }>(`/alerts/${alertId}/ack`, { method: 'POST' }),

  listOtaReleases: () => req<{ ok: boolean; releases: OtaRelease[] }>('/ota/releases'),
  uploadOtaRelease: (form: FormData) =>
    req<{ ok: boolean; release: OtaRelease }>('/ota/releases', { method: 'POST', body: form }),
  deleteOtaRelease: (id: number) =>
    req<{ ok: boolean }>(`/ota/releases/${id}`, { method: 'DELETE' }),
  deployOtaRelease: (id: number, device_ids: string[], base_url?: string) =>
    req<{
      ok: boolean;
      dispatched: Array<{ device_id: string; command_id: string }>;
      skipped: Array<{ device_id: string; reason: string }>;
    }>(`/ota/releases/${id}/deploy`, {
      method: 'POST',
      body: JSON.stringify({ device_ids, ...(base_url ? { base_url } : {}) }),
    }),

  getSettings: () => req<{ ok: boolean; settings: GlobalSettings }>('/settings'),
  saveSettings: (settings: GlobalSettings & { sync_devices?: boolean }) =>
    req<{
      ok: boolean;
      settings: GlobalSettings;
      synced_devices?: number;
      timezone_posix?: string;
    }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  testWebhook: () =>
    req<{ ok: boolean; results: Array<{ provider: string; ok: boolean; error?: string }> }>(
      '/settings/test-webhook',
      { method: 'POST' }
    ),
  previewReport: (period: 'daily' | 'weekly' | 'monthly') =>
    req<{ ok: boolean; report: ReportPreview }>(`/reports/preview?period=${period}`),
  sendReportNow: (period: 'daily' | 'weekly' | 'monthly') =>
    req<{
      ok: boolean;
      report: ReportPreview;
      results: Array<{ provider: string; ok: boolean; error?: string }>;
    }>('/reports/send', {
      method: 'POST',
      body: JSON.stringify({ period }),
    }),
};

export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to textarea copy for http:// LAN origins
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function safeFormatTime(
  epochSec: number,
  timezone = 'America/Edmonton',
  opts: Intl.DateTimeFormatOptions = { hour12: false }
): string {
  if (!epochSec) return 'Unsynced';
  try {
    return new Date(epochSec * 1000).toLocaleTimeString('en-CA', {
      timeZone: timezone || 'UTC',
      ...opts,
    });
  } catch {
    return new Date(epochSec * 1000).toISOString().slice(11, 19);
  }
}

export function formatLocalTime(epochSec: number, timezone = 'America/Edmonton'): string {
  if (!epochSec) return 'Unsynced';
  try {
    return new Date(epochSec * 1000).toLocaleString('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(epochSec * 1000).toISOString().replace('T', ' ').slice(0, 19);
  }
}
