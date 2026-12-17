import nodemailer from 'nodemailer';
import type { GlobalAppSettings } from '../db/index.js';

export interface NotificationPayload {
  deviceId: string;
  deviceName: string;
  severity: string;
  type: string;
  message: string;
  tsEpoch: number;
}

export interface ReportDispatchPayload {
  title: string;
  period: 'daily' | 'weekly' | 'monthly';
  textBody: string;
  htmlBody: string;
  tsEpoch: number;
}

export interface DispatchResult {
  provider: string;
  ok: boolean;
  error?: string;
}

const SEVERITY_RANK: Record<string, number> = {
  INFO: 0,
  WARNING: 1,
  CRITICAL: 2,
};

const WEBHOOK_TIMEOUT_MS = 8000;

export function validateOutboundUrl(rawUrl: string, allowPrivate = false): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      host === 'metadata.google.internal'
    ) {
      return null;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
      if (a === 127 || a === 0 || (a === 169 && b === 254)) return null;
      if (!allowPrivate && process.env.ALLOW_PRIVATE_WEBHOOKS !== 'true') {
        if (
          a === 10 ||
          (a === 192 && b === 168) ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 100 && b >= 64 && b <= 127)
        ) {
          return null;
        }
      }
    } else if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return null;
    } else if (!allowPrivate && process.env.ALLOW_PRIVATE_WEBHOOKS !== 'true') {
      if (host.endsWith('.local') || host.endsWith('.internal')) return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

function encodeRfc2047Title(raw: string): string {
  const clean = raw.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function formatLocalDateTime(epochSec: number, timezone: string): string {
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
    return new Date(epochSec * 1000).toISOString();
  }
}

function shouldSendAlert(settings: GlobalAppSettings, payload: NotificationPayload): boolean {
  const sub = settings.alert_subscriptions;
  if (!sub) return true;
  const minRank = SEVERITY_RANK[sub.min_severity] ?? 0;
  const curRank = SEVERITY_RANK[payload.severity] ?? 0;
  if (curRank < minRank) return false;
  const typeMap = sub.enabled_types as Record<string, boolean> | undefined;
  if (typeMap && payload.type in typeMap && !typeMap[payload.type]) {
    return false;
  }
  return true;
}

export async function dispatchAlertNotifications(
  settings: GlobalAppSettings,
  payload: NotificationPayload,
  opts: { bypassFilter?: boolean } = {}
): Promise<DispatchResult[]> {
  if (!opts.bypassFilter && !shouldSendAlert(settings, payload)) {
    return [];
  }

  const results: DispatchResult[] = [];
  const title = `[${payload.severity}] ${payload.deviceName}: ${payload.type}`;
  const localTime = formatLocalDateTime(payload.tsEpoch, settings.timezone);
  const iso = new Date(payload.tsEpoch * 1000).toISOString();
  const body = `${payload.message}\nDevice: ${payload.deviceName} (${payload.deviceId})\nLocal Time (${settings.timezone}): ${localTime}`;
  const wh = settings.webhooks;

  // 1. ntfy
  if (wh.ntfy.enabled && wh.ntfy.url && wh.ntfy.topic) {
    try {
      const safeBase = validateOutboundUrl(wh.ntfy.url, true);
      if (!safeBase) {
        results.push({ provider: 'ntfy', ok: false, error: 'Blocked ntfy URL' });
      } else {
        const base = safeBase.replace(/\/+$/, '');
        const headers: Record<string, string> = {
          Title: encodeRfc2047Title(title),
          Priority: payload.severity === 'CRITICAL' ? 'urgent' : 'default',
          Tags: payload.severity === 'CRITICAL' ? 'rotating_light,zap' : 'warning',
        };
        if (wh.ntfy.token) headers.Authorization = `Bearer ${wh.ntfy.token}`;
        const res = await fetch(`${base}/${encodeURIComponent(wh.ntfy.topic)}`, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        results.push({ provider: 'ntfy', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      }
    } catch (err) {
      results.push({ provider: 'ntfy', ok: false, error: String(err) });
    }
  }

  // 2. Pushover
  if (wh.pushover.enabled && wh.pushover.appToken && wh.pushover.userKey) {
    try {
      const res = await fetch('https://api.pushover.net/1/messages.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: wh.pushover.appToken,
          user: wh.pushover.userKey,
          title,
          message: body,
          priority: payload.severity === 'CRITICAL' ? 1 : 0,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      results.push({ provider: 'pushover', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
    } catch (err) {
      results.push({ provider: 'pushover', ok: false, error: String(err) });
    }
  }

  // 3. Discord Webhook
  if (wh.discord.enabled && wh.discord.webhookUrl) {
    try {
      const safeUrl = validateOutboundUrl(wh.discord.webhookUrl, false);
      if (!safeUrl) {
        results.push({ provider: 'discord', ok: false, error: 'Blocked Discord webhook URL' });
      } else {
        const color =
          payload.severity === 'CRITICAL'
            ? 0xef4444
            : payload.severity === 'WARNING'
              ? 0xf59e0b
              : 0x38bdf8;
        const res = await fetch(safeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [
              {
                title,
                description: payload.message,
                color,
                fields: [
                  { name: 'Device', value: `${payload.deviceName} (${payload.deviceId})`, inline: true },
                  { name: 'Type', value: payload.type, inline: true },
                  { name: `Local Time (${settings.timezone})`, value: localTime, inline: false },
                ],
                timestamp: iso,
              },
            ],
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        results.push({ provider: 'discord', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      }
    } catch (err) {
      results.push({ provider: 'discord', ok: false, error: String(err) });
    }
  }

  // 4. Telegram Bot API
  if (wh.telegram.enabled && wh.telegram.botToken && wh.telegram.chatId) {
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(wh.telegram.botToken.trim())) {
      results.push({ provider: 'telegram', ok: false, error: 'Invalid Telegram bot token format' });
    } else {
      try {
        const res = await fetch(
          `https://api.telegram.org/bot${wh.telegram.botToken.trim()}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: wh.telegram.chatId,
              text: `${title}\n\n${body}`,
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
          }
        );
        results.push({ provider: 'telegram', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      } catch (err) {
        results.push({ provider: 'telegram', ok: false, error: String(err) });
      }
    }
  }

  // 5. SMTP Email (supports comma-separated subscriber emails in `to`)
  if (wh.smtp.enabled && wh.smtp.host && wh.smtp.to) {
    try {
      const transporter = nodemailer.createTransport({
        host: wh.smtp.host,
        port: wh.smtp.port || 587,
        secure: Boolean(wh.smtp.secure),
        connectionTimeout: WEBHOOK_TIMEOUT_MS,
        greetingTimeout: WEBHOOK_TIMEOUT_MS,
        socketTimeout: 10000,
        auth: wh.smtp.user ? { user: wh.smtp.user, pass: wh.smtp.pass } : undefined,
      });
      await transporter.sendMail({
        from: wh.smtp.from || wh.smtp.user || 'pump-monitor@localhost',
        to: wh.smtp.to,
        subject: title,
        text: body,
      });
      results.push({ provider: 'smtp', ok: true });
    } catch (err) {
      results.push({ provider: 'smtp', ok: false, error: String(err) });
    }
  }

  return results;
}

export async function dispatchReportNotifications(
  settings: GlobalAppSettings,
  report: ReportDispatchPayload
): Promise<DispatchResult[]> {
  const results: DispatchResult[] = [];
  const wh = settings.webhooks;
  const ch = settings.reports.channels;
  const iso = new Date(report.tsEpoch * 1000).toISOString();

  if (ch.ntfy && wh.ntfy.enabled && wh.ntfy.url && wh.ntfy.topic) {
    try {
      const safeBase = validateOutboundUrl(wh.ntfy.url, true);
      if (!safeBase) {
        results.push({ provider: 'ntfy', ok: false, error: 'Blocked ntfy URL' });
      } else {
        const base = safeBase.replace(/\/+$/, '');
        const headers: Record<string, string> = {
          Title: encodeRfc2047Title(report.title),
          Priority: 'default',
          Tags: 'bar_chart,zap',
        };
        if (wh.ntfy.token) headers.Authorization = `Bearer ${wh.ntfy.token}`;
        const res = await fetch(`${base}/${encodeURIComponent(wh.ntfy.topic)}`, {
          method: 'POST',
          headers,
          body: report.textBody,
          redirect: 'error',
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        results.push({ provider: 'ntfy', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      }
    } catch (err) {
      results.push({ provider: 'ntfy', ok: false, error: String(err) });
    }
  }

  if (ch.pushover && wh.pushover.enabled && wh.pushover.appToken && wh.pushover.userKey) {
    try {
      const res = await fetch('https://api.pushover.net/1/messages.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: wh.pushover.appToken,
          user: wh.pushover.userKey,
          title: report.title,
          message: report.textBody.slice(0, 1024),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      results.push({ provider: 'pushover', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
    } catch (err) {
      results.push({ provider: 'pushover', ok: false, error: String(err) });
    }
  }

  if (ch.discord && wh.discord.enabled && wh.discord.webhookUrl) {
    try {
      const safeUrl = validateOutboundUrl(wh.discord.webhookUrl, false);
      if (!safeUrl) {
        results.push({ provider: 'discord', ok: false, error: 'Blocked Discord webhook URL' });
      } else {
        const res = await fetch(safeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [
              {
                title: report.title,
                description: report.textBody.slice(0, 4000),
                color: 0x22c55e,
                timestamp: iso,
              },
            ],
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        results.push({ provider: 'discord', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      }
    } catch (err) {
      results.push({ provider: 'discord', ok: false, error: String(err) });
    }
  }

  if (ch.telegram && wh.telegram.enabled && wh.telegram.botToken && wh.telegram.chatId) {
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(wh.telegram.botToken.trim())) {
      results.push({ provider: 'telegram', ok: false, error: 'Invalid Telegram bot token format' });
    } else {
      try {
        const res = await fetch(
          `https://api.telegram.org/bot${wh.telegram.botToken.trim()}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: wh.telegram.chatId,
              text: `${report.title}\n\n${report.textBody}`.slice(0, 4096),
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
          }
        );
        results.push({ provider: 'telegram', ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` });
      } catch (err) {
        results.push({ provider: 'telegram', ok: false, error: String(err) });
      }
    }
  }

  if (ch.smtp && wh.smtp.enabled && wh.smtp.host && wh.smtp.to) {
    try {
      const transporter = nodemailer.createTransport({
        host: wh.smtp.host,
        port: wh.smtp.port || 587,
        secure: Boolean(wh.smtp.secure),
        connectionTimeout: WEBHOOK_TIMEOUT_MS,
        greetingTimeout: WEBHOOK_TIMEOUT_MS,
        socketTimeout: 10000,
        auth: wh.smtp.user ? { user: wh.smtp.user, pass: wh.smtp.pass } : undefined,
      });
      await transporter.sendMail({
        from: wh.smtp.from || wh.smtp.user || 'pump-monitor@localhost',
        to: wh.smtp.to,
        subject: report.title,
        text: report.textBody,
        html: report.htmlBody,
      });
      results.push({ provider: 'smtp', ok: true });
    } catch (err) {
      results.push({ provider: 'smtp', ok: false, error: String(err) });
    }
  }

  return results;
}
