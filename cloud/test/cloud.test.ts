import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createCloudApp } from '../src/app.js';
import { ianaToPosixTz, isValidIanaTimezone, type CloudEnv } from '../src/types.js';
import {
  pruneOldCloudRecords,
  runOfflineWatchdog,
  runProactiveInsightAlerts,
} from '../src/watchdog.js';
import { createMockD1 } from './mockD1.js';

const MIGRATION_PATHS = [
  path.resolve(import.meta.dirname, '..', 'migrations', '0001_init.sql'),
  path.resolve(import.meta.dirname, '..', 'migrations', '0002_hardening.sql'),
  path.resolve(import.meta.dirname, '..', 'migrations', '0003_web_push.sql'),
];
const TEST_SESSION_SECRET = 'test-session-secret-with-at-least-32-chars-ok';

interface RecordedFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

test('Cloudflare Workers MVP: multi-tenant isolation, 6-digit pairing, alert relay & dead-plug watchdog', async () => {
  const db = createMockD1(MIGRATION_PATHS);
  const fetchCalls: RecordedFetch[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    fetchCalls.push({
      url,
      method: init?.method || 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return new Response(JSON.stringify({ id: 'mock_ok' }), { status: 200 });
  };

  const env: CloudEnv = {
    DB: db,
    APP_NAME: 'Smart Pump Cloud',
    PUBLIC_BASE_URL: 'https://cloud.smartpump.test',
    SESSION_SECRET: TEST_SESSION_SECRET,
    DEFAULT_OFFLINE_TIMEOUT_SEC: '300',
    RESEND_API_KEY: 're_test_key',
    RESEND_FROM: 'Alerts <alerts@smartpump.test>',
    TWILIO_ACCOUNT_SID: 'ACtest123',
    TWILIO_AUTH_TOKEN: 'tw_secret',
    TWILIO_FROM: '+15550001111',
  };

  const app = createCloudApp({ fetchImpl: mockFetch });
  const req = (urlPath: string, init?: RequestInit) =>
    app.request(`https://cloud.smartpump.test${urlPath}`, init, env);

  try {
    // 0. Health, Root UI autocomplete & Global POSIX TZ mapping
    const health = await req('/health');
    assert.equal(health.status, 200);
    const root = await req('/');
    assert.equal(root.status, 200);
    assert.ok((root.headers.get('cache-control') || '').includes('stale-while-revalidate'));
    const html = await root.text();
    assert.ok(html.includes('Smart Pump Cloud'));
    assert.ok(html.includes('viewport-fit=cover'));
    assert.ok(html.includes('spm_theme_mode'));
    assert.ok(html.includes('isNightHour'));
    assert.ok(html.includes('ensureTzList'));
    assert.ok(html.includes('<datalist id="tzList"></datalist>'));
    assert.ok(html.includes('supportedValuesOf'));
    assert.ok(html.includes('chartSvgWrap'));
    assert.ok(html.includes('kpiPeriodCost'));
    assert.ok(html.includes('tab-energy'));
    assert.ok(html.includes('bottomNav'));
    assert.ok(html.includes('plugBillList'));
    assert.ok(html.includes('histCards'));
    assert.ok(html.includes('fleetBanner'));
    assert.ok(html.includes('profileModal'));
    assert.ok(html.includes('cutModal'));
    assert.ok(html.includes('loginForm'));
    assert.ok(html.includes('registerForm'));
    assert.ok(!html.includes('preserveAspectRatio="none"'));
    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
    assert.equal(scripts.length, 2);
    for (const m of scripts) {
      new Function(m[1]);
    }

    assert.equal(ianaToPosixTz('America/Edmonton'), 'MST7MDT,M3.2.0,M11.1.0');
    assert.equal(ianaToPosixTz('Asia/Ho_Chi_Minh'), 'ICT-7');
    assert.equal(ianaToPosixTz('America/Bogota'), 'UTC5');
    assert.equal(isValidIanaTimezone('Invalid/Mars_City'), false);

    // 1. Register two isolated accounts (A and B)
    const regA = await req('/api/v1/account/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', timezone: 'America/Edmonton' }),
    });
    assert.equal(regA.status, 201);
    const aJson = (await regA.json()) as { status_token: string; portal_url: string };
    assert.ok(aJson.status_token.startsWith('spms_'));
    assert.ok(aJson.portal_url.startsWith('https://cloud.smartpump.test/?token='));

    const regB = await req('/api/v1/account/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', timezone: 'America/Toronto' }),
    });
    assert.equal(regB.status, 201);
    const bJson = (await regB.json()) as { status_token: string };

    // Duplicate email rejected with 409 (never leaks token)
    const regDup = await req('/api/v1/account/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.equal(regDup.status, 409);

    // Unauthorized portal access rejected with 401
    const unauth = await req('/api/v1/portal/state');
    assert.equal(unauth.status, 401);
    const badTok = await req('/api/v1/portal/state', {
      headers: { Authorization: 'Bearer spms_invalid' },
    });
    assert.equal(badTok.status, 401);

    // Configure Email + SMS + ntfy on Alice's account
    const putSet = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({
        timezone: 'America/Edmonton',
        offline_timeout_sec: 120,
        notify: {
          email_enabled: true,
          email_to: 'alice@example.com',
          sms_enabled: true,
          sms_to: '+15559998888',
          ntfy_enabled: true,
          ntfy_url: 'https://ntfy.sh',
          ntfy_topic: 'alice-sump-alert',
          discord_enabled: false,
          discord_webhook_url: '',
          telegram_enabled: false,
          telegram_bot_token: '',
          telegram_chat_id: '',
          webhook_enabled: false,
          webhook_url: '',
        },
      }),
    });
    assert.equal(putSet.status, 200);

    // 2. 6-Digit Pairing Code Flow
    const codeRes = await req('/api/v1/portal/pair-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({ name: 'Basement Sump Pump' }),
    });
    assert.equal(codeRes.status, 201);
    const codeData = (await codeRes.json()) as {
      code: string;
      formatted_code: string;
      server_url: string;
    };
    assert.equal(codeData.code.length, 6);
    assert.equal(codeData.server_url, 'https://cloud.smartpump.test');

    // Device claims 6-digit code
    const claimRes = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: codeData.formatted_code,
        device_id: 's31-alice-01',
        board: 'sonoff_s31',
        firmware_version: '1.0.7-ota',
      }),
    });
    assert.equal(claimRes.status, 200);
    const claimData = (await claimRes.json()) as {
      ok: boolean;
      device_id: string;
      device_name: string;
      api_key: string;
      backend_url: string;
      timezone_posix: string;
    };
    assert.equal(claimData.device_id, 's31-alice-01');
    assert.equal(claimData.device_name, 'Basement Sump Pump');
    assert.equal(claimData.timezone_posix, 'MST7MDT,M3.2.0,M11.1.0');
    assert.ok(claimData.api_key.startsWith('spm_'));

    // Single-use replay rejected with 409
    const replay = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: codeData.code, device_id: 's31-evil' }),
    });
    assert.equal(replay.status, 409);

    // Portal polling confirms claimed status
    const pollCode = await req(`/api/v1/portal/pair-code/${codeData.code}`, {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(((await pollCode.json()) as { status: string }).status, 'claimed');

    // 3. Multi-Tenant Isolation: Bob cannot view, command, or delete Alice's plug
    const bobState = await req('/api/v1/portal/state', {
      headers: { Authorization: `Bearer ${bJson.status_token}` },
    });
    assert.equal(((await bobState.json()) as { devices: unknown[] }).devices.length, 0);

    const bobCmd = await req('/api/v1/portal/devices/s31-alice-01/command', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bJson.status_token}`,
      },
      body: JSON.stringify({ type: 'RELAY_OFF' }),
    });
    assert.equal(bobCmd.status, 404);

    const bobDel = await req('/api/v1/portal/devices/s31-alice-01', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bJson.status_token}` },
    });
    assert.equal(bobDel.status, 404);

    // 3b. Updating Alice's timezone auto-syncs UPDATE_CONFIG { timezone_posix } strictly to Alice's plugs
    const badTzRes = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({
        timezone: 'Invalid/Nowhere',
        offline_timeout_sec: 120,
        notify: {
          email_enabled: true,
          email_to: 'alice@example.com',
          sms_enabled: true,
          sms_to: '+15559998888',
          ntfy_enabled: true,
          ntfy_url: 'https://ntfy.sh',
          ntfy_topic: 'alice-sump-alert',
          discord_enabled: false,
          discord_webhook_url: '',
          telegram_enabled: false,
          telegram_bot_token: '',
          telegram_chat_id: '',
          webhook_enabled: false,
          webhook_url: '',
        },
      }),
    });
    assert.equal(badTzRes.status, 400);

    const tzChangeRes = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({
        timezone: 'Asia/Ho_Chi_Minh',
        offline_timeout_sec: 120,
        electricity_rate_per_kwh: 0.22,
        currency: 'USD',
        notify: {
          email_enabled: true,
          email_to: 'alice@example.com',
          sms_enabled: true,
          sms_to: '+15559998888',
          ntfy_enabled: true,
          ntfy_url: 'https://ntfy.sh',
          ntfy_topic: 'alice-sump-alert',
          discord_enabled: false,
          discord_webhook_url: '',
          telegram_enabled: false,
          telegram_bot_token: '',
          telegram_chat_id: '',
          webhook_enabled: false,
          webhook_url: '',
        },
      }),
    });
    assert.equal(tzChangeRes.status, 200);
    const tzChangeJson = (await tzChangeRes.json()) as {
      ok: boolean;
      synced_devices: number;
      timezone_posix: string;
    };
    assert.equal(tzChangeJson.synced_devices, 1);
    assert.equal(tzChangeJson.timezone_posix, 'ICT-7');

    // Rename device scoped to owner
    const bobRename = await req('/api/v1/portal/devices/s31-alice-01', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bJson.status_token}`,
      },
      body: JSON.stringify({ name: 'Hijacked Pump' }),
    });
    assert.equal(bobRename.status, 404);

    const aliceRename = await req('/api/v1/portal/devices/s31-alice-01', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({ name: 'Main Basement Sump' }),
    });
    assert.equal(aliceRename.status, 200);

    // 4. Firmware Contract: Command Queue (supersedes older PENDING relay cmd) -> Inline Telemetry Delivery -> ACK + Instant Relay Sync
    const aliceCmdSuperseded = await req('/api/v1/portal/devices/s31-alice-01/command', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({ type: 'RELAY_ON', payload: {} }),
    });
    assert.equal(aliceCmdSuperseded.status, 201);

    const aliceCmd = await req('/api/v1/portal/devices/s31-alice-01/command', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aJson.status_token}`,
      },
      body: JSON.stringify({ type: 'RELAY_OFF', payload: {} }),
    });
    assert.equal(aliceCmd.status, 201);
    const cmdId = ((await aliceCmd.json()) as { id: string }).id;

    const pendingStateRes = await req('/api/v1/portal/state', {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(pendingStateRes.status, 200);
    const pendingState = (await pendingStateRes.json()) as {
      devices: Array<{
        last_relay_on: boolean;
        pending_command: { id: string; type: string; status: string } | null;
      }>;
    };
    assert.equal(pendingState.devices[0].pending_command?.id, cmdId);
    assert.equal(pendingState.devices[0].pending_command?.type, 'RELAY_OFF');
    assert.equal(pendingState.devices[0].pending_command?.status, 'PENDING');

    const telRes = await req('/api/v1/devices/s31-alice-01/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({
        ts_epoch: Math.floor(Date.now() / 1000),
        uptime_sec: 120,
        board: 'sonoff_s31',
        firmware_version: '1.0.7-ota',
        pump_state: 'RUNNING',
        relay_on: true,
        voltage_v: 118.6,
        current_a: 7.4,
        power_w: 840.2,
        apparent_va: 877.6,
        power_factor: 0.96,
        current_run_sec: 18,
        lifetime_kwh: 1.25,
        daily_kwh: 0.14,
        rssi_dbm: -68,
        free_heap_bytes: 20500,
        queued_sessions: 0,
      }),
    });
    assert.equal(telRes.status, 200);
    const telJson = (await telRes.json()) as {
      ok: boolean;
      server_epoch: number;
      commands: Array<{ id: string; type: string; payload: { timezone_posix?: string } }>;
    };
    assert.equal(telJson.commands.length, 2);
    assert.equal(telJson.commands[0].type, 'UPDATE_CONFIG');
    assert.equal(telJson.commands[0].payload.timezone_posix, 'ICT-7');
    assert.equal(telJson.commands[1].id, cmdId);
    assert.equal(telJson.commands[1].type, 'RELAY_OFF');

    // Ack the auto-queued timezone sync command before proceeding
    const ackTz = await req(`/api/v1/devices/s31-alice-01/commands/${telJson.commands[0].id}/ack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({ status: 'SUCCESS', message: 'TZ updated' }),
    });
    assert.equal(ackTz.status, 200);

    const ackRes = await req(`/api/v1/devices/s31-alice-01/commands/${cmdId}/ack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({ status: 'SUCCESS', message: 'Relay off' }),
    });
    assert.equal(ackRes.status, 200);

    // ACKing RELAY_OFF immediately updates last_relay_on, clears pending_command, and records last_relay_command
    const syncedStateRes = await req('/api/v1/portal/state', {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(syncedStateRes.status, 200);
    const syncedState = (await syncedStateRes.json()) as {
      devices: Array<{
        last_relay_on: boolean;
        pending_command: unknown;
        last_relay_command: { id: string; type: string; status: string } | null;
      }>;
    };
    assert.equal(syncedState.devices[0].last_relay_on, false);
    assert.equal(syncedState.devices[0].pending_command, null);
    assert.equal(syncedState.devices[0].last_relay_command?.id, cmdId);
    assert.equal(syncedState.devices[0].last_relay_command?.type, 'RELAY_OFF');
    assert.equal(syncedState.devices[0].last_relay_command?.status, 'SUCCESS');

    // Idempotent session ingestion (201 then 200 duplicate:true)
    const sessionBody = JSON.stringify({
      event_id: 's31-alice-01-1795760000-1',
      start_epoch: 1795759900,
      end_epoch: 1795760000,
      duration_sec: 100,
      energy_wh: 23.4,
      avg_watts: 842.4,
      peak_watts: 910,
      peak_amps: 10.2,
      avg_voltage: 118.4,
      stop_reason: 'NORMAL',
    });
    const sess1 = await req('/api/v1/devices/s31-alice-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: sessionBody,
    });
    assert.equal(sess1.status, 201);
    const sess2 = await req('/api/v1/devices/s31-alice-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: sessionBody,
    });
    assert.equal(sess2.status, 200);
    assert.equal(((await sess2.json()) as { duplicate: boolean }).duplicate, true);

    // Recent cycle inside current 24h / 7d window verifies Analytics & Electricity Cost API
    const nowSec = Math.floor(Date.now() / 1000);
    const recentSess = await req('/api/v1/devices/s31-alice-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({
        event_id: 's31-alice-01-live-cost-1',
        start_epoch: nowSec - 120,
        end_epoch: nowSec - 20,
        duration_sec: 100,
        energy_wh: 500, // 0.5 kWh * $0.22/kWh = $0.11 USD
        avg_watts: 900,
        peak_watts: 1050,
        peak_amps: 9.1,
        avg_voltage: 118.2,
        stop_reason: 'NORMAL',
      }),
    });
    assert.equal(recentSess.status, 201);

    const an7dRes = await req('/api/v1/portal/analytics?range=7d', {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(an7dRes.status, 200);
    const an7d = (await an7dRes.json()) as {
      ok: boolean;
      summary: {
        rate_per_kwh: number;
        currency: string;
        period_kwh: number;
        period_cost: number;
        period_cycles: number;
      };
      buckets: Array<{ cycles: number; cost: number }>;
      sessions: Array<{ device_name: string; cost: number }>;
    };
    assert.equal(an7d.summary.rate_per_kwh, 0.22);
    assert.equal(an7d.summary.currency, 'USD');
    assert.equal(an7d.buckets.length, 7);
    assert.ok(an7d.summary.period_cycles >= 1);
    assert.ok(an7d.summary.period_kwh >= 0.5);
    assert.ok(an7d.summary.period_cost >= 0.11);
    assert.equal(an7d.sessions[0].device_name, 'Main Basement Sump');

    const an24hRes = await req('/api/v1/portal/analytics?range=24h', {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(an24hRes.status, 200);
    const an24h = (await an24hRes.json()) as { buckets: Array<unknown> };
    assert.equal(an24h.buckets.length, 24);

    const bobAnRes = await req('/api/v1/portal/analytics?range=7d', {
      headers: { Authorization: `Bearer ${bJson.status_token}` },
    });
    assert.equal(bobAnRes.status, 200);
    const bobAn = (await bobAnRes.json()) as {
      summary: { period_cycles: number; period_cost: number };
      sessions: unknown[];
    };
    assert.equal(bobAn.summary.period_cycles, 0);
    assert.equal(bobAn.summary.period_cost, 0);
    assert.equal(bobAn.sessions.length, 0);

    // 4b. Commercial Email + Password Registration, Login & Legacy Token Migration via HttpOnly Cookies
    const carolReg = await req('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Carol',
        email: 'carol@example.com',
        password: 'SuperSecurePassword1!',
        timezone: 'America/Toronto',
      }),
    });
    assert.equal(carolReg.status, 201);
    const carolSetCookie = carolReg.headers.get('set-cookie') || '';
    assert.ok(carolSetCookie.includes('spm_session='));
    assert.ok(carolSetCookie.includes('HttpOnly'));
    const carolCookie = carolSetCookie.split(';')[0];

    const carolState = await req('/api/v1/portal/state', {
      headers: { Cookie: carolCookie },
    });
    assert.equal(carolState.status, 200);
    const carolJson = (await carolState.json()) as {
      account: { email: string; has_password: boolean };
    };
    assert.equal(carolJson.account.email, 'carol@example.com');
    assert.equal(carolJson.account.has_password, true);

    const badPassLogin = await req('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'carol@example.com', password: 'wrongpassword' }),
    });
    assert.equal(badPassLogin.status, 401);

    const goodLogin = await req('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'carol@example.com', password: 'SuperSecurePassword1!' }),
    });
    assert.equal(goodLogin.status, 200);
    assert.ok((goodLogin.headers.get('set-cookie') || '').includes('spm_session='));

    // Alice upgrades her legacy spms_ token into an HttpOnly cookie & sets a password
    const aliceTokEx = await req('/api/v1/auth/token-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: aJson.status_token }),
    });
    assert.equal(aliceTokEx.status, 200);
    const aliceCookie = (aliceTokEx.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(aliceCookie.startsWith('spm_session='));

    const aliceSetPass = await req('/api/v1/portal/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ new_password: 'AliceNewPassword99!' }),
    });
    assert.equal(aliceSetPass.status, 200);

    const alicePassLogin = await req('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'AliceNewPassword99!' }),
    });
    assert.equal(alicePassLogin.status, 200);
    const aliceNewCookie = (alicePassLogin.headers.get('set-cookie') || '').split(';')[0];

    // Setting a password invalidated Alice's old legacy spms_ token
    const oldTokCheck = await req('/api/v1/portal/state', {
      headers: { Authorization: `Bearer ${aJson.status_token}` },
    });
    assert.equal(oldTokCheck.status, 401);

    const logoutRes = await req('/api/v1/auth/logout', { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    assert.ok((logoutRes.headers.get('set-cookie') || '').includes('Max-Age=0'));

    // 4c. Universal Appliance Profile, Watchdog Insights & Secondary Emergency Contact
    const profPatch = await req('/api/v1/portal/devices/s31-alice-01', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: aliceNewCookie,
      },
      body: JSON.stringify({
        appliance_type: 'freezer',
        location: 'Lake Cabin',
        short_cycle_limit_hr: 2,
        inactivity_warn_hours: 6,
        safe_power_lock: true,
      }),
    });
    assert.equal(profPatch.status, 200);

    // Add a 2nd cycle within the last hour to trigger SHORT_CYCLING Watchdog Insight
    const scSess = await req('/api/v1/devices/s31-alice-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({
        event_id: 's31-alice-01-short-cycle-2',
        start_epoch: nowSec - 60,
        end_epoch: nowSec - 10,
        duration_sec: 50,
        energy_wh: 45,
        avg_watts: 320,
        peak_watts: 650,
        peak_amps: 5.5,
        avg_voltage: 118.5,
        stop_reason: 'NORMAL',
      }),
    });
    assert.equal(scSess.status, 201);

    // Save secondary_email and confirm device_profiles are preserved & insight triggers
    const secSet = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: aliceNewCookie,
      },
      body: JSON.stringify({
        timezone: 'Asia/Ho_Chi_Minh',
        offline_timeout_sec: 120,
        electricity_rate_per_kwh: 0.22,
        currency: 'USD',
        secondary_email: 'plumber@example.com',
        notify: {
          email_enabled: true,
          email_to: 'alice@example.com',
          sms_enabled: true,
          sms_to: '+15559998888',
          ntfy_enabled: true,
          ntfy_url: 'https://ntfy.sh',
          ntfy_topic: 'alice-sump-alert',
          discord_enabled: false,
          discord_webhook_url: '',
          telegram_enabled: false,
          telegram_bot_token: '',
          telegram_chat_id: '',
          webhook_enabled: false,
          webhook_url: '',
        },
      }),
    });
    assert.equal(secSet.status, 200);

    const insStateRes = await req('/api/v1/portal/state', {
      headers: { Cookie: aliceNewCookie },
    });
    assert.equal(insStateRes.status, 200);
    const insState = (await insStateRes.json()) as {
      account: { secondary_email: string };
      fleet_health: { status: string; locations: string[] };
      devices: Array<{
        profile: { appliance_type: string; location: string; safe_power_lock: boolean };
        insight: { health_status: string; warnings: Array<{ code: string }> };
      }>;
    };
    assert.equal(insState.account.secondary_email, 'plumber@example.com');
    assert.equal(insState.fleet_health.status, 'WATCH');
    assert.deepEqual(insState.fleet_health.locations, ['Lake Cabin']);
    assert.equal(insState.devices[0].profile.appliance_type, 'freezer');
    assert.equal(insState.devices[0].profile.location, 'Lake Cabin');
    assert.equal(insState.devices[0].profile.safe_power_lock, true);
    assert.equal(insState.devices[0].insight.health_status, 'WATCH');
    assert.ok(insState.devices[0].insight.warnings.some((w) => w.code === 'SHORT_CYCLING'));

    // 5. Safety Alert Relay (Email Primary + Secondary isolated requests + SMS + ntfy)
    fetchCalls.length = 0;
    const alertRes = await req('/api/v1/devices/s31-alice-01/alerts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({
        type: 'AUTO_SHUTOFF_MAX_TIME',
        severity: 'CRITICAL',
        ts_epoch: Math.floor(Date.now() / 1000),
        message: 'Pump exceeded 10 min limit — outlet shut off.',
      }),
    });
    assert.equal(alertRes.status, 201);
    assert.equal(fetchCalls.length, 4); // primary Resend + secondary Resend + Twilio + ntfy
    const resendCalls = fetchCalls.filter((c) => c.url === 'https://api.resend.com/emails');
    assert.equal(resendCalls.length, 2);
    assert.ok(resendCalls.some((c) => c.body.includes('alice@example.com')));
    assert.ok(resendCalls.some((c) => c.body.includes('plumber@example.com')));
    assert.ok(fetchCalls.some((c) => c.url.includes('api.twilio.com')));
    assert.ok(fetchCalls.some((c) => c.url === 'https://ntfy.sh/alice-sump-alert'));

    // Bob cannot ack Alice's alert
    const aliceState = await req('/api/v1/portal/state', {
      headers: { Cookie: aliceNewCookie },
    });
    const aliceAlerts = ((await aliceState.json()) as { alerts: Array<{ id: number }> }).alerts;
    assert.equal(aliceAlerts.length, 1);

    const bobAck = await req(`/api/v1/portal/alerts/${aliceAlerts[0].id}/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bJson.status_token}` },
    });
    assert.equal(bobAck.status, 404);

    // 6. Dead-Plug Cron Watchdog (fires ONCE when silent > 120s, plus Back Online recovery!)
    fetchCalls.length = 0;
    const futureSec = Math.floor(Date.now() / 1000) + 180;
    const wd1 = await runOfflineWatchdog(env, futureSec, mockFetch);
    assert.equal(wd1.checked, 1);
    assert.equal(wd1.alerted, 1);
    assert.equal(fetchCalls.length, 4);

    // Second Cron tick does NOT spam duplicate alerts
    fetchCalls.length = 0;
    const wd2 = await runOfflineWatchdog(env, futureSec + 60, mockFetch);
    assert.equal(wd2.checked, 0);
    assert.equal(wd2.alerted, 0);
    assert.equal(fetchCalls.length, 0);

    // Heartbeat after offline alert triggers Back Online notification (INFO -> primary email only, not secondary)
    const recoveryTel = await req('/api/v1/devices/s31-alice-01/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({
        ts_epoch: futureSec + 70,
        uptime_sec: 15,
        board: 'sonoff_s31',
        firmware_version: '1.0.7-ota',
        pump_state: 'IDLE',
        relay_on: true,
        voltage_v: 119.0,
        current_a: 0,
        power_w: 0,
        power_factor: 0,
        lifetime_kwh: 1.25,
      }),
    });
    assert.equal(recoveryTel.status, 200);
    assert.equal(fetchCalls.length, 3); // primary email + sms + ntfy (no secondary on INFO)
    assert.ok(fetchCalls.some((c) => c.body.includes('Back Online') || c.body.includes('back online')));

    // 7. Remove Plug from Portal invalidates its old API key immediately
    const delRes = await req('/api/v1/portal/devices/s31-alice-01', {
      method: 'DELETE',
      headers: { Cookie: aliceNewCookie },
    });
    assert.equal(delRes.status, 200);

    const postDelTel = await req('/api/v1/devices/s31-alice-01/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimData.api_key}`,
      },
      body: JSON.stringify({ pump_state: 'IDLE' }),
    });
    assert.equal(postDelTel.status, 401);
  } finally {
    db.close();
  }
});

