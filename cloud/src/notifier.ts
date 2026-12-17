import {
  parseNotifySettings,
  validateOutboundWebhookUrl,
  type AccountRow,
  type CloudEnv,
} from './types.js';
import { isVapidConfigured, sendPushToAccount, type WebPushPayload } from './webpush.js';

export interface AlertDispatchPayload {
  deviceId: string;
  deviceName: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | string;
  type: string;
  message: string;
  tsEpoch: number;
}

export interface ChannelDeliveryResult {
  channel: string;
  ok: boolean;
  error?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TELEGRAM_TOKEN_RE = /^\d+:[A-Za-z0-9_-]+$/;
const FETCH_TIMEOUT_MS = 8000;

function friendlyAlertTitle(type: string, deviceName: string): string {
  const titles: Record<string, string> = {
    DEVICE_OFFLINE: `Plug Offline: ${deviceName}`,
    DEVICE_ONLINE: `Plug Back Online: ${deviceName}`,
    AUTO_SHUTOFF_MAX_TIME: `Safety Shutoff (Ran Too Long): ${deviceName}`,
    OVERCURRENT: `Safety Shutoff (Overload): ${deviceName}`,
    DRY_RUN: `Dry-Run Warning: ${deviceName}`,
    SAFE_MODE: `Safe Recovery Mode: ${deviceName}`,
    BOOT_RECOVERY: `Unexpected Restart: ${deviceName}`,
    SHORT_CYCLING: `Short-Cycling Alert: ${deviceName}`,
    INACTIVITY: `No Recent Activity: ${deviceName}`,
    MOTOR_DRIFT: `Motor Power Drift: ${deviceName}`,
    STORM_SURGE: `High Activity Surge: ${deviceName}`,
    PUMP_STARTED: `Pump Started: ${deviceName}`,
    PUMP_STOPPED: `Pump Stopped: ${deviceName}`,
    PUMP_STATE_CHANGED: `Pump Status Changed: ${deviceName}`,
  };
  return titles[type] || `${type}: ${deviceName}`;
}

function formatLocalTimestamp(epochSec: number, timezone: string): string {
  try {
    return new Date(epochSec * 1000).toLocaleString('en-CA', {
      timeZone: timezone || 'America/Edmonton',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return new Date(epochSec * 1000).toISOString();
  }
}

function encodeRfc2047IfNonAscii(text: string): string {
  if (/^[\x20-\x7E]*$/.test(text)) {
    return text;
  }
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `=?UTF-8?B?${btoa(bin)}?=`;
}

async function sendResendEmail(
  env: CloudEnv,
  toAddresses: string[],
  subject: string,
  text: string,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; error?: string }> {
  if (!env.RESEND_API_KEY) {
    return { ok: false, error: 'Server RESEND_API_KEY secret is not configured' };
  }
  const from = env.RESEND_FROM || 'Smart Pump Alerts <onboarding@resend.dev>';
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: toAddresses,
        subject,
        text,
      }),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status} ${errTxt.slice(0, 80)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function dispatchCustomerAlert(
  env: CloudEnv,
  account: Pick<AccountRow, 'email' | 'timezone' | 'notify_json'> & { id?: string },
  alert: AlertDispatchPayload,
  fetchImpl: typeof fetch = fetch
): Promise<ChannelDeliveryResult[]> {
  const notify = parseNotifySettings(account.notify_json, account.email);
  const title = friendlyAlertTitle(alert.type, alert.deviceName);
  const localTime = formatLocalTimestamp(alert.tsEpoch, account.timezone);
  const fullText = `[${alert.severity}] ${title}\n${alert.message}\nDevice: ${alert.deviceId}\nLocal Time: ${localTime}`;

  const tasks: Array<Promise<ChannelDeliveryResult>> = [];

  // 1. Email via Resend REST API (Primary + Secondary Emergency Contact sent independently)
  const primaryList = Array.from(
    new Set(
      (notify.email_to || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => EMAIL_RE.test(s))
    )
  );
  const primarySet = new Set(primaryList.map((e) => e.toLowerCase()));
  const isEmergency = alert.severity === 'WARNING' || alert.severity === 'CRITICAL';
  const secondaryList = isEmergency
    ? Array.from(
        new Set(
          (notify.secondary_email || '')
            .split(',')
            .map((s) => s.trim())
            .filter((s) => EMAIL_RE.test(s) && !primarySet.has(s.toLowerCase()))
        )
      )
    : [];

  if (notify.email_enabled && (primaryList.length > 0 || secondaryList.length > 0)) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const subject = `[${alert.severity}] ${title}`;
        const outcomes: Array<{ ok: boolean; error?: string }> = [];
        if (primaryList.length > 0) {
          outcomes.push(await sendResendEmail(env, primaryList, subject, fullText, fetchImpl));
        }
        if (secondaryList.length > 0) {
          outcomes.push(await sendResendEmail(env, secondaryList, subject, fullText, fetchImpl));
        }
        const anyOk = outcomes.some((o) => o.ok);
        const firstErr = outcomes.find((o) => !o.ok)?.error;
        if (!anyOk) {
          return { channel: 'email', ok: false, error: firstErr || 'Email delivery failed' };
        }
        return { channel: 'email', ok: true };
      })()
    );
  }

  // 2. SMS via Twilio REST API
  if (notify.sms_enabled && notify.sms_to.trim()) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) {
          return {
            channel: 'sms',
            ok: false,
            error: 'Server TWILIO_* secrets are not configured',
          };
        }
        try {
          const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
            env.TWILIO_ACCOUNT_SID
          )}/Messages.json`;
          const body = new URLSearchParams({
            To: notify.sms_to.trim(),
            From: env.TWILIO_FROM,
            Body: `${title} — ${alert.message} (${localTime})`.slice(0, 300),
          });
          const auth = btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`);
          const res = await fetchImpl(url, {
            method: 'POST',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: {
              Authorization: `Basic ${auth}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
          });
          if (!res.ok) {
            return { channel: 'sms', ok: false, error: `HTTP ${res.status}` };
          }
          return { channel: 'sms', ok: true };
        } catch (err) {
          return { channel: 'sms', ok: false, error: String(err) };
        }
      })()
    );
  }

  // 3. ntfy Mobile Push
  if (notify.ntfy_enabled && notify.ntfy_topic.trim()) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const baseRaw = (notify.ntfy_url || 'https://ntfy.sh').replace(/\/+$/, '');
        const check = validateOutboundWebhookUrl(baseRaw, 'ntfy');
        if (!check.ok || !check.normalized) {
          return { channel: 'ntfy', ok: false, error: check.error || 'Invalid ntfy URL' };
        }
        const base = check.normalized.replace(/\/+$/, '');
        const topic = encodeURIComponent(notify.ntfy_topic.trim());
        const priority =
          alert.severity === 'CRITICAL' ? 'urgent' : alert.severity === 'WARNING' ? 'high' : 'default';
        try {
          const res = await fetchImpl(`${base}/${topic}`, {
            method: 'POST',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              Title: encodeRfc2047IfNonAscii(title),
              Priority: priority,
            },
            body: fullText,
          });
          if (!res.ok) return { channel: 'ntfy', ok: false, error: `HTTP ${res.status}` };
          return { channel: 'ntfy', ok: true };
        } catch (err) {
          return { channel: 'ntfy', ok: false, error: String(err) };
        }
      })()
    );
  }

  // 4. Discord Webhook
  if (notify.discord_enabled && notify.discord_webhook_url.trim()) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const check = validateOutboundWebhookUrl(notify.discord_webhook_url.trim(), 'discord');
        if (!check.ok || !check.normalized) {
          return { channel: 'discord', ok: false, error: check.error || 'Invalid Discord webhook URL' };
        }
        try {
          const color =
            alert.severity === 'CRITICAL' ? 0xef4444 : alert.severity === 'WARNING' ? 0xf59e0b : 0x10b981;
          const res = await fetchImpl(check.normalized, {
            method: 'POST',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              embeds: [
                {
                  title,
                  description: alert.message,
                  color,
                  footer: { text: `${alert.deviceId} • ${localTime}` },
                },
              ],
            }),
          });
          if (!res.ok) return { channel: 'discord', ok: false, error: `HTTP ${res.status}` };
          return { channel: 'discord', ok: true };
        } catch (err) {
          return { channel: 'discord', ok: false, error: String(err) };
        }
      })()
    );
  }

  // 5. Telegram Bot API (literal colon preserved — do NOT encodeURIComponent token)
  if (
    notify.telegram_enabled &&
    notify.telegram_bot_token.trim() &&
    notify.telegram_chat_id.trim()
  ) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const token = notify.telegram_bot_token.trim();
        if (!TELEGRAM_TOKEN_RE.test(token)) {
          return { channel: 'telegram', ok: false, error: 'Invalid Telegram bot token format' };
        }
        try {
          const url = `https://api.telegram.org/bot${token}/sendMessage`;
          const res = await fetchImpl(url, {
            method: 'POST',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: notify.telegram_chat_id.trim(),
              text: fullText,
            }),
          });
          if (!res.ok) return { channel: 'telegram', ok: false, error: `HTTP ${res.status}` };
          return { channel: 'telegram', ok: true };
        } catch (err) {
          return { channel: 'telegram', ok: false, error: String(err) };
        }
      })()
    );
  }

  // 6. Generic JSON Webhook
  if (notify.webhook_enabled && notify.webhook_url.trim()) {
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const check = validateOutboundWebhookUrl(notify.webhook_url.trim(), 'webhook');
        if (!check.ok || !check.normalized) {
          return { channel: 'webhook', ok: false, error: check.error || 'Invalid webhook URL' };
        }
        try {
          const res = await fetchImpl(check.normalized, {
            method: 'POST',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...alert,
              title,
              local_time: localTime,
            }),
          });
          if (!res.ok) return { channel: 'webhook', ok: false, error: `HTTP ${res.status}` };
          return { channel: 'webhook', ok: true };
        } catch (err) {
          return { channel: 'webhook', ok: false, error: String(err) };
        }
      })()
    );
  }

  // 7. Web Push (PWA)
  if (account.id && notify.push_enabled && notify.push_on_alerts && isVapidConfigured(env)) {
    const ownerId = account.id;
    tasks.push(
      (async (): Promise<ChannelDeliveryResult> => {
        const res = await sendPushToAccount(
          env,
          ownerId,
          {
            title,
            body: alert.message,
            tag: `alert-${alert.deviceId}-${alert.type}`,
            url: '/?tab=alerts',
            deviceId: alert.deviceId,
            type: alert.type,
            severity: alert.severity,
            tsEpoch: alert.tsEpoch,
          },
          { urgency: alert.severity === 'CRITICAL' || alert.severity === 'WARNING' ? 'high' : 'normal' },
          fetchImpl
        );
        if (res.total === 0) {
          return { channel: 'web_push', ok: false, error: 'No subscribed phones/browsers' };
        }
        return {
          channel: 'web_push',
          ok: res.sent > 0,
          error: res.sent > 0 ? undefined : 'Push delivery failed',
        };
      })()
    );
  }

  return Promise.all(tasks);
}

export async function dispatchStatusPush(
  env: CloudEnv,
  ownerId: string,
  account: Pick<AccountRow, 'email' | 'notify_json'>,
  payload: WebPushPayload,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const notify = parseNotifySettings(account.notify_json, account.email);
  if (!notify.push_enabled || !notify.push_on_status_change || !isVapidConfigured(env)) {
    return;
  }
  await sendPushToAccount(
    env,
    ownerId,
    {
      ...payload,
      url: payload.url || '/?tab=overview',
    },
    { urgency: 'normal' },
    fetchImpl
  );
}
