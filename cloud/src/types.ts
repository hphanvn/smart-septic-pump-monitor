export interface CloudEnv {
  DB: D1Database;
  APP_NAME?: string;
  PUBLIC_BASE_URL?: string;
  ALLOWED_ORIGINS?: string;
  ALLOW_INSECURE_DEV_SECRET?: string;
  DEFAULT_OFFLINE_TIMEOUT_SEC?: string;
  SESSION_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export type ApplianceType = 'sump_pump' | 'freezer' | 'well_pump' | 'heat_tape' | 'general';

export interface DeviceProfile {
  appliance_type: ApplianceType;
  location: string;
  inactivity_warn_hours: number;
  short_cycle_limit_hr: number;
  safe_power_lock: boolean;
}

export const APPLIANCE_PRESETS: Record<ApplianceType, Omit<DeviceProfile, 'location'>> = {
  sump_pump: {
    appliance_type: 'sump_pump',
    inactivity_warn_hours: 0,
    short_cycle_limit_hr: 8,
    safe_power_lock: true,
  },
  freezer: {
    appliance_type: 'freezer',
    inactivity_warn_hours: 6,
    short_cycle_limit_hr: 6,
    safe_power_lock: true,
  },
  well_pump: {
    appliance_type: 'well_pump',
    inactivity_warn_hours: 48,
    short_cycle_limit_hr: 10,
    safe_power_lock: true,
  },
  heat_tape: {
    appliance_type: 'heat_tape',
    inactivity_warn_hours: 0,
    short_cycle_limit_hr: 8,
    safe_power_lock: true,
  },
  general: {
    appliance_type: 'general',
    inactivity_warn_hours: 0,
    short_cycle_limit_hr: 12,
    safe_power_lock: false,
  },
};

export function sanitizeApplianceType(val: unknown): ApplianceType {
  if (
    val === 'sump_pump' ||
    val === 'freezer' ||
    val === 'well_pump' ||
    val === 'heat_tape' ||
    val === 'general'
  ) {
    return val;
  }
  return 'sump_pump';
}

export function resolveDeviceProfile(
  profiles: Record<string, DeviceProfile> | undefined,
  deviceId: string
): DeviceProfile {
  const saved = profiles?.[deviceId];
  const type = sanitizeApplianceType(saved?.appliance_type);
  const preset = APPLIANCE_PRESETS[type];
  return {
    appliance_type: type,
    location: typeof saved?.location === 'string' ? saved.location.trim().slice(0, 48) : '',
    inactivity_warn_hours:
      typeof saved?.inactivity_warn_hours === 'number' &&
      Number.isFinite(saved.inactivity_warn_hours) &&
      saved.inactivity_warn_hours >= 0 &&
      saved.inactivity_warn_hours <= 720
        ? Math.round(saved.inactivity_warn_hours)
        : preset.inactivity_warn_hours,
    short_cycle_limit_hr:
      typeof saved?.short_cycle_limit_hr === 'number' &&
      Number.isFinite(saved.short_cycle_limit_hr) &&
      saved.short_cycle_limit_hr >= 0 &&
      saved.short_cycle_limit_hr <= 120
        ? Math.round(saved.short_cycle_limit_hr)
        : preset.short_cycle_limit_hr,
    safe_power_lock:
      typeof saved?.safe_power_lock === 'boolean' ? saved.safe_power_lock : preset.safe_power_lock,
  };
}

export interface AccountNotifySettings {
  electricity_rate_per_kwh: number;
  currency: string;
  secondary_email: string;
  device_profiles: Record<string, DeviceProfile>;
  email_enabled: boolean;
  email_to: string;
  sms_enabled: boolean;
  sms_to: string;
  ntfy_enabled: boolean;
  ntfy_url: string;
  ntfy_topic: string;
  discord_enabled: boolean;
  discord_webhook_url: string;
  telegram_enabled: boolean;
  telegram_bot_token: string;
  telegram_chat_id: string;
  webhook_enabled: boolean;
  webhook_url: string;
  push_enabled: boolean;
  push_on_status_change: boolean;
  push_on_alerts: boolean;
}

export const DEFAULT_NOTIFY_SETTINGS: AccountNotifySettings = {
  electricity_rate_per_kwh: 0.15,
  currency: 'CAD',
  secondary_email: '',
  device_profiles: {},
  email_enabled: false,
  email_to: '',
  sms_enabled: false,
  sms_to: '',
  ntfy_enabled: false,
  ntfy_url: 'https://ntfy.sh',
  ntfy_topic: '',
  discord_enabled: false,
  discord_webhook_url: '',
  telegram_enabled: false,
  telegram_bot_token: '',
  telegram_chat_id: '',
  webhook_enabled: false,
  webhook_url: '',
  push_enabled: true,
  push_on_status_change: true,
  push_on_alerts: true,
};

export interface AccountRow {
  id: string;
  email: string;
  name: string;
  plan: string;
  status_token_hash: string;
  password_hash: string | null;
  session_version?: number;
  stripe_customer_id: string | null;
  timezone: string;
  offline_timeout_sec: number;
  notify_json: string;
  created_at: number;
  updated_at: number;
}

export interface DeviceRow {
  id: string;
  owner_id: string;
  name: string;
  board: string;
  firmware_version: string;
  api_key_hash: string;
  online_status: string;
  last_seen: number | null;
  last_pump_state: string;
  last_relay_on: number;
  last_power_w: number;
  last_voltage_v: number;
  last_current_a: number;
  last_power_factor: number;
  last_daily_kwh: number;
  last_lifetime_kwh: number;
  last_daily_cycles?: number;
  last_daily_runtime_sec?: number;
  last_total_cycles?: number;
  last_rssi_dbm: number | null;
  last_free_heap_bytes: number | null;
  last_queued_sessions: number;
  offline_alerted_at: number | null;
  created_at: number;
  updated_at: number;
}

export function parseNotifySettings(
  json: string | null | undefined,
  fallbackEmail = ''
): AccountNotifySettings {
  try {
    const parsed = json ? (JSON.parse(json) as Partial<AccountNotifySettings>) : {};
    const rate =
      typeof parsed.electricity_rate_per_kwh === 'number' &&
      Number.isFinite(parsed.electricity_rate_per_kwh) &&
      parsed.electricity_rate_per_kwh >= 0 &&
      parsed.electricity_rate_per_kwh <= 100
        ? parsed.electricity_rate_per_kwh
        : DEFAULT_NOTIFY_SETTINGS.electricity_rate_per_kwh;
    const currency =
      typeof parsed.currency === 'string' && parsed.currency.trim()
        ? parsed.currency.trim().toUpperCase().slice(0, 8)
        : DEFAULT_NOTIFY_SETTINGS.currency;
    const secondaryEmail =
      typeof parsed.secondary_email === 'string' ? parsed.secondary_email.trim().slice(0, 200) : '';
    const rawProfiles =
      parsed.device_profiles && typeof parsed.device_profiles === 'object'
        ? (parsed.device_profiles as Record<string, DeviceProfile>)
        : {};
    const deviceProfiles: Record<string, DeviceProfile> = {};
    for (const devId of Object.keys(rawProfiles)) {
      deviceProfiles[devId] = resolveDeviceProfile(rawProfiles, devId);
    }
    return {
      ...DEFAULT_NOTIFY_SETTINGS,
      ...parsed,
      electricity_rate_per_kwh: rate,
      currency,
      secondary_email: secondaryEmail,
      device_profiles: deviceProfiles,
      email_to: parsed.email_to ?? fallbackEmail,
      push_enabled:
        typeof parsed.push_enabled === 'boolean'
          ? parsed.push_enabled
          : DEFAULT_NOTIFY_SETTINGS.push_enabled,
      push_on_status_change:
        typeof parsed.push_on_status_change === 'boolean'
          ? parsed.push_on_status_change
          : DEFAULT_NOTIFY_SETTINGS.push_on_status_change,
      push_on_alerts:
        typeof parsed.push_on_alerts === 'boolean'
          ? parsed.push_on_alerts
          : DEFAULT_NOTIFY_SETTINGS.push_on_alerts,
    };
  } catch {
    return {
      ...DEFAULT_NOTIFY_SETTINGS,
      email_to: fallbackEmail,
    };
  }
}

const IANA_TO_POSIX_MAP: Record<string, string> = {
  // North America
  'Pacific/Honolulu': 'HST10',
  'America/Anchorage': 'AKST9AKDT,M3.2.0,M11.1.0',
  'America/Juneau': 'AKST9AKDT,M3.2.0,M11.1.0',
  'America/Vancouver': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Tijuana': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Edmonton': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Denver': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Boise': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Yellowknife': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Phoenix': 'MST7',
  'America/Dawson_Creek': 'MST7',
  'America/Whitehorse': 'MST7',
  'America/Hermosillo': 'MST7',
  'America/Regina': 'CST6',
  'America/Mexico_City': 'CST6',
  'America/Winnipeg': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Toronto': 'EST5EDT,M3.2.0,M11.1.0',
  'America/New_York': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Detroit': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Montreal': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Halifax': 'AST4ADT,M3.2.0,M11.1.0',
  'America/Moncton': 'AST4ADT,M3.2.0,M11.1.0',
  'America/St_Johns': 'NST3:30NDT,M3.2.0,M11.1.0',
  // South America
  'America/Sao_Paulo': 'BRT3',
  'America/Argentina/Buenos_Aires': 'ART3',
  // Europe & UK
  'Europe/London': 'GMT0BST,M3.5.0/1,M10.5.0',
  'Europe/Lisbon': 'WET0WEST,M3.5.0/1,M10.5.0',
  'Europe/Berlin': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Paris': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Rome': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Madrid': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Amsterdam': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Zurich': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Vienna': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Stockholm': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Warsaw': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Athens': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Helsinki': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Bucharest': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Kyiv': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Istanbul': 'TRT-3',
  'Europe/Moscow': 'MSK-3',
  // Middle East & Africa
  'Asia/Riyadh': 'AST-3',
  'Asia/Dubai': 'GST-4',
  'Africa/Lagos': 'WAT-1',
  'Africa/Johannesburg': 'SAST-2',
  'Africa/Nairobi': 'EAT-3',
  // Asia
  'Asia/Kolkata': 'IST-5:30',
  'Asia/Calcutta': 'IST-5:30',
  'Asia/Dhaka': 'BDT-6',
  'Asia/Bangkok': 'ICT-7',
  'Asia/Ho_Chi_Minh': 'ICT-7',
  'Asia/Saigon': 'ICT-7',
  'Asia/Jakarta': 'WIB-7',
  'Asia/Singapore': 'SGT-8',
  'Asia/Kuala_Lumpur': 'MYT-8',
  'Asia/Shanghai': 'CST-8',
  'Asia/Hong_Kong': 'HKT-8',
  'Asia/Taipei': 'CST-8',
  'Asia/Manila': 'PHT-8',
  'Asia/Tokyo': 'JST-9',
  'Asia/Seoul': 'KST-9',
  // Oceania
  'Australia/Perth': 'AWST-8',
  'Australia/Adelaide': 'ACST-9:30ACDT,M10.1.0,M4.1.0/3',
  'Australia/Brisbane': 'AEST-10',
  'Australia/Sydney': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Australia/Melbourne': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Pacific/Auckland': 'NZST-12NZDT,M9.5.0,M4.1.0/3',
  // UTC
  UTC: 'UTC0',
  'Etc/UTC': 'UTC0',
  'Etc/GMT': 'UTC0',
};

export function isValidIanaTimezone(iana: string): boolean {
  const tz = (iana || '').trim();
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function ianaToPosixTz(iana: string): string {
  const tz = (iana || '').trim();
  if (IANA_TO_POSIX_MAP[tz]) return IANA_TO_POSIX_MAP[tz];

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(new Date());
    const offsetStr = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    if (offsetStr === 'GMT' || offsetStr === 'UTC') return 'UTC0';
    const match = offsetStr.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/);
    if (match) {
      const sign = match[1];
      const hours = Number(match[2]);
      const mins = Number(match[3] || '0');
      if (hours === 0 && mins === 0) return 'UTC0';
      // POSIX inverted sign: east (+ in ISO) is negative in POSIX, west (- in ISO) is positive
      const posixSign = sign === '+' ? '-' : '';
      const minPart = mins > 0 ? `:${String(mins).padStart(2, '0')}` : '';
      return `UTC${posixSign}${hours}${minPart}`;
    }
  } catch {
    // Fall through to UTC0
  }
  return 'UTC0';
}

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal' ||
    h === '::' ||
    h === '::1'
  ) {
    return true;
  }
  if (h.includes(':')) {
    // Block IPv6 loopback, ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped
    if (
      h.startsWith('fc') ||
      h.startsWith('fd') ||
      h.startsWith('fe8') ||
      h.startsWith('fe9') ||
      h.startsWith('fea') ||
      h.startsWith('feb') ||
      h.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true;
    }
  }
  return false;
}