test('Cloudflare Cloud Hardening: security headers, XSS removal, hijacking prevention, rate limits, Telegram, CSV & analytics', async () => {
  const db = createMockD1(MIGRATION_PATHS);
  const fetchCalls: RecordedFetch[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    fetchCalls.push({
      url,
      method: init?.method || 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const envNoSecret: CloudEnv = { DB: db, PUBLIC_BASE_URL: 'https://cloud.smartpump.test' };
  const env: CloudEnv = {
    DB: db,
    APP_NAME: 'Smart Pump <Cloud>',
    PUBLIC_BASE_URL: 'https://cloud.smartpump.test',
    SESSION_SECRET: TEST_SESSION_SECRET,
  };
  const app = createCloudApp({ fetchImpl: mockFetch });
  const req = (urlPath: string, init?: RequestInit, useEnv = env) =>
    app.request(`https://cloud.smartpump.test${urlPath}`, init, useEnv);

  try {
    // 1. Fail-closed SESSION_SECRET on non-localhost host
    const failClosedReg = await req('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({
        email: 'failclosed@example.com',
        password: 'StrongPassword123!',
        timezone: 'America/Edmonton',
      }),
    }, envNoSecret);
    assert.equal(failClosedReg.status, 500);

    // 2. Security headers & zero inline onclick XSS in portal HTML
    const home = await req('/');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.ok((home.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
    const homeHtml = await home.text();
    assert.ok(homeHtml.includes('Smart Pump &lt;Cloud&gt;'));
    assert.ok(!homeHtml.includes("openCutModal('"));
    assert.ok(!homeHtml.includes("setLocation('"));
    assert.ok(!homeHtml.includes("removePlug('"));

    const homeTok = await req('/?token=spms_secret');
    assert.equal(homeTok.headers.get('cache-control'), 'no-store');

    // 3. Register owner A + attacker B
    const regA = await req('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
      body: JSON.stringify({
        email: 'owner@example.com',
        password: 'OwnerPassword123!',
        timezone: 'America/Edmonton',
      }),
    });
    assert.equal(regA.status, 201);
    const cookieA = (regA.headers.get('set-cookie') || '').split(';')[0];

    const regB = await req('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.2' },
      body: JSON.stringify({
        email: 'attacker@example.com',
        password: 'AttackerPassword123!',
        timezone: 'America/Edmonton',
      }),
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];

    // Pair plug to A
    const cA = await (await req('/api/v1/portal/pair-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ name: "Mom's Sump Pump" }),
    })).json() as { code: string };
    const claimA = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
      body: JSON.stringify({ code: cA.code, device_id: 's31-shared-mac' }),
    });
    assert.equal(claimA.status, 200);
    const keyA = ((await claimA.json()) as { api_key: string }).api_key;

    // Cross-tenant claim of existing device_id rejected 409 without consuming attacker's code
    const cB = await (await req('/api/v1/portal/pair-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ name: 'Own Plug' }),
    })).json() as { code: string };
    const hijack = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
      body: JSON.stringify({ code: cB.code, device_id: 's31-shared-mac' }),
    });
    assert.equal(hijack.status, 409);
    // Code still works for Attacker B's own unoccupied device_id
    const claimB = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
      body: JSON.stringify({ code: cB.code, device_id: 's31-bob-own' }),
    });
    assert.equal(claimB.status, 200);
    const keyB = ((await claimB.json()) as { api_key: string }).api_key;

    // 4. Per-device (device_id, event_id) dedupe + start_epoch=0 stamping + batch endpoint
    const sessA0 = await req('/api/v1/devices/s31-shared-mac/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({
        event_id: 'shared-event-1',
        start_epoch: 0,
        end_epoch: 0,
        duration_sec: 45,
        energy_wh: 15,
        avg_watts: 600,
        peak_watts: 800,
        peak_amps: 7,
        avg_voltage: 120,
        stop_reason: 'NORMAL',
      }),
    });
    assert.equal(sessA0.status, 201);
    const sessB0 = await req('/api/v1/devices/s31-bob-own/sessions/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyB}` },
      body: JSON.stringify({
        sessions: [{
          event_id: 'shared-event-1',
          start_epoch: 0,
          end_epoch: 0,
          duration_sec: 30,
          energy_wh: 10,
          avg_watts: 500,
          peak_watts: 650,
          peak_amps: 5.5,
          avg_voltage: 119,
          stop_reason: 'NORMAL',
        }],
      }),
    });
    assert.equal(sessB0.status, 200);
    assert.equal(((await sessB0.json()) as { inserted: number }).inserted, 1);

    // Verify stamped start_epoch appears in 7d analytics AND CSV neutralizes formulas if named =CMD
    await req('/api/v1/portal/devices/s31-shared-mac', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ name: '=CMD|calc' }),
    });
    const csvRes = await req('/api/v1/portal/sessions.csv?range=7d', { headers: { Cookie: cookieA } });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("'=CMD|calc"));

    // 5. Command payload cap, LIMIT 2 & single-shot REBOOT expiry
    const bigCmd = await req('/api/v1/portal/devices/s31-shared-mac/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ type: 'UPDATE_CONFIG', payload: { wifi_ssid: 'x'.repeat(230) } }),
    });
    assert.equal(bigCmd.status, 400);

    for (const type of ['REBOOT', 'RELAY_ON', 'RELAY_OFF'] as const) {
      await req('/api/v1/portal/devices/s31-shared-mac/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ type, payload: {} }),
      });
    }
    const t1 = await (await req('/api/v1/devices/s31-shared-mac/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ pump_state: 'IDLE', relay_on: true, daily_kwh: 0.5, daily_cycles: 3 }),
    })).json() as { commands: Array<{ type: string }> };
    assert.equal(t1.commands.length, 2);
    assert.equal(t1.commands[0].type, 'REBOOT');
    // Second poll: REBOOT expired instead of causing a boot loop!
    const t2 = await (await req('/api/v1/devices/s31-shared-mac/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ pump_state: 'IDLE', relay_on: true, daily_kwh: 0.5, daily_cycles: 3 }),
    })).json() as { commands: Array<{ type: string }> };
    assert.ok(!t2.commands.some((c) => c.type === 'REBOOT'));

    // 6. SSRF rejection, Telegram literal colon & secret preservation on partial PUT settings
    const badSsrf = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        timezone: 'America/Edmonton',
        offline_timeout_sec: 300,
        notify: { webhook_enabled: true, webhook_url: 'http://169.254.169.254/latest/meta-data/' },
      }),
    });
    assert.equal(badSsrf.status, 400);

    const setTg = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        timezone: 'America/Edmonton',
        offline_timeout_sec: 300,
        notify: {
          ntfy_enabled: true,
          ntfy_topic: 'test-topic',
          telegram_enabled: true,
          telegram_bot_token: '123456:ABC_def',
          telegram_chat_id: '999',
        },
      }),
    });
    assert.equal(setTg.status, 200);

    // Partial save (without telegram fields) must preserve telegram token & mask in GET state
    await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ timezone: 'America/Edmonton', offline_timeout_sec: 300, electricity_rate_per_kwh: 0.2 }),
    });
    const stA = await (await req('/api/v1/portal/state', { headers: { Cookie: cookieA } })).json() as {
      account: { notify: { telegram_enabled: boolean; telegram_bot_token: string } };
    };
    assert.equal(stA.account.notify.telegram_enabled, true);
    assert.equal(stA.account.notify.telegram_bot_token, '••••••••');

    fetchCalls.length = 0;
    await req('/api/v1/portal/test-alert', { method: 'POST', headers: { Cookie: cookieA } });
    assert.ok(fetchCalls.some((c) => c.url === 'https://api.telegram.org/bot123456:ABC_def/sendMessage'));

    // 7. Password change invalidates old JWT session_version
    const passRes = await req('/api/v1/portal/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ current_password: 'OwnerPassword123!', new_password: 'NewOwnerPassword456!' }),
    });
    assert.equal(passRes.status, 200);
    const staleCookieCheck = await req('/api/v1/portal/state', { headers: { Cookie: cookieA } });
    assert.equal(staleCookieCheck.status, 401);

    // 8. Login rate limit -> 429
    for (let i = 0; i < 10; i++) {
      await req('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
      });
    }
    const rlLogin = await req('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
    });
    assert.equal(rlLogin.status, 429);

    // 9. CSRF cross-origin rejection
    const csrfBlocked = await req('/api/v1/portal/logout-all', {
      method: 'POST',
      headers: { Origin: 'https://evil.attacker.example' },
    });
    assert.equal(csrfBlocked.status, 403);

    // 10. Proactive insight cron & pruning smoke check
    const pi = await runProactiveInsightAlerts(env);
    assert.ok(pi.checked >= 0);
    await pruneOldCloudRecords(env);
  } finally {
    db.close();
  }
});

