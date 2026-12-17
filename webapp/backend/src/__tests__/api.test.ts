import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../app.js';
import type { AppEnv } from '../config.js';
import { initDatabase } from '../db/index.js';

function createTestEnv(): { env: AppEnv; tmpDir: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-test-'));
  return {
    tmpDir,
    env: {
      port: 3000,
      host: '127.0.0.1',
      dataDir: tmpDir,
      dbPath: ':memory:',
      otaDir: path.join(tmpDir, 'ota'),
      publicDir: path.join(tmpDir, 'public-none'),
      publicBaseUrl: 'http://192.168.1.50:3000',
      jwtSecret: 'test-jwt-secret-must-be-long-enough-for-hs256',
      adminUsername: 'admin',
      adminPassword: 'supersecretpassword',
      cookieSecure: false,
      corsOrigins: [],
      trustProxy: false,
    },
  };
}

test('End-to-end Device & Dashboard API contract', async () => {
  const { env, tmpDir } = createTestEnv();
  const dbCtx = initDatabase(env.dbPath, env.adminUsername, env.adminPassword);
  const app = createApp(dbCtx, env);

  try {
    // 1. Login as admin & capture session cookie
    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'supersecretpassword' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    assert.ok(cookie.startsWith('spm_session='));

    // 2. Provision a SONOFF S31 device
    const createRes = await app.request('/api/v1/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ id: 's31-pump-01', name: 'Sump Pump', board: 'sonoff_s31' }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { api_key: string };
    assert.ok(created.api_key.startsWith('spm_'));

    // 3. Enqueue an UPDATE_CONFIG command from dashboard
    const cmdRes = await app.request('/api/v1/devices/s31-pump-01/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        type: 'UPDATE_CONFIG',
        payload: { max_run_minutes: 12.5 },
      }),
    });
    assert.equal(cmdRes.status, 201);
    const cmdData = (await cmdRes.json()) as { id: string };

    // 4. Device posts telemetry -> receives inline command + server_epoch
    const teleRes = await app.request('/api/v1/devices/s31-pump-01/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.api_key}`,
      },
      body: JSON.stringify({
        ts_epoch: 1764192000,
        uptime_sec: 1000,
        board: 'sonoff_s31',
        firmware_version: '1.0.0',
        pump_state: 'RUNNING',
        relay_on: true,
        voltage_v: 120.4,
        current_a: 6.82,
        power_w: 785.5,
        apparent_va: 821.1,
        power_factor: 0.96,
        current_run_sec: 42.5,
        lifetime_kwh: 142.8341,
        daily_kwh: 0.412,
        rssi_dbm: -58,
        free_heap_bytes: 28416,
        queued_sessions: 0,
      }),
    });
    assert.equal(teleRes.status, 200);
    const teleJson = (await teleRes.json()) as {
      ok: boolean;
      server_epoch: number;
      commands: Array<{ id: string; type: string }>;
    };
    assert.equal(teleJson.ok, true);
    assert.ok(teleJson.server_epoch > 1700000000);
    assert.equal(teleJson.commands.length, 1);
    assert.equal(teleJson.commands[0].id, cmdData.id);
    assert.equal(teleJson.commands[0].type, 'UPDATE_CONFIG');

    // 5. Device ACKs command
    const ackRes = await app.request(
      `/api/v1/devices/s31-pump-01/commands/${cmdData.id}/ack`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${created.api_key}`,
        },
        body: JSON.stringify({ status: 'SUCCESS', message: 'Applied max_run_minutes=12.5' }),
      }
    );
    assert.equal(ackRes.status, 200);

    // 6. Device posts pump session (first time 201, duplicate 200 idempotent!)
    const sessionBody = JSON.stringify({
      event_id: 's31-pump-01-1764192142-1',
      start_epoch: 1764192000,
      end_epoch: 1764192142,
      duration_sec: 142.4,
      energy_wh: 29.85,
      avg_watts: 754.2,
      peak_watts: 1120.5,
      peak_amps: 9.8,
      avg_voltage: 119.4,
      stop_reason: 'NORMAL',
    });
    const sess1 = await app.request('/api/v1/devices/s31-pump-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.api_key}`,
      },
      body: sessionBody,
    });
    assert.equal(sess1.status, 201);

    const sessDup = await app.request('/api/v1/devices/s31-pump-01/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.api_key}`,
      },
      body: sessionBody,
    });
    assert.equal(sessDup.status, 200);
    assert.equal(((await sessDup.json()) as { duplicate: boolean }).duplicate, true);

    // 7. Verify analytics rollup & CSV export
    const analyticsRes = await app.request(
      '/api/v1/devices/s31-pump-01/analytics?granularity=daily',
      { headers: { Cookie: cookie } }
    );
    assert.equal(analyticsRes.status, 200);
    const analytics = (await analyticsRes.json()) as {
      summary: { total_cycles: number; total_kwh: number };
    };
    assert.equal(analytics.summary.total_cycles, 1);
    assert.ok(Math.abs(analytics.summary.total_kwh - 0.0299) < 0.001);

    const csvRes = await app.request(
      '/api/v1/devices/s31-pump-01/sessions/export.csv',
      { headers: { Cookie: cookie } }
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('s31-pump-01-1764192142-1'));

    // 8. Upload OTA release, deploy to device, and verify authenticated binary download
    const testBin = Buffer.alloc(16384, 0x55);
    testBin[0] = 0xe9;
    const form = new FormData();
    form.append('board', 'sonoff_s31');
    form.append('version', '1.0.1');
    form.append('notes', 'Test OTA build');
    form.append('file', new Blob([testBin]), 'firmware.bin');

    const otaUp = await app.request('/api/v1/ota/releases', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form,
    });
    assert.equal(otaUp.status, 201);
    const rel = ((await otaUp.json()) as { release: { id: number; sha256: string; md5: string } })
      .release;
    assert.equal(rel.md5.length, 32);
    assert.equal(rel.sha256.length, 64);

    const deployRes = await app.request(`/api/v1/ota/releases/${rel.id}/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ device_ids: ['s31-pump-01'] }),
    });
    assert.equal(deployRes.status, 201);

    const dlRes = await app.request(`/api/v1/ota/releases/${rel.id}/download`, {
      headers: { Authorization: `Bearer ${created.api_key}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-firmware-sha256'), rel.sha256);
    assert.equal((await dlRes.arrayBuffer()).byteLength, 16384);

    // 9. Verify weekly analytics, since-date filtering, hourly distribution, and report preview
    const wkRes = await app.request(
      '/api/v1/devices/s31-pump-01/analytics?granularity=weekly&from=1764000000',
      { headers: { Cookie: cookie } }
    );
    assert.equal(wkRes.status, 200);
    const wk = (await wkRes.json()) as {
      granularity: string;
      series: Array<{ label: string; cumulative_kwh: number }>;
      hourly_distribution: Array<{ hour: string; cycles: number }>;
      summary: { total_cycles: number; projected_monthly_cost: number };
    };
    assert.equal(wk.granularity, 'weekly');
    assert.equal(wk.series.length, 1);
    assert.ok(wk.series[0].label.startsWith('W '));
    assert.equal(wk.hourly_distribution.length, 24);
    assert.equal(wk.summary.total_cycles, 1);

    const repRes = await app.request('/api/v1/reports/preview?period=weekly', {
      headers: { Cookie: cookie },
    });
    assert.equal(repRes.status, 200);
    const rep = (await repRes.json()) as {
      ok: boolean;
      report: { period: string; title: string; devices: Array<{ device_id: string }> };
    };
    assert.equal(rep.ok, true);
    assert.equal(rep.report.period, 'weekly');
    assert.equal(rep.report.devices.length, 1);

    // 10. Save & reload alert subscriptions + daily/weekly/monthly report schedules
    const putSet = await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        timezone: 'America/Edmonton',
        thresholds: { daily_kwh_budget: 5.5, voltage_min_v: 105, voltage_max_v: 130, max_cycles_per_hour: 10 },
        alert_subscriptions: { min_severity: 'WARNING' },
        reports: {
          daily: { enabled: true, hour_local: 8, last_sent_key: '' },
          weekly: { enabled: true, day_of_week: 1, hour_local: 9, last_sent_key: '' },
          monthly: { enabled: true, day_of_month: 1, hour_local: 9, last_sent_key: '' },
        },
      }),
    });
    assert.equal(putSet.status, 200);
    const savedSet = (await putSet.json()) as {
      settings: {
        timezone: string;
        thresholds: { daily_kwh_budget: number };
        reports: { daily: { enabled: boolean }; monthly: { enabled: boolean } };
      };
    };
    assert.equal(savedSet.settings.timezone, 'America/Edmonton');
    assert.equal(savedSet.settings.thresholds.daily_kwh_budget, 5.5);
    assert.equal(savedSet.settings.reports.daily.enabled, true);
    assert.equal(savedSet.settings.reports.monthly.enabled, true);

    // 11. Verify Pump Health, Maintenance Reset, TOU Rates & SET_TIMER Command
    const touPut = await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        tou_rates: {
          enabled: true,
          off_peak_rate: 0.08,
          mid_peak_rate: 0.14,
          on_peak_rate: 0.25,
          mid_peak_start_hour: 7,
          mid_peak_end_hour: 16,
          on_peak_start_hour: 16,
          on_peak_end_hour: 21,
          weekends_off_peak: true,
        },
      }),
    });
    assert.equal(touPut.status, 200);

    const anTou = await app.request('/api/v1/devices/s31-pump-01/analytics?granularity=daily', {
      headers: { Cookie: cookie },
    });
    assert.equal(anTou.status, 200);
    const anTouJson = (await anTou.json()) as { tou_breakdown: { enabled: boolean; total_kwh: number } };
    assert.equal(anTouJson.tou_breakdown.enabled, true);
    assert.ok(anTouJson.tou_breakdown.total_kwh > 0);

    const healthRes = await app.request('/api/v1/devices/s31-pump-01/health', {
      headers: { Cookie: cookie },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      health: { maintenance: { total_cycles: number }; health_score: number };
    };
    assert.equal(healthJson.health.maintenance.total_cycles, 1);
    assert.ok(healthJson.health.health_score >= 0);

    const maintRes = await app.request('/api/v1/devices/s31-pump-01/maintenance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ service_interval_hours: 400, reset_service: true, service_notes: 'Checked valve' }),
    });
    assert.equal(maintRes.status, 200);
    const maintJson = (await maintRes.json()) as {
      health: { maintenance: { cycles_since_service: number; service_interval_hours: number } };
    };
    assert.equal(maintJson.health.maintenance.cycles_since_service, 0);
    assert.equal(maintJson.health.maintenance.service_interval_hours, 400);

    const timerCmd = await app.request('/api/v1/devices/s31-pump-01/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ type: 'SET_TIMER', payload: { delay_sec: 1800, target_on: false } }),
    });
    assert.equal(timerCmd.status, 201);

    // 10. 6-Digit Pairing Code Flow (Cloud & Remote Zero-Touch Pairing)
    const codeCreate = await app.request('/api/v1/pair/codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Cloud Sump Pump' }),
    });
    assert.equal(codeCreate.status, 201);
    const codeJson = (await codeCreate.json()) as {
      ok: boolean;
      code: string;
      formatted_code: string;
      server_url: string;
    };
    assert.equal(codeJson.ok, true);
    assert.equal(codeJson.code.length, 6);

    const codeStatusBefore = await app.request(`/api/v1/pair/codes/${codeJson.code}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(codeStatusBefore.status, 200);
    assert.equal(((await codeStatusBefore.json()) as { status: string }).status, 'pending');

    // Device claims the 6-digit code (with hyphen formatting) without pre-shared API key
    const claimRes = await app.request('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: codeJson.formatted_code,
        device_id: 's31-cloud-99',
        board: 'sonoff_s31',
        firmware_version: '1.0.7-ota',
      }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as {
      ok: boolean;
      device_id: string;
      device_name: string;
      api_key: string;
      timezone_posix: string;
    };
    assert.equal(claimJson.ok, true);
    assert.equal(claimJson.device_id, 's31-cloud-99');
    assert.equal(claimJson.device_name, 'Cloud Sump Pump');
    assert.ok(claimJson.api_key.length >= 32);

    // Single-use enforcement: second claim must fail with 409
    const reuseRes = await app.request('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: codeJson.code, device_id: 's31-attacker' }),
    });
    assert.equal(reuseRes.status, 409);

    // Web App polling sees 'claimed' + newly paired device ID
    const codeStatusAfter = await app.request(`/api/v1/pair/codes/${codeJson.code}`, {
      headers: { Cookie: cookie },
    });
    const afterJson = (await codeStatusAfter.json()) as {
      status: string;
      claimed_device_id: string;
    };
    assert.equal(afterJson.status, 'claimed');
    assert.equal(afterJson.claimed_device_id, 's31-cloud-99');

    // Newly claimed API key immediately authenticates live telemetry
    const claimedTel = await app.request('/api/v1/devices/s31-cloud-99/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${claimJson.api_key}`,
      },
      body: JSON.stringify({
        ts_epoch: 1730002000,
        uptime_sec: 12,
        board: 'sonoff_s31',
        firmware_version: '1.0.7-ota',
        pump_state: 'IDLE',
        relay_on: true,
        voltage_v: 118.4,
        current_a: 0,
        power_w: 0,
        power_factor: 0,
        lifetime_kwh: 0,
      }),
    });
    assert.equal(claimedTel.status, 200);

    // Remote server migration queues UPDATE_CONFIG cleanly
    const migRes = await app.request('/api/v1/devices/s31-cloud-99/migrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ backend_url: 'https://api.smartpump.example', api_key: 'newsecretkey12345' }),
    });
    assert.equal(migRes.status, 200);

    // SSRF guard on POST /api/v1/pair/lan blocks non-private cloud metadata IPs
    const ssrfRes = await app.request('/api/v1/pair/lan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ ip: '169.254.169.254' }),
    });
    assert.equal(ssrfRes.status, 400);

    // Updating global timezone auto-syncs UPDATE_CONFIG { timezone_posix } to all paired devices
    const tzPut = await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ timezone: 'Asia/Tokyo' }),
    });
    assert.equal(tzPut.status, 200);
    const tzJson = (await tzPut.json()) as {
      ok: boolean;
      synced_devices: number;
      timezone_posix: string;
    };
    assert.equal(tzJson.synced_devices, 2);
    assert.equal(tzJson.timezone_posix, 'JST-9');

    const cmdList = await app.request('/api/v1/devices/s31-pump-01/commands', {
      headers: { Cookie: cookie },
    });
    assert.equal(cmdList.status, 200);
    const cmdListJson = (await cmdList.json()) as {
      commands: Array<{ type: string; status: string; payload: { timezone_posix?: string } }>;
    };
    assert.ok(
      cmdListJson.commands.some(
        (cmd) =>
          cmd.type === 'UPDATE_CONFIG' &&
          cmd.status === 'PENDING' &&
          cmd.payload.timezone_posix === 'JST-9'
      )
    );
  } finally {
    dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security hardening: wire caps, OTA streaming, secret masking, password rotation, hijack guard, batch sessions, CSV & report XSS', async () => {
  const { env, tmpDir } = createTestEnv();
  const dbCtx = initDatabase(env.dbPath, env.adminUsername, env.adminPassword);
  const app = createApp(dbCtx, env);

  try {
    // 1. Login and create two devices
    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'supersecretpassword' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';

    const dev1Res = await app.request('/api/v1/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ id: 's31-sec-1', name: '<img src=x onerror=alert(1)>', board: 'sonoff_s31' }),
    });
    assert.equal(dev1Res.status, 201);
    const dev1 = (await dev1Res.json()) as { api_key: string };

    // 2. Oversized command payload > 220 B rejected
    const bigCmd = await app.request('/api/v1/devices/s31-sec-1/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        type: 'UPDATE_CONFIG',
        payload: { device_name: 'x'.repeat(230) },
      }),
    });
    assert.equal(bigCmd.status, 400);

    // 3. Telemetry limits pending commands to 2
    for (let i = 0; i < 3; i++) {
      const r = await app.request('/api/v1/devices/s31-sec-1/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ type: 'SET_TIMER', payload: { delay_sec: 10 + i } }),
      });
      assert.equal(r.status, 201);
    }
    const telRes = await app.request('/api/v1/devices/s31-sec-1/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1.api_key}` },
      body: JSON.stringify({
        ts_epoch: 1764200000,
        uptime_sec: 50,
        board: 'sonoff_s31',
        firmware_version: '1.0.8-ota',
        pump_state: 'IDLE',
        relay_on: true,
        voltage_v: 120,
        current_a: 0,
        power_w: 0,
        apparent_va: 0,
        power_factor: 0,
        daily_cycles: 3,
        daily_runtime_sec: 120,
        total_cycles: 5,
      }),
    });
    assert.equal(telRes.status, 200);
    const telBody = (await telRes.json()) as { commands: unknown[] };
    assert.equal(telBody.commands.length, 2);

    // 4. OTA upload rejects non-0xE9 magic header; accepts valid 0xE9 binary and deploys short /api/v1/ota/r/:id URL
    const badForm = new FormData();
    badForm.set('board', 'sonoff_s31');
    badForm.set('version', '1.0.8-bad');
    badForm.set('file', new Blob([Buffer.alloc(20000, 0x00)]), 'bad.bin');
    const badOta = await app.request('/api/v1/ota/releases', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: badForm,
    });
    assert.equal(badOta.status, 400);

    const goodBin = Buffer.alloc(20000, 0xaa);
    goodBin[0] = 0xe9;
    const goodForm = new FormData();
    goodForm.set('board', 'sonoff_s31');
    goodForm.set('version', '1.0.8-ota');
    goodForm.set('file', new Blob([goodBin]), 'good.bin');
    const goodOta = await app.request('/api/v1/ota/releases', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: goodForm,
    });
    assert.equal(goodOta.status, 201);
    const rel = ((await goodOta.json()) as { release: { id: number } }).release;

    const deployRes = await app.request(`/api/v1/ota/releases/${rel.id}/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ device_ids: ['s31-sec-1'] }),
    });
    assert.equal(deployRes.status, 201);
    const deployBody = (await deployRes.json()) as { download_url: string };
    assert.ok(deployBody.download_url.endsWith(`/api/v1/ota/r/${rel.id}`));

    const dlRes = await app.request(`/api/v1/ota/r/${rel.id}`, {
      headers: { Authorization: `Bearer ${dev1.api_key}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal((await dlRes.arrayBuffer()).byteLength, 20000);

    // 5. Settings secret masking + SSRF URL check
    const saveWh = await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        webhooks: {
          discord: { enabled: true, webhookUrl: 'https://discord.com/api/webhooks/123/abc' },
        },
      }),
    });
    assert.equal(saveWh.status, 200);
    const getWh = await app.request('/api/v1/settings', { headers: { Cookie: cookie } });
    const whJson = (await getWh.json()) as { settings: { webhooks: { discord: { webhookUrl: string } } } };
    assert.equal(whJson.settings.webhooks.discord.webhookUrl, '••••••••');

    const badSsrfWh = await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        webhooks: {
          discord: { enabled: true, webhookUrl: 'http://169.254.169.254/latest/meta-data/' },
        },
      }),
    });
    assert.equal(badSsrfWh.status, 400);

    // 6. Batch session ingest + CSV formula neutralization
    const batchRes = await app.request('/api/v1/devices/s31-sec-1/sessions/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dev1.api_key}` },
      body: JSON.stringify({
        sessions: [
          {
            event_id: '=cmd|calc!A0',
            start_epoch: 1764200010,
            end_epoch: 1764200040,
            duration_sec: 30,
            energy_wh: 10,
            avg_watts: 1200,
            peak_watts: 1400,
            peak_amps: 12,
            avg_voltage: 120,
            stop_reason: 'NORMAL',
          },
        ],
      }),
    });
    assert.equal(batchRes.status, 200);
    const csvRes = await app.request('/api/v1/devices/s31-sec-1/sessions/export.csv', {
      headers: { Cookie: cookie },
    });
    const csvTxt = await csvRes.text();
    assert.ok(csvTxt.includes("'=cmd|calc!A0"));

    // 7. Report preview HTML-escapes malicious device names
    const repRes = await app.request('/api/v1/reports/preview?period=daily', {
      headers: { Cookie: cookie },
    });
    const repJson = (await repRes.json()) as { report: { html_body: string } };
    assert.ok(!repJson.report.html_body.includes('<img src=x'));

    // 8. Cross-device hijack prevented on /pair/claim
    const codeRes = await app.request('/api/v1/pair/codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Other' }),
    });
    const pairCode = ((await codeRes.json()) as { code: string }).code;
    const hijackRes = await app.request('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairCode, device_id: 's31-sec-1' }),
    });
    assert.equal(hijackRes.status, 409);

    // 9. Password change rotates session_version and revokes old cookie
    const pwRes = await app.request('/api/v1/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        current_password: 'supersecretpassword',
        new_password: 'new-strong-password-123',
      }),
    });
    assert.equal(pwRes.status, 200);
    const newCookie = pwRes.headers.get('set-cookie')?.split(';')[0] || '';
    const staleMe = await app.request('/api/v1/auth/me', { headers: { Cookie: cookie } });
    assert.equal(staleMe.status, 401);
    const freshMe = await app.request('/api/v1/auth/me', { headers: { Cookie: newCookie } });
    assert.equal(freshMe.status, 200);
  } finally {
    dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
