import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  generateId,
  generateSixDigitCode,
  generateStatusToken,
  hashPassword,
  sha256Hex,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../crypto.js';
import { computeFleetInsights } from '../insights.js';
import { dispatchCustomerAlert } from '../notifier.js';
import {
  APPLIANCE_PRESETS,
  checkRateLimit,
  ianaToPosixTz,
  isOriginAllowed,
  isValidIanaTimezone,
  parseNotifySettings,
  resolveDeviceProfile,
  sanitizeApplianceType,
  validateOutboundWebhookUrl,
  validatePushEndpointUrl,
  type AccountRow,
  type CloudEnv,
  type DeviceRow,
} from '../types.js';
import { isVapidConfigured } from '../webpush.js';

const SESSION_COOKIE_NAME = 'spm_session';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30;
const DUMMY_PBKDF2_HASH =
  'pbkdf2_sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

class SecretConfigError extends Error {}

function getSessionSecret(env: CloudEnv, reqUrl: string): string {
  const raw = (env.SESSION_SECRET || '').trim();
  if (raw.length >= 32) return raw;
  let isLocal = false;
  try {
    const h = new URL(reqUrl).hostname.toLowerCase();
    isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    isLocal = false;
  }
  if (isLocal || env.ALLOW_INSECURE_DEV_SECRET === '1') {
    return 'dev-smart-pump-session-secret-change-in-prod';
  }
  throw new SecretConfigError('Server misconfigured: SESSION_SECRET is required');
}

function getClientIp(c: Context): string {
  return (
    c.req.header('CF-Connecting-IP') ||
    c.req.header('cf-connecting-ip') ||
    'unknown'
  );
}

async function issueSessionCookie(
  c: Context<{ Bindings: CloudEnv; Variables: PortalVars }>,
  account: Pick<AccountRow, 'id' | 'email' | 'session_version'>
): Promise<void> {
  const token = await signSessionToken(
    {
      sub: account.id,
      email: account.email,
      exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC,
      sv: account.session_version ?? 0,
    },
    getSessionSecret(c.env, c.req.url)
  );
  let isHttps = false;
  try {
    isHttps = new URL(c.req.url).protocol === 'https:';
  } catch {
    isHttps = false;
  }
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

function clearSessionCookie(c: Context<{ Bindings: CloudEnv; Variables: PortalVars }>): void {
  let isHttps = false;
  try {
    isHttps = new URL(c.req.url).protocol === 'https:';
  } catch {
    isHttps = false;
  }
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
  });
}

const registerSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(8).max(128).optional(),
  name: z.string().max(64).optional().default(''),
  timezone: z.string().min(2).max(64).optional().default('America/Edmonton'),
});

const authRegisterSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  name: z.string().max(64).optional().default(''),
  timezone: z.string().min(2).max(64).optional().default('America/Edmonton'),
});

const authLoginSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(1).max(128),
});

const tokenLoginSchema = z.object({
  token: z.string().min(8).max(200),
});

const changePasswordSchema = z.object({
  current_password: z.string().max(128).optional(),
  new_password: z.string().min(8, 'New password must be at least 8 characters.').max(128),
});

const updateSettingsSchema = z.object({
  timezone: z.string().min(2).max(64),
  offline_timeout_sec: z.number().int().min(60).max(86400),
  sync_devices: z.boolean().optional().default(false),
  electricity_rate_per_kwh: z.number().min(0).max(100).optional(),
  currency: z.string().min(1).max(8).optional(),
  secondary_email: z.string().max(200).optional(),
  notify: z
    .object({
      email_enabled: z.boolean().optional(),
      email_to: z.string().max(200).optional(),
      secondary_email: z.string().max(200).optional(),
      sms_enabled: z.boolean().optional(),
      sms_to: z.string().max(40).optional(),
      ntfy_enabled: z.boolean().optional(),
      ntfy_url: z.string().max(160).optional(),
      ntfy_topic: z.string().max(80).optional(),
      discord_enabled: z.boolean().optional(),
      discord_webhook_url: z.string().max(300).optional(),
      telegram_enabled: z.boolean().optional(),
      telegram_bot_token: z.string().max(160).optional(),
      telegram_chat_id: z.string().max(64).optional(),
      webhook_enabled: z.boolean().optional(),
      webhook_url: z.string().max(300).optional(),
      push_enabled: z.boolean().optional(),
      push_on_status_change: z.boolean().optional(),
      push_on_alerts: z.boolean().optional(),
      electricity_rate_per_kwh: z.number().min(0).max(100).optional(),
      currency: z.string().min(1).max(8).optional(),
    })
    .optional(),
});

const patchDeviceSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  appliance_type: z.enum(['sump_pump', 'freezer', 'well_pump', 'heat_tape', 'general']).optional(),
  location: z.string().max(48).optional(),
  inactivity_warn_hours: z.number().int().min(0).max(720).optional(),
  short_cycle_limit_hr: z.number().int().min(0).max(120).optional(),
  safe_power_lock: z.boolean().optional(),
});

type AnalyticsRange = '24h' | '7d' | '30d' | '90d';

function toLocalDateKey(epochSec: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(epochSec * 1000));
  } catch {
    return new Date(epochSec * 1000).toISOString().slice(0, 10);
  }
}

function toLocalHourKey(epochSec: number, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(epochSec * 1000));
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}`;
  } catch {
    const iso = new Date(epochSec * 1000).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 13)}`;
  }
}

function formatHourLabel(epochSec: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      hour12: true,
    }).format(new Date(epochSec * 1000));
  } catch {
    return `${new Date(epochSec * 1000).getUTCHours()}:00`;
  }
}

function formatDayLabel(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  }).format(dt);
}