export function validateOutboundWebhookUrl(
  rawUrl: string,
  kind: 'ntfy' | 'discord' | 'webhook'
): { ok: boolean; error?: string; normalized?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: true, normalized: '' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid ${kind} URL.` };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `${kind} URL must use HTTPS.` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${kind} URL must not contain credentials.` };
  }
  if (isDisallowedHost(parsed.hostname)) {
    return { ok: false, error: `${kind} URL points to a disallowed internal or private host.` };
  }
  if (kind === 'discord') {
    const h = parsed.hostname.toLowerCase();
    const validDiscordHost = h === 'discord.com' || h === 'discordapp.com';
    if (!validDiscordHost || !parsed.pathname.startsWith('/api/webhooks/')) {
      return {
        ok: false,
        error: 'Discord webhook must be an https://discord.com/api/webhooks/... URL.',
      };
    }
  }
  return { ok: true, normalized: parsed.toString() };
}

export function validatePushEndpointUrl(
  rawUrl: string
): { ok: boolean; error?: string; normalized?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Push endpoint URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid push endpoint URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Push endpoint URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Push endpoint URL must not contain credentials.' };
  }
  if (isDisallowedHost(parsed.hostname)) {
    return { ok: false, error: 'Push endpoint URL points to a disallowed internal or private host.' };
  }
  return { ok: true, normalized: parsed.toString() };
}