function bytesToB64UrlTest(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlToBytesTest(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function generateTestVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const kp = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const x = b64UrlToBytesTest(jwk.x!);
  const y = b64UrlToBytesTest(jwk.y!);
  const d = b64UrlToBytesTest(jwk.d!);
  const pub = new Uint8Array(65);
  pub[0] = 0x04;
  pub.set(x, 1);
  pub.set(y, 33);
  return { publicKey: bytesToB64UrlTest(pub), privateKey: bytesToB64UrlTest(d) };
}

async function generateTestSubscriberKeys(): Promise<{ p256dh: string; auth: string }> {
  const kp = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = new Uint8Array(16);
  crypto.getRandomValues(auth);
  return { p256dh: bytesToB64UrlTest(rawPub), auth: bytesToB64UrlTest(auth) };
}

test('PWA manifest, service worker & Web Push notifications on pump status changes and alerts', async () => {
  const db = createMockD1(MIGRATION_PATHS);
  const vapid = await generateTestVapidKeys();
  const subKeys = await generateTestSubscriberKeys();

  interface PushCall {
    url: string;
    headers: Record<string, string>;
    bodyLen: number;
  }
  const pushCalls: PushCall[] = [];
  let nextPushStatus = 201;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    const bodyLen =
      init?.body instanceof Uint8Array
        ? init.body.byteLength
        : typeof init?.body === 'string'
          ? init.body.length
          : 0;
    pushCalls.push({ url, headers, bodyLen });
    return new Response('', { status: nextPushStatus });
  };

  const env: CloudEnv = {
    DB: db,
    APP_NAME: 'Smart Pump Cloud',
    PUBLIC_BASE_URL: 'https://cloud.smartpump.test',
    SESSION_SECRET: TEST_SESSION_SECRET,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:alerts@smartpump.test',
  };

  const app = createCloudApp({ fetchImpl: mockFetch });
  const req = (urlPath: string, init?: RequestInit) =>
    app.request(`https://cloud.smartpump.test${urlPath}`, init, env);

  try {
    // 1. PWA Manifest, Service Worker, Icons & HTML links
    const manifestRes = await req('/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.ok((manifestRes.headers.get('content-type') || '').includes('application/manifest+json'));
    const manifest = (await manifestRes.json()) as {
      name: string;
      display: string;
      icons: Array<{ src: string }>;
    };
    assert.equal(manifest.name, 'Smart Pump Cloud');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.icons.length, 2);

    const swRes = await req('/sw.js');
    assert.equal(swRes.status, 200);
    assert.ok((swRes.headers.get('content-type') || '').includes('application/javascript'));
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');
    const swText = await swRes.text();
    assert.ok(swText.includes("addEventListener('push'"));
    assert.ok(swText.includes("addEventListener('notificationclick'"));

    const icon192 = await req('/icon-192.png');
    assert.equal(icon192.status, 200);
    assert.equal(icon192.headers.get('content-type'), 'image/png');
    const appleIcon = await req('/apple-touch-icon.png');
    assert.equal(appleIcon.status, 200);

    // 2. Register user + pair device
    const reg = await req('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'pwa@example.com',
        password: 'StrongPassword123!',
        timezone: 'America/Edmonton',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('spm_session='));

    const codeRes = await req('/api/v1/portal/pair-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ device_name: 'Sump Pump 1' }),
    });
    const { code } = (await codeRes.json()) as { code: string };

    const claimRes = await req('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        device_id: 's31_pwa_1',
        board: 'sonoff_s31',
        firmware_version: '1.1.0-ota',
      }),
    });
    assert.equal(claimRes.status, 200);
    const { api_key } = (await claimRes.json()) as { api_key: string };

    // 3. Subscribe phone via /portal/push/subscribe
    const pushEndpoint = 'https://fcm.googleapis.com/fcm/send/test-sub-token-123';
    const subRes = await req('/api/v1/portal/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        endpoint: pushEndpoint,
        keys: subKeys,
        user_agent: 'TestPhone/1.0',
      }),
    });
    assert.equal(subRes.status, 200);
    const subJson = (await subRes.json()) as { ok: boolean; subscription_count: number };
    assert.equal(subJson.subscription_count, 1);

    const stateRes = await req('/api/v1/portal/state', { headers: { Cookie: cookie } });
    const stateJson = (await stateRes.json()) as {
      push: { configured: boolean; public_key: string; subscription_count: number };
    };
    assert.equal(stateJson.push.configured, true);
    assert.equal(stateJson.push.public_key, vapid.publicKey);
    assert.equal(stateJson.push.subscription_count, 1);

    // 4. Telemetry IDLE -> RUNNING triggers encrypted aes128gcm Web Push
    const nowSec = Math.floor(Date.now() / 1000);
    const telRun = await req('/api/v1/devices/s31_pwa_1/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        ts_epoch: nowSec,
        pump_state: 'RUNNING',
        relay_on: true,
        power_w: 640,
        voltage_v: 121.2,
        current_a: 5.3,
        power_factor: 0.99,
      }),
    });
    assert.equal(telRun.status, 200);
    assert.equal(pushCalls.length, 1);
    assert.equal(pushCalls[0].url, pushEndpoint);
    assert.equal(pushCalls[0].headers['content-encoding'], 'aes128gcm');
    assert.ok(pushCalls[0].headers['authorization'].startsWith('vapid t='));
    assert.ok(pushCalls[0].headers['authorization'].includes(`k=${vapid.publicKey}`));
    assert.ok(pushCalls[0].bodyLen > 86);

    // 5. Fresh session triggers PUMP_STOPPED push; duplicate session does NOT
    const sessRes = await req('/api/v1/devices/s31_pwa_1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        event_id: 'evt_pwa_1',
        start_epoch: nowSec - 18,
        end_epoch: nowSec,
        duration_sec: 18,
        energy_wh: 3.2,
        avg_watts: 640,
        peak_watts: 910,
        peak_amps: 7.5,
        avg_voltage: 121,
        stop_reason: 'NORMAL',
      }),
    });
    assert.equal(sessRes.status, 201);
    assert.equal(pushCalls.length, 2);

    const dupSess = await req('/api/v1/devices/s31_pwa_1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        event_id: 'evt_pwa_1',
        start_epoch: nowSec - 18,
        end_epoch: nowSec,
        duration_sec: 18,
        energy_wh: 3.2,
        avg_watts: 640,
        peak_watts: 910,
        peak_amps: 7.5,
        avg_voltage: 121,
        stop_reason: 'NORMAL',
      }),
    });
    assert.equal(dupSess.status, 200);
    assert.equal(pushCalls.length, 2);

    // 6. Toggle push_on_status_change = false -> status change skipped, alert still pushed
    const updSet = await req('/api/v1/portal/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        timezone: 'America/Edmonton',
        offline_timeout_sec: 300,
        notify: { push_enabled: true, push_on_status_change: false, push_on_alerts: true },
      }),
    });
    assert.equal(updSet.status, 200);

    await req('/api/v1/devices/s31_pwa_1/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        ts_epoch: nowSec + 5,
        pump_state: 'IDLE',
        relay_on: true,
        power_w: 0,
      }),
    });
    await req('/api/v1/devices/s31_pwa_1/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        ts_epoch: nowSec + 10,
        pump_state: 'RUNNING',
        relay_on: true,
        power_w: 635,
      }),
    });
    assert.equal(pushCalls.length, 2);

    const alertRes = await req('/api/v1/devices/s31_pwa_1/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        type: 'OVERCURRENT',
        severity: 'CRITICAL',
        ts_epoch: nowSec + 12,
        message: 'Motor current exceeded 12.5 A',
      }),
    });
    assert.equal(alertRes.status, 201);
    assert.equal(pushCalls.length, 3);
    assert.equal(pushCalls[2].headers['urgency'], 'high');

    // 7. HTTP 410 Gone prunes expired subscription automatically
    nextPushStatus = 410;
    await req('/api/v1/devices/s31_pwa_1/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({
        type: 'AUTO_SHUTOFF_MAX_TIME',
        severity: 'CRITICAL',
        ts_epoch: nowSec + 15,
        message: 'Pump exceeded max runtime',
      }),
    });
    assert.equal(pushCalls.length, 4);

    const stateAfterPrune = await req('/api/v1/portal/state', { headers: { Cookie: cookie } });
    const prunedJson = (await stateAfterPrune.json()) as { push: { subscription_count: number } };
    assert.equal(prunedJson.push.subscription_count, 0);

    // 8. Re-subscribe & unsubscribe cleanly
    nextPushStatus = 201;
    await req('/api/v1/portal/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ endpoint: pushEndpoint, keys: subKeys }),
    });
    const unsubRes = await req('/api/v1/portal/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ endpoint: pushEndpoint }),
    });
    assert.equal(unsubRes.status, 200);
    const unsubJson = (await unsubRes.json()) as { subscription_count: number };
    assert.equal(unsubJson.subscription_count, 0);
  } finally {
    db.close();
  }
});