function csvSafeCell(val: unknown): string {
  let str = String(val == null ? '' : val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

const portalCommandSchema = z.object({
  type: z.enum([
    'RELAY_ON',
    'RELAY_OFF',
    'RESET_LOCKOUT',
    'SET_TIMER',
    'UPDATE_CONFIG',
    'REBOOT',
  ]),
  payload: z.record(z.unknown()).optional().default({}),
});

type PortalVars = {
  account: AccountRow;
};

async function computePortalAnalytics(
  env: CloudEnv,
  account: AccountRow,
  rawRange: string,
  rawDevId: string
) {
  const notify = parseNotifySettings(account.notify_json, account.email);
  const rate = notify.electricity_rate_per_kwh;
  const currency = notify.currency;
  const tz = account.timezone || 'America/Edmonton';

  const rLow = rawRange.toLowerCase();
  const range: AnalyticsRange =
    rLow === '24h' || rLow === '7d' || rLow === '30d' || rLow === '90d' ? rLow : '7d';
  const filterDeviceId = rawDevId && rawDevId !== 'ALL' ? rawDevId : 'ALL';

  const nowSec = Math.floor(Date.now() / 1000);
  const dayCount = range === '90d' ? 90 : range === '30d' ? 30 : range === '7d' ? 7 : 1;
  const queryFromEpoch = range === '24h' ? nowSec - 25 * 3600 : nowSec - (dayCount + 1) * 86400;

  const devQuery =
    filterDeviceId === 'ALL'
      ? env.DB.prepare(
          `SELECT id, name, last_seen, last_daily_kwh, last_lifetime_kwh, last_daily_cycles, created_at
           FROM devices WHERE owner_id = ? ORDER BY name ASC`
        ).bind(account.id)
      : env.DB.prepare(
          `SELECT id, name, last_seen, last_daily_kwh, last_lifetime_kwh, last_daily_cycles, created_at
           FROM devices WHERE owner_id = ? AND id = ?`
        ).bind(account.id, filterDeviceId);

  const sessQuery =
    filterDeviceId === 'ALL'
      ? env.DB.prepare(
          `SELECT id, device_id, event_id, start_epoch, end_epoch, duration_sec,
                  energy_wh, avg_watts, peak_watts, peak_amps, avg_voltage, stop_reason
           FROM pump_sessions
           WHERE owner_id = ? AND start_epoch >= ?
           ORDER BY start_epoch DESC, id DESC
           LIMIT 5000`
        ).bind(account.id, queryFromEpoch)
      : env.DB.prepare(
          `SELECT id, device_id, event_id, start_epoch, end_epoch, duration_sec,
                  energy_wh, avg_watts, peak_watts, peak_amps, avg_voltage, stop_reason
           FROM pump_sessions
           WHERE owner_id = ? AND device_id = ? AND start_epoch >= ?
           ORDER BY start_epoch DESC, id DESC
           LIMIT 5000`
        ).bind(account.id, filterDeviceId, queryFromEpoch);

  const [{ results: matchedDevices }, { results: rawSessions }] = await Promise.all([
    devQuery.all<{
      id: string;
      name: string;
      last_seen: number | null;
      last_daily_kwh: number;
      last_lifetime_kwh: number;
      last_daily_cycles?: number;
      created_at: number;
    }>(),
    sessQuery.all<{
      id: number;
      device_id: string;
      event_id: string;
      start_epoch: number;
      end_epoch: number;
      duration_sec: number;
      energy_wh: number;
      avg_watts: number;
      peak_watts: number;
      peak_amps: number;
      avg_voltage: number;
      stop_reason: string;
    }>(),
  ]);

  const todayKey = toLocalDateKey(nowSec, tz);
  const nameMap = new Map<string, string>();
  const devTotals = new Map<
    string,
    { id: string; name: string; period_kwh: number; cycles: number; today_kwh: number; lifetime_kwh: number }
  >();
  let liveDailyKwh = 0;
  let liveDailyCycles = 0;
  let lifetimeKwh = 0;
  let oldestCreated = nowSec;

  for (const d of matchedDevices) {
    nameMap.set(d.id, d.name);
    const seenToday = d.last_seen != null && toLocalDateKey(d.last_seen, tz) === todayKey;
    const dTodayKwh = seenToday ? Number(d.last_daily_kwh || 0) : 0;
    const dLifeKwh = Number(d.last_lifetime_kwh || 0);
    if (seenToday) {
      liveDailyKwh += dTodayKwh;
      liveDailyCycles += Number(d.last_daily_cycles || 0);
    }
    lifetimeKwh += dLifeKwh;
    if (d.created_at && d.created_at < oldestCreated) oldestCreated = d.created_at;
    devTotals.set(d.id, {
      id: d.id,
      name: d.name,
      period_kwh: 0,
      cycles: 0,
      today_kwh: dTodayKwh,
      lifetime_kwh: dLifeKwh,
    });
  }

  interface BucketAccum {
    key: string;
    label: string;
    cycles: number;
    runtime_sec: number;
    energy_kwh: number;
    cost: number;
    watts_sum: number;
    avg_watts: number;
    peak_watts: number;
    abnormal_stops: number;
  }

  const buckets: BucketAccum[] = [];
  const bucketMap = new Map<string, BucketAccum>();

  if (range === '24h') {
    for (let i = 23; i >= 0; i--) {
      const hEpoch = nowSec - i * 3600;
      const key = toLocalHourKey(hEpoch, tz);
      if (bucketMap.has(key)) continue;
      const item: BucketAccum = {
        key,
        label: formatHourLabel(hEpoch, tz),
        cycles: 0,
        runtime_sec: 0,
        energy_kwh: 0,
        cost: 0,
        watts_sum: 0,
        avg_watts: 0,
        peak_watts: 0,
        abnormal_stops: 0,
      };
      buckets.push(item);
      bucketMap.set(key, item);
    }
  } else {
    const [ty, tm, td] = todayKey.split('-').map(Number);
    const todayUtcMs = Date.UTC(ty, (tm || 1) - 1, td || 1);
    for (let i = dayCount - 1; i >= 0; i--) {
      const dt = new Date(todayUtcMs - i * 86400_000);
      const key = dt.toISOString().slice(0, 10);
      const item: BucketAccum = {
        key,
        label: formatDayLabel(key),
        cycles: 0,
        runtime_sec: 0,
        energy_kwh: 0,
        cost: 0,
        watts_sum: 0,
        avg_watts: 0,
        peak_watts: 0,
        abnormal_stops: 0,
      };
      buckets.push(item);
      bucketMap.set(key, item);
    }
  }

  let todaySessionsKwh = 0;
  let todaySessionCycles = 0;
  let sessionPeriodKwh = 0;
  let sessionPeriodKwhExclToday = 0;
  let periodCycles = 0;
  let periodRuntimeSec = 0;
  let peakWatts = 0;
  let earliestSessEpoch = nowSec;
  const MAX_RETURNED_SESSIONS = 500;
  let totalMatchingSessions = 0;

  const enrichedSessions: Array<{
    id: number;
    device_id: string;
    device_name: string;
    event_id: string;
    start_epoch: number;
    end_epoch: number;
    duration_sec: number;
    energy_wh: number;
    energy_kwh: number;
    cost: number;
    avg_watts: number;
    peak_watts: number;
    peak_amps: number;
    avg_voltage: number;
    stop_reason: string;
  }> = [];

  for (const s of rawSessions) {
    const key = range === '24h' ? toLocalHourKey(s.start_epoch, tz) : toLocalDateKey(s.start_epoch, tz);
    const bucket = bucketMap.get(key);
    if (!bucket) continue;

    const kwh = Number(s.energy_wh || 0) / 1000;
    const cost = kwh * rate;
    const dur = Number(s.duration_sec || 0);
    const pkW = Number(s.peak_watts || 0);

    bucket.cycles += 1;
    bucket.runtime_sec += dur;
    bucket.energy_kwh += kwh;
    bucket.cost += cost;
    bucket.watts_sum += Number(s.avg_watts || 0);
    if (pkW > bucket.peak_watts) bucket.peak_watts = pkW;
    if (s.stop_reason === 'OVERCURRENT' || s.stop_reason === 'AUTO_SHUTOFF_MAX_TIME') {
      bucket.abnormal_stops += 1;
    }

    const isToday = toLocalDateKey(s.start_epoch, tz) === todayKey;
    if (isToday) {
      todaySessionsKwh += kwh;
      todaySessionCycles += 1;
    } else {
      sessionPeriodKwhExclToday += kwh;
    }

    const dt = devTotals.get(s.device_id);
    if (dt) {
      dt.period_kwh += kwh;
      dt.cycles += 1;
    }

    sessionPeriodKwh += kwh;
    periodCycles += 1;
    periodRuntimeSec += dur;
    if (pkW > peakWatts) peakWatts = pkW;
    if (s.start_epoch < earliestSessEpoch) earliestSessEpoch = s.start_epoch;

    totalMatchingSessions++;
    if (enrichedSessions.length < MAX_RETURNED_SESSIONS) {
      enrichedSessions.push({
        ...s,
        device_name: nameMap.get(s.device_id) || s.device_id,
        energy_kwh: Number(kwh.toFixed(4)),
        cost: Number(cost.toFixed(4)),
      });
    }
  }

  const formattedBuckets = buckets.map((b) => ({
    key: b.key,
    label: b.label,
    cycles: b.cycles,
    runtime_sec: Math.round(b.runtime_sec),
    energy_kwh: Number(b.energy_kwh.toFixed(4)),
    cost: Number(b.cost.toFixed(4)),
    avg_watts: b.cycles > 0 ? Math.round(b.watts_sum / b.cycles) : 0,
    peak_watts: Math.round(b.peak_watts),
    abnormal_stops: b.abnormal_stops,
  }));

  const todayKwh = Math.max(todaySessionsKwh, liveDailyKwh);
  const todayCycles = Math.max(todaySessionCycles, liveDailyCycles);
  const todayCost = todayKwh * rate;
  const periodKwh = Math.max(sessionPeriodKwh, sessionPeriodKwhExclToday + todayKwh);
  const periodCost = periodKwh * rate;
  const spanAnchor = Math.min(earliestSessEpoch, oldestCreated);
  const activeSpanDays =
    range === '24h'
      ? 1
      : Math.min(dayCount, Math.max(1, Math.ceil((nowSec - spanAnchor) / 86400)));
  const projectedMonthlyKwh =
    periodKwh > 0 ? (periodKwh / activeSpanDays) * 30 : todayKwh * 30;
  const projectedMonthlyCost = projectedMonthlyKwh * rate;

  const perDevice = Array.from(devTotals.values()).map((dt) => {
    const devPeriodKwh = Math.max(dt.period_kwh, dt.today_kwh);
    return {
      id: dt.id,
      name: dt.name,
      period_kwh: Number(devPeriodKwh.toFixed(4)),
      period_cost: Number((devPeriodKwh * rate).toFixed(4)),
      today_kwh: Number(dt.today_kwh.toFixed(4)),
      today_cost: Number((dt.today_kwh * rate).toFixed(4)),
      lifetime_kwh: Number(dt.lifetime_kwh.toFixed(3)),
      lifetime_cost: Number((dt.lifetime_kwh * rate).toFixed(2)),
      cycles: dt.cycles,
    };
  });

  return {
    ok: true,
    range,
    device_id: filterDeviceId,
    summary: {
      rate_per_kwh: rate,
      currency,
      timezone: tz,
      today_kwh: Number(todayKwh.toFixed(4)),
      today_cost: Number(todayCost.toFixed(4)),
      today_cycles: todayCycles,
      period_kwh: Number(periodKwh.toFixed(4)),
      period_cost: Number(periodCost.toFixed(4)),
      period_cycles: Math.max(periodCycles, todayCycles),
      period_runtime_sec: Math.round(periodRuntimeSec),
      avg_cycle_sec: periodCycles > 0 ? Math.round(periodRuntimeSec / periodCycles) : 0,
      peak_watts: Math.round(peakWatts),
      projected_monthly_kwh: Number(projectedMonthlyKwh.toFixed(2)),
      projected_monthly_cost: Number(projectedMonthlyCost.toFixed(2)),
      lifetime_kwh: Number(lifetimeKwh.toFixed(3)),
      lifetime_cost: Number((lifetimeKwh * rate).toFixed(2)),
    },
    per_device: perDevice,
    buckets: formattedBuckets,
    sessions: enrichedSessions,
    sessions_truncated: totalMatchingSessions > MAX_RETURNED_SESSIONS,
  };
}

export function createPortalRoutes(fetchImpl: typeof fetch = fetch) {
  const app = new Hono<{ Bindings: CloudEnv; Variables: PortalVars }>();

  app.onError((err, c) => {
    if (err instanceof SecretConfigError) {
      return c.json({ ok: false, error: err.message }, 500);
    }
    throw err;
  });

  // CSRF / Origin guard on cookie-authenticated mutations (/auth/* and /portal/*)
  const enforceSameOriginOnCookies = async (
    c: Context<{ Bindings: CloudEnv; Variables: PortalVars }>,
    next: () => Promise<void>
  ) => {
    const method = c.req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      await next();
      return;
    }
    const secFetch = c.req.header('Sec-Fetch-Site');
    if (secFetch === 'cross-site') {
      return c.json({ ok: false, error: 'Cross-site request rejected' }, 403);
    }
    const origin = c.req.header('Origin');
    if (origin && !isOriginAllowed(origin, c.req.url, c.env)) {
      return c.json({ ok: false, error: 'Origin not allowed' }, 403);
    }
    await next();
  };

  app.use('/auth/*', enforceSameOriginOnCookies);
  app.use('/portal/*', enforceSameOriginOnCookies);

  // 0a. POST /api/v1/auth/register — commercial Email + Password account creation with HttpOnly session cookie
  app.post('/auth/register', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const rl = await checkRateLimit(c.env, `reg:ip:${getClientIp(c)}`, 5, 3600, nowSec);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many registrations from this IP. Try again later.' }, 429);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = authRegisterSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message || 'Enter a valid email and an 8+ character password.',
        },
        400
      );
    }

    const email = parsed.data.email.trim().toLowerCase();
    const tz = parsed.data.timezone.trim();
    if (!isValidIanaTimezone(tz)) {
      return c.json({ ok: false, error: 'Select a valid IANA timezone from the list.' }, 400);
    }

    const existing = await c.env.DB.prepare(`SELECT id FROM accounts WHERE email = ?`)
      .bind(email)
      .first<{ id: string }>();
    if (existing) {
      return c.json({ ok: false, error: 'An account with this email already exists. Sign in instead.' }, 409);
    }

    // Fail closed BEFORE mutating DB if secret is unconfigured
    getSessionSecret(c.env, c.req.url);

    const accountId = generateId('acc');
    const passwordHash = await hashPassword(parsed.data.password);
    const statusToken = generateStatusToken();
    const statusTokenHash = await sha256Hex(statusToken);
    const defaultTimeout = Number(c.env.DEFAULT_OFFLINE_TIMEOUT_SEC || 300);
    const initialNotify = parseNotifySettings(
      JSON.stringify({ email_enabled: true, email_to: email }),
      email
    );

    await c.env.DB.prepare(
      `INSERT INTO accounts (
         id, email, name, plan, status_token_hash, password_hash, session_version, timezone,
         offline_timeout_sec, notify_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'free', ?, ?, 0, ?, ?, ?, ?, ?)`
    )
      .bind(
        accountId,
        email,
        parsed.data.name.trim(),
        statusTokenHash,
        passwordHash,
        tz,
        defaultTimeout,
        JSON.stringify(initialNotify),
        nowSec,
        nowSec
      )
      .run();

    await issueSessionCookie(c, { id: accountId, email, session_version: 0 });

    return c.json(
      {
        ok: true,
        account: {
          id: accountId,
          email,
          name: parsed.data.name.trim(),
          plan: 'free',
          timezone: tz,
          offline_timeout_sec: defaultTimeout,
          has_password: true,
        },
      },
      201
    );
  });

  // 0b. POST /api/v1/auth/login — commercial Email + Password sign in (constant-response anti-enumeration)
  app.post('/auth/login', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const ipRl = await checkRateLimit(c.env, `login:ip:${getClientIp(c)}`, 10, 300, nowSec);
    if (!ipRl.allowed) {
      c.header('Retry-After', String(ipRl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many login attempts. Please wait and try again.' }, 429);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = authLoginSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Enter your email and password.' }, 400);
    }

    const email = parsed.data.email.trim().toLowerCase();
    const emRl = await checkRateLimit(c.env, `login:em:${email}`, 10, 900, nowSec);
    if (!emRl.allowed) {
      c.header('Retry-After', String(emRl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many login attempts for this account. Try again later.' }, 429);
    }

    const account = await c.env.DB.prepare(`SELECT * FROM accounts WHERE email = ?`)
      .bind(email)
      .first<AccountRow>();

    // Always execute PBKDF2 so valid vs unknown emails share the same timing profile
    const targetHash = account?.password_hash || DUMMY_PBKDF2_HASH;
    const valid = await verifyPassword(parsed.data.password, targetHash);

    if (!account || !account.password_hash || !valid) {
      return c.json(
        {
          ok: false,
          error:
            'Invalid email or password. If you joined with an early-access Status Token without setting a password, sign in with your Status Token below.',
        },
        401
      );
    }

    await issueSessionCookie(c, account);

    return c.json({
      ok: true,
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        plan: account.plan,
        timezone: account.timezone,
        has_password: true,
      },
    });
  });

  // 0c. POST /api/v1/auth/token-login — exchanges a legacy spms_ token into an HttpOnly cookie session
  app.post('/auth/token-login', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const rl = await checkRateLimit(c.env, `tok:ip:${getClientIp(c)}`, 10, 300, nowSec);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many token login attempts. Try again later.' }, 429);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = tokenLoginSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Enter a valid Status Token.' }, 400);
    }

    const tokenHash = await sha256Hex(parsed.data.token.trim());
    const account = await c.env.DB.prepare(
      `SELECT * FROM accounts WHERE status_token_hash = ?`
    )
      .bind(tokenHash)
      .first<AccountRow>();

    if (!account) {
      return c.json({ ok: false, error: 'Invalid Status Token.' }, 401);
    }

    await issueSessionCookie(c, account);
    return c.json({
      ok: true,
      account: {
        id: account.id,
        email: account.email,
        has_password: Boolean(account.password_hash),
      },
    });
  });

  // 0d. POST /api/v1/auth/logout — clears session cookie
  app.post('/auth/logout', (c) => {
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  // 1. POST /api/v1/account/register — legacy-compatible onboarding (also issues session cookie)
  app.post('/account/register', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const rl = await checkRateLimit(c.env, `reg:ip:${getClientIp(c)}`, 5, 3600, nowSec);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many registrations from this IP. Try again later.' }, 429);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = registerSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Enter a valid email address.' }, 400);
    }

    const email = parsed.data.email.trim().toLowerCase();
    const tz = parsed.data.timezone.trim();
    if (!isValidIanaTimezone(tz)) {
      return c.json(
        { ok: false, error: 'Select a valid IANA timezone from the list.' },
        400
      );
    }

    const existing = await c.env.DB.prepare(`SELECT id FROM accounts WHERE email = ?`)
      .bind(email)
      .first<{ id: string }>();

    if (existing) {
      return c.json(
        {
          ok: false,
          error:
            'An account with this email already exists. Open your bookmarked private status link or paste your Status Token.',
        },
        409
      );
    }

    getSessionSecret(c.env, c.req.url);

    const accountId = generateId('acc');
    const passwordHash = parsed.data.password ? await hashPassword(parsed.data.password) : null;
    const statusToken = generateStatusToken();
    const statusTokenHash = await sha256Hex(statusToken);
    const defaultTimeout = Number(c.env.DEFAULT_OFFLINE_TIMEOUT_SEC || 300);

    const initialNotify = parseNotifySettings(
      JSON.stringify({ email_enabled: true, email_to: email }),
      email
    );

    await c.env.DB.prepare(
      `INSERT INTO accounts (
         id, email, name, plan, status_token_hash, password_hash, session_version, timezone,
         offline_timeout_sec, notify_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'free', ?, ?, 0, ?, ?, ?, ?, ?)`
    )
      .bind(
        accountId,
        email,
        parsed.data.name.trim(),
        statusTokenHash,
        passwordHash,
        tz,
        defaultTimeout,
        JSON.stringify(initialNotify),
        nowSec,
        nowSec
      )
      .run();

    await issueSessionCookie(c, { id: accountId, email, session_version: 0 });

    const origin = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    return c.json(
      {
        ok: true,
        account: {
          id: accountId,
          email,
          plan: 'free',
          timezone: tz,
          offline_timeout_sec: defaultTimeout,
          has_password: Boolean(passwordHash),
        },
        status_token: statusToken,
        portal_url: `${origin}/?token=${encodeURIComponent(statusToken)}`,
      },
      201
    );
  });

  // Cookie + Bearer token auth for all /portal/* endpoints (strict multi-tenant isolation + session_version)
  app.use('/portal/*', async (c, next) => {
    let account: AccountRow | null = null;

    const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
    if (sessionCookie) {
      const secret = getSessionSecret(c.env, c.req.url);
      const claims = await verifySessionToken(sessionCookie, secret);
      if (claims) {
        const candidate = await c.env.DB.prepare(`SELECT * FROM accounts WHERE id = ?`)
          .bind(claims.sub)
          .first<AccountRow>();
        if (candidate && (claims.sv ?? 0) === (candidate.session_version ?? 0)) {
          account = candidate;
        }
      }
    }

    if (!account) {
      const auth = c.req.header('Authorization') || '';
      if (auth.startsWith('Bearer ')) {
        const rawToken = auth.slice(7).trim();
        if (rawToken) {
          const tokenHash = await sha256Hex(rawToken);
          account = await c.env.DB.prepare(
            `SELECT * FROM accounts WHERE status_token_hash = ?`
          )
            .bind(tokenHash)
            .first<AccountRow>();
        }
      }
    }

    if (!account) {
      return c.json({ ok: false, error: 'Authentication required' }, 401);
    }

    c.set('account', account);
    await next();
  });

  // 2. GET /api/v1/portal/state — full customer overview (strictly scoped to owner_id)
  app.get('/portal/state', async (c) => {
    const account = c.get('account');
    const notify = parseNotifySettings(account.notify_json, account.email);
    const nowSec = Math.floor(Date.now() / 1000);
    const insightCutoff = nowSec - 14 * 86400;

    const cmdWindowCutoff = nowSec - 900;
    const [{ results: devices }, { results: alerts }, { results: sessions }, { results: insightSessions }, { results: recentRelayCmds }, pushCountRow] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, name, board, firmware_version, online_status, last_seen,
                last_pump_state, last_relay_on, last_power_w, last_voltage_v,
                last_current_a, last_power_factor, last_daily_kwh, last_lifetime_kwh,
                last_daily_cycles, last_daily_runtime_sec, last_total_cycles,
                last_rssi_dbm, last_free_heap_bytes, last_queued_sessions,
                created_at, updated_at
         FROM devices
         WHERE owner_id = ?
         ORDER BY name ASC`
      )
        .bind(account.id)
        .all<
          Omit<DeviceRow, 'api_key_hash' | 'owner_id'> & {
            updated_at: number;
            last_daily_cycles?: number;
          }
        >(),
      c.env.DB.prepare(
        `SELECT id, device_id, severity, type, message, ts_epoch, acknowledged
         FROM alerts
         WHERE owner_id = ?
         ORDER BY ts_epoch DESC, id DESC
         LIMIT 40`
      )
        .bind(account.id)
        .all(),
      c.env.DB.prepare(
        `SELECT id, device_id, event_id, start_epoch, end_epoch, duration_sec,
                energy_wh, avg_watts, peak_watts, peak_amps, avg_voltage, stop_reason
         FROM pump_sessions
         WHERE owner_id = ?
         ORDER BY start_epoch DESC, id DESC
         LIMIT 50`
      )
        .bind(account.id)
        .all(),
      c.env.DB.prepare(
        `SELECT device_id, start_epoch, end_epoch, duration_sec, avg_watts, peak_watts, stop_reason
         FROM (
           SELECT device_id, start_epoch, end_epoch, duration_sec, avg_watts, peak_watts, stop_reason,
                  ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY start_epoch DESC, id DESC) AS rn
           FROM pump_sessions
           WHERE owner_id = ? AND start_epoch >= ?
         )
         WHERE rn <= 200`
      )
        .bind(account.id, insightCutoff)
        .all<{
          device_id: string;
          start_epoch: number;
          end_epoch: number;
          duration_sec: number;
          avg_watts: number;
          peak_watts: number;
          stop_reason: string;
        }>(),
      c.env.DB.prepare(
        `SELECT id, device_id, type, status, created_at, acked_at, result_msg
         FROM commands
         WHERE owner_id = ?
           AND type IN ('RELAY_ON', 'RELAY_OFF', 'RESET_LOCKOUT')
           AND created_at >= ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 100`
      )
        .bind(account.id, cmdWindowCutoff)
        .all<{
          id: string;
          device_id: string;
          type: string;
          status: string;
          created_at: number;
          acked_at: number | null;
          result_msg: string | null;
        }>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE owner_id = ?`)
        .bind(account.id)
        .first<{ cnt: number }>(),
    ]);

    const pendingCmdByDevice = new Map<
      string,
      { id: string; type: string; status: string; created_at: number }
    >();
    const lastRelayCmdByDevice = new Map<
      string,
      { id: string; type: string; status: string; acked_at: number | null; result_msg: string | null }
    >();
    for (const cmd of recentRelayCmds) {
      if ((cmd.status === 'PENDING' || cmd.status === 'DELIVERED') && !pendingCmdByDevice.has(cmd.device_id)) {
        pendingCmdByDevice.set(cmd.device_id, {
          id: cmd.id,
          type: cmd.type,
          status: cmd.status,
          created_at: cmd.created_at,
        });
      } else if ((cmd.status === 'SUCCESS' || cmd.status === 'FAILED') && !lastRelayCmdByDevice.has(cmd.device_id)) {
        lastRelayCmdByDevice.set(cmd.device_id, {
          id: cmd.id,
          type: cmd.type,
          status: cmd.status,
          acked_at: cmd.acked_at,
          result_msg: cmd.result_msg,
        });
      }
    }

    const { fleet_health, device_insights } = computeFleetInsights(
      devices,
      insightSessions,
      notify.device_profiles,
      account.timezone,
      nowSec
    );

    return c.json({
      ok: true,
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        plan: account.plan,
        timezone: account.timezone,
        offline_timeout_sec: account.offline_timeout_sec,
        electricity_rate_per_kwh: notify.electricity_rate_per_kwh,
        currency: notify.currency,
        secondary_email: notify.secondary_email,
        has_password: Boolean(account.password_hash),
        notify: {
          ...notify,
          telegram_bot_token: notify.telegram_bot_token ? '••••••••' : '',
          telegram_bot_token_set: Boolean(notify.telegram_bot_token),
          discord_webhook_url: notify.discord_webhook_url ? '••••••••' : '',
          discord_webhook_url_set: Boolean(notify.discord_webhook_url),
          webhook_url: notify.webhook_url ? '••••••••' : '',
          webhook_url_set: Boolean(notify.webhook_url),
        },
      },
      fleet_health,
      devices: devices.map((d) => ({
        ...d,
        last_relay_on: Boolean(d.last_relay_on),
        pending_command: pendingCmdByDevice.get(d.id) || null,
        last_relay_command: lastRelayCmdByDevice.get(d.id) || null,
        profile: device_insights[d.id]?.profile || resolveDeviceProfile(notify.device_profiles, d.id),
        insight: device_insights[d.id]?.insight,
      })),
      alerts,
      sessions,
      push: {
        configured: isVapidConfigured(c.env),
        public_key: (c.env.VAPID_PUBLIC_KEY || '').trim(),
        subscription_count: pushCountRow?.cnt ?? 0,
      },
    });
  });

  // 2b. POST /api/v1/portal/password — set initial password or change existing password, revoke old tokens/sessions
  app.post('/portal/password', async (c) => {
    const account = c.get('account');
    const raw = await c.req.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Invalid password payload.' },
        400
      );
    }

    if (account.password_hash) {
      if (!parsed.data.current_password) {
        return c.json({ ok: false, error: 'Current password is required.' }, 401);
      }
      const matches = await verifyPassword(parsed.data.current_password, account.password_hash);
      if (!matches) {
        return c.json({ ok: false, error: 'Current password is incorrect.' }, 401);
      }
    }

    const nextHash = await hashPassword(parsed.data.new_password);
    const nextTokenHash = await sha256Hex(generateStatusToken());
    const nextSv = (account.session_version ?? 0) + 1;
    const nowSec = Math.floor(Date.now() / 1000);

    await c.env.DB.prepare(
      `UPDATE accounts
       SET password_hash = ?, status_token_hash = ?, session_version = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(nextHash, nextTokenHash, nextSv, nowSec, account.id)
      .run();

    await issueSessionCookie(c, { id: account.id, email: account.email, session_version: nextSv });
    return c.json({ ok: true, has_password: true });
  });

  // 2c. POST /api/v1/portal/logout-all — invalidate all active sessions across devices
  app.post('/portal/logout-all', async (c) => {
    const account = c.get('account');
    const nextSv = (account.session_version ?? 0) + 1;
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `UPDATE accounts SET session_version = ?, updated_at = ? WHERE id = ?`
    )
      .bind(nextSv, nowSec, account.id)
      .run();
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  // 3. POST /api/v1/portal/pair-code — generate 10-minute 6-digit pairing code
  app.post('/portal/pair-code', async (c) => {
    const account = c.get('account');
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + 600;

    await c.env.DB.prepare(`DELETE FROM pairing_codes WHERE expires_at < ?`)
      .bind(nowSec - 3600)
      .run();

    let code = '';
    for (let i = 0; i < 8; i++) {
      const candidate = generateSixDigitCode();
      const dup = await c.env.DB.prepare(`SELECT code FROM pairing_codes WHERE code = ?`)
        .bind(candidate)
        .first<{ code: string }>();
      if (!dup) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      return c.json({ ok: false, error: 'Could not allocate pairing code' }, 500);
    }

    await c.env.DB.prepare(
      `INSERT INTO pairing_codes (code, owner_id, device_name, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(code, account.id, (body.name || '').trim().slice(0, 64), nowSec, expiresAt)
      .run();

    const origin = (c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    return c.json(
      {
        ok: true,
        code,
        formatted_code: `${code.slice(0, 3)}-${code.slice(3)}`,
        expires_at: expiresAt,
        expires_in_sec: 600,
        server_url: origin,
      },
      201
    );
  });

  // 4. GET /api/v1/portal/pair-code/:code — live claim status check
  app.get('/portal/pair-code/:code', async (c) => {
    const account = c.get('account');
    const clean = c.req.param('code').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const row = await c.env.DB.prepare(
      `SELECT code, expires_at, claimed_at, claimed_device_id
       FROM pairing_codes
       WHERE code = ? AND owner_id = ?`
    )
      .bind(clean, account.id)
      .first<{
        code: string;
        expires_at: number;
        claimed_at: number | null;
        claimed_device_id: string | null;
      }>();

    if (!row) {
      return c.json({ ok: false, error: 'Code not found' }, 404);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const status =
      row.claimed_at != null ? 'claimed' : row.expires_at < nowSec ? 'expired' : 'pending';
    return c.json({
      ok: true,
      code: row.code,
      status,
      claimed_device_id: row.claimed_device_id,
      expires_at: row.expires_at,
    });
  });

  // 5. PUT /api/v1/portal/settings (merges optional fields cleanly + validates SSRF webhook URLs)
  app.put('/portal/settings', async (c) => {
    const account = c.get('account');
    const raw = await c.req.json().catch(() => null);
    const parsed = updateSettingsSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid settings payload' }, 400);
    }

    const nextTimezone = parsed.data.timezone.trim();
    if (!isValidIanaTimezone(nextTimezone)) {
      return c.json(
        { ok: false, error: 'Select a valid IANA timezone from the list.' },
        400
      );
    }

    const currentNotify = parseNotifySettings(account.notify_json, account.email);
    const inc = parsed.data.notify || {};

    const resolveSecret = (incomingVal: string | undefined, existingVal: string): string => {
      if (incomingVal === undefined) return existingVal;
      if (incomingVal === '••••••••') return existingVal;
      return incomingVal.trim();
    };

    const nextNtfyUrl = inc.ntfy_url !== undefined ? inc.ntfy_url.trim() : currentNotify.ntfy_url;
    const nextDiscordUrl = resolveSecret(inc.discord_webhook_url, currentNotify.discord_webhook_url);
    const nextWebhookUrl = resolveSecret(inc.webhook_url, currentNotify.webhook_url);
    const nextTgToken = resolveSecret(inc.telegram_bot_token, currentNotify.telegram_bot_token);

    if (nextNtfyUrl) {
      const v = validateOutboundWebhookUrl(nextNtfyUrl, 'ntfy');
      if (!v.ok) return c.json({ ok: false, error: v.error }, 400);
    }
    if (nextDiscordUrl) {
      const v = validateOutboundWebhookUrl(nextDiscordUrl, 'discord');
      if (!v.ok) return c.json({ ok: false, error: v.error }, 400);
    }
    if (nextWebhookUrl) {
      const v = validateOutboundWebhookUrl(nextWebhookUrl, 'webhook');
      if (!v.ok) return c.json({ ok: false, error: v.error }, 400);
    }
    if (nextTgToken && !/^\d+:[A-Za-z0-9_-]+$/.test(nextTgToken)) {
      return c.json({ ok: false, error: 'Invalid Telegram bot token format.' }, 400);
    }

    const nextRate =
      parsed.data.electricity_rate_per_kwh ??
      inc.electricity_rate_per_kwh ??
      currentNotify.electricity_rate_per_kwh;
    const nextCurrency = (
      parsed.data.currency ??
      inc.currency ??
      currentNotify.currency
    )
      .trim()
      .toUpperCase()
      .slice(0, 8);
    const nextSecondaryEmail = (
      parsed.data.secondary_email ??
      inc.secondary_email ??
      currentNotify.secondary_email
    )
      .trim()
      .slice(0, 200);

    const mergedNotify = {
      ...currentNotify,
      email_enabled: inc.email_enabled ?? currentNotify.email_enabled,
      email_to: inc.email_to !== undefined ? inc.email_to.trim() : currentNotify.email_to,
      secondary_email: nextSecondaryEmail,
      sms_enabled: inc.sms_enabled ?? currentNotify.sms_enabled,
      sms_to: inc.sms_to !== undefined ? inc.sms_to.trim() : currentNotify.sms_to,
      ntfy_enabled: inc.ntfy_enabled ?? currentNotify.ntfy_enabled,
      ntfy_url: nextNtfyUrl || 'https://ntfy.sh',
      ntfy_topic: inc.ntfy_topic !== undefined ? inc.ntfy_topic.trim() : currentNotify.ntfy_topic,
      discord_enabled:
        inc.discord_enabled !== undefined
          ? inc.discord_enabled && Boolean(nextDiscordUrl)
          : currentNotify.discord_enabled && Boolean(nextDiscordUrl),
      discord_webhook_url: nextDiscordUrl,
      telegram_enabled:
        inc.telegram_enabled !== undefined
          ? inc.telegram_enabled && Boolean(nextTgToken)
          : currentNotify.telegram_enabled,
      telegram_bot_token: nextTgToken,
      telegram_chat_id:
        inc.telegram_chat_id !== undefined ? inc.telegram_chat_id.trim() : currentNotify.telegram_chat_id,
      webhook_enabled:
        inc.webhook_enabled !== undefined
          ? inc.webhook_enabled && Boolean(nextWebhookUrl)
          : currentNotify.webhook_enabled && Boolean(nextWebhookUrl),
      webhook_url: nextWebhookUrl,
      push_enabled: inc.push_enabled ?? currentNotify.push_enabled,
      push_on_status_change: inc.push_on_status_change ?? currentNotify.push_on_status_change,
      push_on_alerts: inc.push_on_alerts ?? currentNotify.push_on_alerts,
      device_profiles: currentNotify.device_profiles,
      electricity_rate_per_kwh: nextRate,
      currency: nextCurrency || 'CAD',
    };

    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `UPDATE accounts
       SET timezone = ?, offline_timeout_sec = ?, notify_json = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        nextTimezone,
        parsed.data.offline_timeout_sec,
        JSON.stringify(mergedNotify),
        nowSec,
        account.id
      )
      .run();

    const tzPosix = ianaToPosixTz(nextTimezone);
    let syncedDevices = 0;
    if (nextTimezone !== account.timezone || parsed.data.sync_devices) {
      const { results: ownedDevices } = await c.env.DB.prepare(
        `SELECT id FROM devices WHERE owner_id = ?`
      )
        .bind(account.id)
        .all<{ id: string }>();

      if (ownedDevices.length > 0) {
        const payloadJson = JSON.stringify({ timezone_posix: tzPosix });
        const stmts: D1PreparedStatement[] = [
          c.env.DB.prepare(
            `UPDATE commands
             SET status = 'EXPIRED'
             WHERE owner_id = ? AND type = 'UPDATE_CONFIG' AND status IN ('PENDING', 'DELIVERED')
               AND payload_json LIKE '%"timezone_posix"%'`
          ).bind(account.id),
        ];
        for (const dev of ownedDevices) {
          stmts.push(
            c.env.DB.prepare(
              `INSERT INTO commands (id, device_id, owner_id, type, payload_json, status, created_at)
               VALUES (?, ?, ?, 'UPDATE_CONFIG', ?, 'PENDING', ?)`
            ).bind(generateId('cmd'), dev.id, account.id, payloadJson, nowSec)
          );
          syncedDevices++;
        }
        await c.env.DB.batch(stmts);
      }
    }

    return c.json({
      ok: true,
      timezone_posix: tzPosix,
      synced_devices: syncedDevices,
    });
  });

  // 6. POST /api/v1/portal/test-alert (rate-limited + sanitized channel results)
  app.post('/portal/test-alert', async (c) => {
    const account = c.get('account');
    const nowSec = Math.floor(Date.now() / 1000);
    const rl = await checkRateLimit(c.env, `testalert:${account.id}`, 5, 3600, nowSec);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many test alerts sent this hour. Try again later.' }, 429);
    }

    const rawResults = await dispatchCustomerAlert(
      c.env,
      account,
      {
        deviceId: 'test-plug',
        deviceName: 'Smart Pump Watchdog Test',
        severity: 'INFO',
        type: 'BOOT_RECOVERY',
        message: 'Test alert from Smart Pump Cloud — your alert delivery is working!',
        tsEpoch: nowSec,
      },
      fetchImpl
    );
    const results = rawResults.map((r) => ({
      channel: r.channel,
      ok: r.ok,
      error: r.ok ? undefined : 'Delivery failed — verify channel settings',
    }));
    return c.json({ ok: true, results });
  });

  // 6b. Web Push (PWA) subscription management
  app.get('/portal/push/vapid-key', (c) => {
    return c.json({
      ok: true,
      configured: isVapidConfigured(c.env),
      public_key: (c.env.VAPID_PUBLIC_KEY || '').trim(),
    });
  });

  const pushSubscribeSchema = z.object({
    endpoint: z.string().min(10).max(2048),
    keys: z.object({
      p256dh: z.string().min(16).max(256),
      auth: z.string().min(8).max(128),
    }),
    user_agent: z.string().max(256).optional().default(''),
  });

  app.post('/portal/push/subscribe', async (c) => {
    const account = c.get('account');
    const raw = await c.req.json().catch(() => null);
    const parsed = pushSubscribeSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid push subscription payload' }, 400);
    }
    const urlCheck = validatePushEndpointUrl(parsed.data.endpoint);
    if (!urlCheck.ok || !urlCheck.normalized) {
      return c.json({ ok: false, error: urlCheck.error || 'Invalid push endpoint' }, 400);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const subId = generateId('push');
    await c.env.DB.prepare(
      `INSERT INTO push_subscriptions (id, owner_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         owner_id = excluded.owner_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = excluded.updated_at`
    )
      .bind(
        subId,
        account.id,
        urlCheck.normalized,
        parsed.data.keys.p256dh.trim(),
        parsed.data.keys.auth.trim(),
        parsed.data.user_agent.trim(),
        nowSec,
        nowSec
      )
      .run();

    const cntRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE owner_id = ?`
    )
      .bind(account.id)
      .first<{ cnt: number }>();

    return c.json({ ok: true, subscription_count: cntRow?.cnt ?? 1 });
  });

  const pushUnsubscribeSchema = z.object({
    endpoint: z.string().min(10).max(2048),
  });

  app.post('/portal/push/unsubscribe', async (c) => {
    const account = c.get('account');
    const raw = await c.req.json().catch(() => null);
    const parsed = pushUnsubscribeSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid unsubscribe payload' }, 400);
    }

    await c.env.DB.prepare(
      `DELETE FROM push_subscriptions WHERE owner_id = ? AND endpoint = ?`
    )
      .bind(account.id, parsed.data.endpoint.trim())
      .run();

    const cntRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE owner_id = ?`
    )
      .bind(account.id)
      .first<{ cnt: number }>();

    return c.json({ ok: true, subscription_count: cntRow?.cnt ?? 0 });
  });

  // 7. POST /api/v1/portal/devices/:id/command (<= 220 B payload cap for ESP8266 inline commands)
  app.post('/portal/devices/:id/command', async (c) => {
    const account = c.get('account');
    const deviceId = c.req.param('id');
    const dev = await c.env.DB.prepare(
      `SELECT id FROM devices WHERE id = ? AND owner_id = ?`
    )
      .bind(deviceId, account.id)
      .first<{ id: string }>();

    if (!dev) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = portalCommandSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid command payload' }, 400);
    }

    const payloadJson = JSON.stringify(parsed.data.payload);
    if (payloadJson.length > 220) {
      return c.json(
        { ok: false, error: 'Command payload too large for device (max 220 bytes).' },
        400
      );
    }

    if (parsed.data.type === 'RELAY_ON' || parsed.data.type === 'RELAY_OFF') {
      await c.env.DB.prepare(
        `UPDATE commands
         SET status = 'EXPIRED', result_msg = 'Superseded by newer relay command'
         WHERE device_id = ?
           AND owner_id = ?
           AND status = 'PENDING'
           AND type IN ('RELAY_ON', 'RELAY_OFF')`
      )
        .bind(deviceId, account.id)
        .run();
    }

    const cmdId = generateId('cmd');
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `INSERT INTO commands (id, device_id, owner_id, type, payload_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?)`
    )
      .bind(cmdId, deviceId, account.id, parsed.data.type, payloadJson, nowSec)
      .run();

    return c.json({ ok: true, id: cmdId }, 201);
  });

  // 7b. GET /api/v1/portal/analytics — Run history time-series buckets + electricity cost
  app.get('/portal/analytics', async (c) => {
    const account = c.get('account');
    const data = await computePortalAnalytics(
      c.env,
      account,
      c.req.query('range') || '7d',
      (c.req.query('device_id') || 'ALL').trim()
    );
    return c.json(data);
  });

  // 7b2. GET /api/v1/portal/sessions.csv — safe formula-neutralized CSV export
  app.get('/portal/sessions.csv', async (c) => {
    const account = c.get('account');
    const data = await computePortalAnalytics(
      c.env,
      account,
      c.req.query('range') || '7d',
      (c.req.query('device_id') || 'ALL').trim()
    );
    const tz = data.summary.timezone || 'UTC';
    const header = [
      'started_local',
      'device_id',
      'device_name',
      'duration_sec',
      'energy_kwh',
      'estimated_cost',
      'avg_watts',
      'peak_watts',
      'stop_reason',
    ].join(',');
    const lines = [header];
    for (const s of data.sessions) {
      let localStr = String(s.start_epoch);
      try {
        localStr = new Date(s.start_epoch * 1000).toLocaleString('en-US', {
          timeZone: tz,
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });
      } catch {
        localStr = new Date(s.start_epoch * 1000).toISOString();
      }
      lines.push(
        [
          csvSafeCell(localStr),
          csvSafeCell(s.device_id),
          csvSafeCell(s.device_name || s.device_id),
          Math.round(s.duration_sec || 0),
          Number(s.energy_kwh || 0).toFixed(4),
          Number(s.cost || 0).toFixed(4),
          Math.round(s.avg_watts || 0),
          Math.round(s.peak_watts || 0),
          csvSafeCell(s.stop_reason),
        ].join(',')
      );
    }

    const safeRange = data.range.replace(/[^a-z0-9_-]/gi, '');
    return new Response(lines.join('\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="pump-run-history-${safeRange}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // 7c. PATCH /api/v1/portal/devices/:id — update plug name, appliance profile & watchdog rules
  app.patch('/portal/devices/:id', async (c) => {
    const account = c.get('account');
    const deviceId = c.req.param('id');
    const raw = await c.req.json().catch(() => null);
    const parsed = patchDeviceSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Enter valid plug settings (name 1-64 chars).' },
        400
      );
    }

    const dev = await c.env.DB.prepare(
      `SELECT id, name FROM devices WHERE id = ? AND owner_id = ?`
    )
      .bind(deviceId, account.id)
      .first<{ id: string; name: string }>();

    if (!dev) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const nextName = parsed.data.name || dev.name;
    if (parsed.data.name) {
      await c.env.DB.prepare(
        `UPDATE devices SET name = ?, updated_at = ? WHERE id = ? AND owner_id = ?`
      )
        .bind(nextName, nowSec, deviceId, account.id)
        .run();
    }

    const currentNotify = parseNotifySettings(account.notify_json, account.email);
    const prevProfile = resolveDeviceProfile(currentNotify.device_profiles, deviceId);
    const nextType = parsed.data.appliance_type
      ? sanitizeApplianceType(parsed.data.appliance_type)
      : prevProfile.appliance_type;
    const presetDefaults = APPLIANCE_PRESETS[nextType];

    const nextProfile = {
      appliance_type: nextType,
      location:
        parsed.data.location !== undefined
          ? parsed.data.location.trim().slice(0, 48)
          : prevProfile.location,
      inactivity_warn_hours:
        parsed.data.inactivity_warn_hours !== undefined
          ? parsed.data.inactivity_warn_hours
          : parsed.data.appliance_type && parsed.data.appliance_type !== prevProfile.appliance_type
            ? presetDefaults.inactivity_warn_hours
            : prevProfile.inactivity_warn_hours,
      short_cycle_limit_hr:
        parsed.data.short_cycle_limit_hr !== undefined
          ? parsed.data.short_cycle_limit_hr
          : parsed.data.appliance_type && parsed.data.appliance_type !== prevProfile.appliance_type
            ? presetDefaults.short_cycle_limit_hr
            : prevProfile.short_cycle_limit_hr,
      safe_power_lock:
        parsed.data.safe_power_lock !== undefined
          ? parsed.data.safe_power_lock
          : prevProfile.safe_power_lock,
    };

    const updatedNotify = {
      ...currentNotify,
      device_profiles: {
        ...currentNotify.device_profiles,
        [deviceId]: nextProfile,
      },
    };

    await c.env.DB.prepare(
      `UPDATE accounts SET notify_json = ?, updated_at = ? WHERE id = ?`
    )
      .bind(JSON.stringify(updatedNotify), nowSec, account.id)
      .run();

    return c.json({ ok: true, name: nextName, profile: nextProfile });
  });

  // 8. DELETE /api/v1/portal/devices/:id — remove device scoped strictly to owner & prune orphaned profile
  app.delete('/portal/devices/:id', async (c) => {
    const account = c.get('account');
    const deviceId = c.req.param('id');
    const del = await c.env.DB.prepare(
      `DELETE FROM devices WHERE id = ? AND owner_id = ?`
    )
      .bind(deviceId, account.id)
      .run();

    if ((del.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, error: 'Device not found' }, 404);
    }

    const currentNotify = parseNotifySettings(account.notify_json, account.email);
    if (currentNotify.device_profiles[deviceId]) {
      delete currentNotify.device_profiles[deviceId];
      await c.env.DB.prepare(
        `UPDATE accounts SET notify_json = ?, updated_at = ? WHERE id = ?`
      )
        .bind(JSON.stringify(currentNotify), Math.floor(Date.now() / 1000), account.id)
        .run();
    }

    return c.json({ ok: true });
  });

  // 9. POST /api/v1/portal/alerts/:id/ack
  app.post('/portal/alerts/:id/ack', async (c) => {
    const account = c.get('account');
    const alertId = Number(c.req.param('id'));
    if (!Number.isInteger(alertId) || alertId <= 0) {
      return c.json({ ok: false, error: 'Invalid alert ID' }, 400);
    }
    const upd = await c.env.DB.prepare(
      `UPDATE alerts SET acknowledged = 1 WHERE id = ? AND owner_id = ?`
    )
      .bind(alertId, account.id)
      .run();

    if ((upd.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, error: 'Alert not found' }, 404);
    }
    return c.json({ ok: true });
  });

  return app;
}