export function isOriginAllowed(
  origin: string | undefined,
  reqUrl: string,
  env?: Pick<CloudEnv, 'PUBLIC_BASE_URL' | 'ALLOWED_ORIGINS'>
): boolean {
  if (!origin) return true;
  let reqOrigin = '';
  try {
    reqOrigin = new URL(reqUrl).origin;
  } catch {
    reqOrigin = '';
  }
  const allowed = new Set<string>();
  if (reqOrigin) allowed.add(reqOrigin);
  if (env?.PUBLIC_BASE_URL) {
    try {
      allowed.add(new URL(env.PUBLIC_BASE_URL).origin);
    } catch {
      // ignore invalid config
    }
  }
  if (env?.ALLOWED_ORIGINS) {
    for (const part of env.ALLOWED_ORIGINS.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        allowed.add(new URL(trimmed).origin);
      } catch {
        // ignore invalid origin
      }
    }
  }
  return allowed.has(origin);
}

export async function checkRateLimit(
  env: Pick<CloudEnv, 'DB'>,
  bucket: string,
  limit: number,
  windowSec: number,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  try {
    const row = await env.DB.prepare(
      `INSERT INTO rate_limits (bucket, count, window_start)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE
           WHEN (? - rate_limits.window_start) >= ? THEN 1
           ELSE rate_limits.count + 1
         END,
         window_start = CASE
           WHEN (? - rate_limits.window_start) >= ? THEN ?
           ELSE rate_limits.window_start
         END
       RETURNING count, window_start`
    )
      .bind(bucket, nowSec, nowSec, windowSec, nowSec, windowSec, nowSec)
      .first<{ count: number; window_start: number }>();

    if (!row) return { allowed: true, retryAfterSec: 0 };
    if (row.count > limit) {
      const retryAfterSec = Math.max(1, windowSec - Math.max(0, nowSec - row.window_start));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  } catch (err) {
    console.warn('[rateLimit] failing open:', err);
    return { allowed: true, retryAfterSec: 0 };
  }
}
