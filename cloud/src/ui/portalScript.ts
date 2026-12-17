export const PORTAL_SCRIPT = String.raw`
const $ = id => document.getElementById(id);

const detectedTz = (function () {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Edmonton'; }
  catch { return 'America/Edmonton'; }
})();

let activeTab = 'overview';
let chartRange = '7d';
let chartMetric = 'cost';
let selectedDeviceId = 'ALL';
let selectedLocation = 'ALL';
let settingsDirty = false;
let swRegistration = null;
let activeCode = '';
let pollTimer = null;
let lastState = null;
let lastAnalytics = null;
let isAuthenticated = false;
const openDrawers = {};
const localPendingCmds = {};
const announcedCmdIds = {};
let editingProfileId = '';
let pendingCutId = '';
let analyticsReqSeq = 0;
let toastTimer = null;

function showToast(msg, kind) {
  const el = $('toast');
  if (!el) return;
  el.textContent = String(msg || '');
  el.className = 'toast show' + (kind === 'err' ? ' err' : (kind === 'ok' ? ' ok' : ''));
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.className = 'toast'; }, 3800);
}

function setSyncStatus(mode) {
  const pill = $('syncPill');
  if (!pill) return;
  if (mode === 'reconnecting') {
    pill.className = 'pill warn';
    pill.innerHTML = '<span class="dot"></span>Reconnecting…';
  } else {
    pill.className = 'pill ok';
    pill.innerHTML = '<span class="dot pulse"></span>Live';
  }
}

if ($('regTz')) $('regTz').value = detectedTz;

let tzListLoaded = false;
function ensureTzList() {
  if (tzListLoaded) return;
  tzListLoaded = true;
  const fallback = [
    'Pacific/Honolulu', 'America/Anchorage', 'America/Vancouver', 'America/Los_Angeles',
    'America/Edmonton', 'America/Denver', 'America/Phoenix', 'America/Regina',
    'America/Winnipeg', 'America/Chicago', 'America/Mexico_City', 'America/Toronto',
    'America/New_York', 'America/Halifax', 'America/St_Johns', 'America/Sao_Paulo',
    'Europe/London', 'Europe/Lisbon', 'Europe/Berlin', 'Europe/Paris', 'Europe/Rome',
    'Europe/Madrid', 'Europe/Amsterdam', 'Europe/Zurich', 'Europe/Stockholm',
    'Europe/Athens', 'Europe/Helsinki', 'Europe/Istanbul', 'Asia/Dubai', 'Asia/Riyadh',
    'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Ho_Chi_Minh', 'Asia/Jakarta',
    'Asia/Singapore', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Manila',
    'Asia/Tokyo', 'Asia/Seoul', 'Australia/Perth', 'Australia/Adelaide',
    'Australia/Brisbane', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'
  ];
  let zones = [];
  try {
    zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : fallback;
  } catch { zones = fallback; }
  if (zones.indexOf('UTC') === -1) zones = ['UTC'].concat(zones);
  const dl = $('tzList');
  if (!dl) return;
  const frag = document.createDocumentFragment();
  const now = new Date();
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const opt = document.createElement('option');
    opt.value = z;
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'shortOffset' }).formatToParts(now);
      const off = parts.find(function (p) { return p.type === 'timeZoneName'; });
      opt.textContent = off && off.value ? z + ' (' + off.value + ')' : z;
    } catch { opt.textContent = z; }
    frag.appendChild(opt);
  }
  dl.appendChild(frag);
}

// Theme (Auto Day 6AM-7PM / Night 7PM-6AM, Light, Dark)
let themeMode = localStorage.getItem('spm_theme_mode') || 'auto';
if (themeMode !== 'auto' && themeMode !== 'light' && themeMode !== 'dark') themeMode = 'auto';

function isNightHour() {
  const h = new Date().getHours();
  return h < 6 || h >= 19;
}
function applyThemeMode(mode) {
  themeMode = mode;
  localStorage.setItem('spm_theme_mode', mode);
  const dark = mode === 'dark' || (mode === 'auto' && isNightHour());
  document.documentElement.classList.toggle('dark', dark);
  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.setAttribute('content', dark ? '#09090b' : '#f8fafc');
  const btn = $('themeBtn');
  if (btn) {
    const ico = mode === 'auto'
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--ok)"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>'
      : mode === 'light'
        ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--warn)"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>'
        : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--acc)"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    const lbl = mode === 'auto' ? 'Auto' : (mode === 'light' ? 'Day' : 'Night');
    btn.innerHTML = ico + '<span class="hide-xs" style="font-size:.73rem;font-weight:600">' + lbl + '</span>';
    btn.title = mode === 'auto'
      ? 'Theme: Auto (' + (dark ? 'Night' : 'Day') + ' · 6AM–7PM) — click for Day'
      : (mode === 'light' ? 'Theme: Always Day — click for Night' : 'Theme: Always Night — click for Auto');
  }
}
applyThemeMode(themeMode);
function toggleTheme() {
  applyThemeMode(themeMode === 'auto' ? 'light' : (themeMode === 'light' ? 'dark' : 'auto'));
}
setInterval(function () { if (themeMode === 'auto') applyThemeMode('auto'); }, 60000);

// Help Tooltip
const htip = $('htip');
let ahq = null;
function showTip(el) {
  const raw = el.getAttribute('data-h');
  if (!raw) return;
  const parts = raw.split('|');
  htip.innerHTML = parts.length > 1
    ? '<b>' + esc(parts[0]) + '</b>' + esc(parts.slice(1).join('|'))
    : esc(raw);
  htip.style.display = 'block';
  const b = el.getBoundingClientRect();
  const left = Math.max(10, Math.min(innerWidth - htip.offsetWidth - 10, b.left + b.width / 2 - htip.offsetWidth / 2));
  let top = b.top - htip.offsetHeight - 8;
  if (top < 10) top = b.bottom + 8;
  htip.style.left = left + 'px';
  htip.style.top = top + 'px';
  ahq = el;
}
function hideTip() { htip.style.display = 'none'; ahq = null; }
document.addEventListener('mouseover', function (e) { const q = e.target.closest('.hq'); if (q) showTip(q); });
document.addEventListener('mouseout', function (e) { const q = e.target.closest('.hq'); if (q && q === ahq) hideTip(); });
document.addEventListener('click', function (e) {
  const q = e.target.closest('.hq');
  if (q) { e.preventDefault(); if (ahq === q) hideTip(); else showTip(q); }
  else if (ahq) hideTip();
});

// Utilities
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function fmtCurrency(amount, currency) {
  const cur = (currency || 'CAD').toUpperCase();
  const n = Number(amount || 0);
  const decimals = n > 0 && n < 1 ? 3 : 2;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: cur,
      minimumFractionDigits: 2,
      maximumFractionDigits: decimals
    }).format(n);
  } catch {
    return cur + ' ' + n.toFixed(decimals);
  }
}
function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return m + 'm ' + rem + 's';
  const h = Math.floor(m / 60);
  return h + 'h ' + (m % 60) + 'm';
}
function fmtTime(ep, tz) {
  if (!ep) return 'Never';
  try {
    return new Date(ep * 1000).toLocaleString(undefined, {
      timeZone: tz || 'America/Edmonton',
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  } catch { return new Date(ep * 1000).toLocaleString(); }
}
function fmtRelAge(ep) {
  if (!ep) return 'No check-in yet';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - ep);
  if (diff < 65) return diff + 's ago';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}
function stopReasonLabel(code) {
  if (code === 'NORMAL') return ['Normal Cycle', 'ok'];
  if (code === 'AUTO_SHUTOFF_MAX_TIME') return ['Max-Time Shutoff', 'err'];
  if (code === 'OVERCURRENT') return ['Overload Cutoff', 'err'];
  if (code === 'MANUAL_OFF') return ['Manual Off', 'warn'];
  if (code === 'POWER_LOSS') return ['Power Loss', 'warn'];
  return [code || 'Unknown', ''];
}
function wifiBarsHtml(rssi) {
  const n = Number(rssi);
  let level = 0;
  if (Number.isFinite(n) && rssi != null) {
    if (n >= -58) level = 4;
    else if (n >= -68) level = 3;
    else if (n >= -78) level = 2;
    else level = 1;
  }
  let h = '<span class="wifi" title="Wi-Fi ' + (rssi != null ? rssi + ' dBm' : 'N/A') + '">';
  const heights = [4, 7, 10, 12];
  for (let i = 0; i < 4; i++) {
    h += '<i style="height:' + heights[i] + 'px" class="' + (i < level ? 'on' : '') + '"></i>';
  }
  return h + '</span>';
}

async function api(path, opt) {
  const o = opt || {};
  const h = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
  const r = await fetch('/api/v1' + path, Object.assign({}, o, { headers: h, credentials: 'same-origin' }));
  const d = await r.json().catch(function () { return {}; });
  if (!r.ok) {
    const err = new Error(d.error || 'HTTP ' + r.status);
    err.status = r.status;
    throw err;
  }
  return d;
}

// Auth Modes, Onboarding & Password Session
function setAuthMode(mode) {
  const isReg = mode === 'register';
  $('loginForm').style.display = isReg ? 'none' : 'block';
  $('registerForm').style.display = isReg ? 'block' : 'none';
  $('authTabLogin').classList.toggle('active', !isReg);
  $('authTabReg').classList.toggle('active', isReg);
  $('authMsg').textContent = '';
}
async function loginAccount(e) {
  e.preventDefault();
  $('authMsg').textContent = 'Signing in...';
  try {
    await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: $('loginEmail').value.trim(), password: $('loginPass').value })
    });
    $('authMsg').textContent = '';
    $('loginPass').value = '';
    loadAll();
  } catch (err) { $('authMsg').textContent = err.message; }
}
async function registerAccount(e) {
  e.preventDefault();
  $('authMsg').textContent = 'Creating account...';
  try {
    await api('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: $('regName').value.trim(),
        email: $('regEmail').value.trim(),
        password: $('regPass').value,
        timezone: $('regTz').value.trim()
      })
    });
    $('authMsg').textContent = '';
    $('regPass').value = '';
    loadAll();
  } catch (err) { $('authMsg').textContent = err.message; }
}
async function useExistingToken() {
  const t = $('tokIn').value.trim();
  if (!t) return;
  $('authMsg').textContent = 'Verifying token...';
  try {
    await api('/auth/token-login', { method: 'POST', body: JSON.stringify({ token: t }) });
    $('tokIn').value = '';
    $('authMsg').textContent = '';
    loadAll();
  } catch (err) { $('authMsg').textContent = err.message; }
}
async function signOut() {
  try { await api('/auth/logout', { method: 'POST' }); } catch {}
  localStorage.removeItem('spm_cloud_token');
  isAuthenticated = false;
  lastState = null;
  lastAnalytics = null;
  history.replaceState({}, '', '/');
  $('portalView').style.display = 'none';
  $('authView').style.display = 'block';
  $('topNav').style.display = 'none';
  if ($('bottomNav')) $('bottomNav').classList.remove('authed');
  $('addPlugTopBtn').style.display = 'none';
  $('signOutBtn').style.display = 'none';
  $('syncPill').style.display = 'none';
}
async function upgradePassword(e) {
  e.preventDefault();
  $('upPassMsg').textContent = 'Saving...';
  try {
    await api('/portal/password', { method: 'POST', body: JSON.stringify({ new_password: $('upPassIn').value }) });
    $('upPassIn').value = '';
    $('upPassMsg').textContent = '';
    loadAll();
  } catch (err) { $('upPassMsg').textContent = err.message; }
}
async function savePassword(e) {
  e.preventDefault();
  $('passMsg').textContent = 'Updating...';
  try {
    await api('/portal/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: $('curPass').value || undefined, new_password: $('newPass').value })
    });
    $('curPass').value = '';
    $('newPass').value = '';
    $('passMsg').textContent = 'Password updated!';
    loadAll();
  } catch (err) { $('passMsg').textContent = err.message; }
}

// Navigation & Filters
function setTab(tab) {
  activeTab = tab;
  const tabs = ['overview', 'energy', 'history', 'alerts', 'settings'];
  for (let i = 0; i < tabs.length; i++) {
    const t = tabs[i];
    const sec = $('tab-' + t);
    const btn = $('nav-' + t);
    const mbtn = $('mnav-' + t);
    if (sec) sec.style.display = t === tab ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', t === tab);
    if (mbtn) mbtn.classList.toggle('active', t === tab);
  }
  const bar = $('analyticsBar');
  if (bar) bar.style.display = (tab === 'energy' || tab === 'history') ? 'flex' : 'none';
  if (tab === 'energy' || tab === 'history') {
    if (!lastAnalytics) loadAnalytics();
    else if (tab === 'energy') renderChart(lastAnalytics);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function openPlugEnergy(deviceId) {
  selectedDeviceId = deviceId || 'ALL';
  if ($('devFilter')) $('devFilter').value = selectedDeviceId;
  lastAnalytics = null;
  setTab('energy');
}
function setRange(r) {
  chartRange = r;
  const btns = document.querySelectorAll('[data-range]');
  for (let i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-range') === r);
  }
  loadAnalytics();
}
function setMetric(m) {
  chartMetric = m;
  const btns = document.querySelectorAll('[data-metric]');
  for (let i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-metric') === m);
  }
  if (lastAnalytics) renderChart(lastAnalytics);
}
function onDeviceFilterChange() {
  selectedDeviceId = $('devFilter').value || 'ALL';
  loadAnalytics();
}

// Data Loading (Overview only hits /portal/state; Analytics fetched lazily for Energy/History)
async function loadAll(silent) {
  try {
    const needAn = activeTab === 'energy' || activeTab === 'history';
    if (needAn) {
      const seq = ++analyticsReqSeq;
      const results = await Promise.all([
        api('/portal/state'),
        api('/portal/analytics?range=' + encodeURIComponent(chartRange) + '&device_id=' + encodeURIComponent(selectedDeviceId))
      ]);
      isAuthenticated = true;
      lastState = results[0];
      if (seq === analyticsReqSeq) lastAnalytics = results[1];
    } else {
      lastState = await api('/portal/state');
      isAuthenticated = true;
    }
    setSyncStatus('live');
    renderPortal(lastState, lastAnalytics || { summary: {}, buckets: [], sessions: null });
  } catch (err) {
    if (isAuthenticated && err.status !== 401) {
      setSyncStatus('reconnecting');
      return;
    }
    isAuthenticated = false;
    $('portalView').style.display = 'none';
    $('authView').style.display = 'block';
    $('topNav').style.display = 'none';
    if ($('bottomNav')) $('bottomNav').classList.remove('authed');
    $('addPlugTopBtn').style.display = 'none';
    $('signOutBtn').style.display = 'none';
    $('syncPill').style.display = 'none';
    if (!silent) $('authMsg').textContent = err.message;
  }
}

async function loadAnalytics() {
  if (!isAuthenticated) return;
  const seq = ++analyticsReqSeq;
  try {
    const res = await api(
      '/portal/analytics?range=' + encodeURIComponent(chartRange) + '&device_id=' + encodeURIComponent(selectedDeviceId)
    );
    if (seq !== analyticsReqSeq) return;
    lastAnalytics = res;
    if (lastState) renderPortal(lastState, lastAnalytics);
  } catch (err) {
    console.error(err);
  }
}

function renderPortal(s, an) {
  $('authView').style.display = 'none';
  $('portalView').style.display = 'block';
  $('topNav').style.display = 'inline-flex';
  if ($('bottomNav')) $('bottomNav').classList.add('authed');
  $('addPlugTopBtn').style.display = 'inline-flex';
  $('signOutBtn').style.display = 'inline-flex';
  $('syncPill').style.display = 'inline-flex';
  const bar = $('analyticsBar');
  if (bar) bar.style.display = (activeTab === 'energy' || activeTab === 'history') ? 'flex' : 'none';

  const tz = s.account.timezone || 'America/Edmonton';
  const n = s.account.notify || {};
  const rate = Number(s.account.electricity_rate_per_kwh != null ? s.account.electricity_rate_per_kwh : 0.15);
  const currency = s.account.currency || 'CAD';

  const hasPass = Boolean(s.account.has_password);
  if ($('upgradePassBanner')) $('upgradePassBanner').style.display = hasPass ? 'none' : 'block';
  if ($('upgradeEmail')) $('upgradeEmail').textContent = s.account.email || '';
  if ($('accEmail')) $('accEmail').textContent = s.account.email || '';
  if ($('curPassWrap')) $('curPassWrap').style.display = hasPass ? 'block' : 'none';

  if (!settingsDirty) {
    $('sRate').value = String(rate);
    $('sCurrency').value = currency;
    $('sTimeout').value = String(s.account.offline_timeout_sec);
    $('sTz').value = tz;
    $('sEmailEn').value = String(Boolean(n.email_enabled));
    $('sEmailTo').value = n.email_to || '';
    if ($('sBackupEmail')) $('sBackupEmail').value = s.account.secondary_email || n.secondary_email || '';
    $('sSmsEn').value = String(Boolean(n.sms_enabled));
    $('sSmsTo').value = n.sms_to || '';
    $('sNtfyEn').value = String(Boolean(n.ntfy_enabled));
    $('sNtfyTopic').value = n.ntfy_topic || '';
    $('sDiscordUrl').value = n.discord_webhook_url || '';
    if ($('sPushStatus')) $('sPushStatus').value = String(n.push_on_status_change !== false);
    if ($('sPushAlerts')) $('sPushAlerts').value = String(n.push_on_alerts !== false);
  }
  refreshPushUi(s.push || null);

  const hint = $('tzHint');
  if (hint) {
    if (detectedTz && tz && detectedTz !== tz) {
      hint.style.display = 'block';
      hint.textContent = 'Browser is in ' + detectedTz + ' — click Auto-Sync to update account & plugs.';
    } else {
      hint.style.display = 'none';
    }
  }

  // Device Filter Options
  const sel = $('devFilter');
  const prev = selectedDeviceId;
  let optHtml = '<option value="ALL">All Plugs (' + s.devices.length + ')</option>';
  let stillExists = prev === 'ALL';
  for (let i = 0; i < s.devices.length; i++) {
    const d = s.devices[i];
    if (d.id === prev) stillExists = true;
    optHtml += '<option value="' + esc(d.id) + '">' + esc(d.name) + '</option>';
  }
  sel.innerHTML = optHtml;
  selectedDeviceId = stillExists ? prev : 'ALL';
  sel.value = selectedDeviceId;

  // Overview Fleet Summary + Energy Tab KPIs
  const sum = an.summary || {};
  const rangeName = chartRange === '24h' ? '24h' : chartRange === '7d' ? '7-Day' : chartRange === '30d' ? '30-Day' : '90-Day';
  $('kpiPeriodLabel').textContent = rangeName + ' Electricity Cost';
  $('kpiPeriodCost').textContent = fmtCurrency(sum.period_cost || 0, sum.currency || currency);
  $('kpiTodaySub').textContent = 'Today: ' + fmtCurrency(sum.today_cost || 0, sum.currency || currency) + ' (' + Number(sum.today_kwh || 0).toFixed(2) + ' kWh)';
  $('kpiRateBtn').textContent = fmtCurrency(rate, currency) + '/kWh · Edit';

  $('kpiMonthCost').textContent = fmtCurrency(sum.projected_monthly_cost || 0, sum.currency || currency) + '/mo';
  $('kpiMonthSub').textContent = 'Est. ' + Number(sum.projected_monthly_kwh || 0).toFixed(1) + ' kWh/mo at current pace';

  $('kpiEnergyLabel').textContent = rangeName + ' Energy Used';
  $('kpiPeriodEnergy').textContent = Number(sum.period_kwh || 0).toFixed(3) + ' kWh';
  $('kpiPeriodPeakSub').textContent = 'Peak draw: ' + (sum.peak_watts || 0) + ' W · Lifetime ' + Number(sum.lifetime_kwh || 0).toFixed(2) + ' kWh';

  $('kpiRuns').textContent = String(sum.period_cycles || 0) + ' runs';
  $('kpiRunsSub').textContent =
    Number(sum.period_cycles || 0) > 0
      ? fmtDuration(sum.period_runtime_sec) + ' total · Avg ' + fmtDuration(sum.avg_cycle_sec)
      : 'No pump cycles in this window';

  const fh = s.fleet_health || {};
  const fhStatus = fh.status || 'PROTECTED';
  const banner = $('fleetBanner');
  if (banner) {
    banner.className = 'shield-hero ' + (fhStatus === 'ACTION_REQUIRED' ? 'err' : (fhStatus === 'WATCH' ? 'warn' : 'ok'));
  }
  const fIco = $('fleetShieldIco');
  if (fIco) {
    fIco.innerHTML = fhStatus === 'ACTION_REQUIRED'
      ? '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
      : (fhStatus === 'WATCH'
        ? '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
        : '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>');
  }
  if ($('fleetHeadline')) $('fleetHeadline').textContent = fh.headline || (s.devices.length ? 'All Systems Protected' : 'Ready to Protect');
  if ($('fleetSub')) {
    $('fleetSub').textContent = s.devices.length
      ? (fh.protected_count || 0) + '/' + s.devices.length + ' protected · ' + (fh.total_runs_today || 0) + ' cycles today'
      : 'Pair a plug to guard sump pumps, freezers, wells, or cabins 24/7.';
  }

  // Property / Location Filter Pills (XSS-safe data attributes, no inline onclick interpolation)
  const locs = fh.locations || [];
  const locBar = $('locPills');
  if (locBar) {
    if (locs.length === 0) {
      selectedLocation = 'ALL';
      locBar.style.display = 'none';
    } else {
      if (selectedLocation !== 'ALL' && locs.indexOf(selectedLocation) === -1) selectedLocation = 'ALL';
      locBar.style.display = 'flex';
      let lp = '<button type="button" class="loc-pill ' + (selectedLocation === 'ALL' ? 'active' : '') + '" data-action="loc" data-loc="ALL">All Locations</button>';
      for (let i = 0; i < locs.length; i++) {
        lp += '<button type="button" class="loc-pill ' + (selectedLocation === locs[i] ? 'active' : '') + '" data-action="loc" data-loc="' + esc(locs[i]) + '">' + esc(locs[i]) + '</button>';
      }
      locBar.innerHTML = lp;
    }
  }

  // Chart + Foot + Per-Plug Bill Breakdown
  renderChart(an);
  $('cfEnergy').textContent = Number(sum.period_kwh || 0).toFixed(3) + ' kWh';
  $('cfPeak').textContent = (sum.peak_watts || 0) + ' W';
  $('cfToday').textContent = fmtCurrency(sum.today_cost || 0, sum.currency || currency);
  $('cfLifetime').textContent = fmtCurrency(sum.lifetime_cost || 0, sum.currency || currency) + ' (' + Number(sum.lifetime_kwh || 0).toFixed(2) + ' kWh)';

  const pbl = $('plugBillList');
  if (pbl) {
    const perDevs = Array.isArray(an.per_device) && an.per_device.length ? an.per_device : null;
    if (perDevs) {
      pbl.innerHTML = perDevs.map(function (pd) {
        return '<div class="cost-row">' +
          '<div><b>' + esc(pd.name) + '</b><div class="mut mono" style="font-size:.71rem">' + esc(pd.id) + ' · ' + Number(pd.cycles || 0) + ' cycles</div></div>' +
          '<div class="row" style="gap:18px">' +
            '<div style="text-align:right"><div class="mut" style="font-size:.7rem">' + esc(rangeName) + '</div><b class="num">' + fmtCurrency(pd.period_cost, currency) + '</b> <span class="mut num">(' + Number(pd.period_kwh || 0).toFixed(3) + ' kWh)</span></div>' +
            '<div style="text-align:right"><div class="mut" style="font-size:.7rem">Lifetime Bill</div><b class="num" style="color:var(--ok)">' + fmtCurrency(pd.lifetime_cost, currency) + '</b> <span class="mut num">(' + Number(pd.lifetime_kwh || 0).toFixed(2) + ' kWh)</span></div>' +
          '</div>' +
        '</div>';
      }).join('');
    } else if (!s.devices.length) {
      pbl.innerHTML = '<div class="mut">No plugs paired yet.</div>';
    } else {
      pbl.innerHTML = s.devices.map(function (d) {
        const dCost = Number(d.last_daily_kwh || 0) * rate;
        const lCost = Number(d.last_lifetime_kwh || 0) * rate;
        return '<div class="cost-row">' +
          '<div><b>' + esc(d.name) + '</b><div class="mut mono" style="font-size:.71rem">' + esc(d.id) + '</div></div>' +
          '<div class="row" style="gap:18px">' +
            '<div style="text-align:right"><div class="mut" style="font-size:.7rem">Today</div><b class="num">' + fmtCurrency(dCost, currency) + '</b> <span class="mut num">(' + Number(d.last_daily_kwh || 0).toFixed(3) + ' kWh)</span></div>' +
            '<div style="text-align:right"><div class="mut" style="font-size:.7rem">Lifetime Bill</div><b class="num" style="color:var(--ok)">' + fmtCurrency(lCost, currency) + '</b> <span class="mut num">(' + Number(d.last_lifetime_kwh || 0).toFixed(2) + ' kWh)</span></div>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }

  function applianceIcon(t) {
    if (t === 'freezer') return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/></svg>';
    if (t === 'well_pump') return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>';
    if (t === 'heat_tape') return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
    if (t === 'general') return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
    return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>';
  }
  function applianceLabel(t) {
    if (t === 'freezer') return 'Freezer';
    if (t === 'well_pump') return 'Well Pump';
    if (t === 'heat_tape') return 'Heat Tape';
    if (t === 'general') return 'Critical Load';
    return 'Sump Pump';
  }
  const clkIco = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>';
  const runIco = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
  const dayIco = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>';
  const shldIco = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
  const tuneIco = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>';
  const chartIco = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>';
  const trashIco = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
  const pwrBigIco = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>';
  const warnIco = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

  // Reconcile pending/completed relay commands & toast completions
  const nowClientSec = Math.floor(Date.now() / 1000);
  for (let i = 0; i < s.devices.length; i++) {
    const dev = s.devices[i];
    const loc = localPendingCmds[dev.id];
    const srvPend = dev.pending_command;
    const srvLast = dev.last_relay_command;
    if (srvLast && loc && srvLast.id === loc.id) {
      delete localPendingCmds[dev.id];
      if (!announcedCmdIds[srvLast.id]) {
        announcedCmdIds[srvLast.id] = true;
        if (srvLast.status === 'SUCCESS') {
          const okMsg = srvLast.type === 'RELAY_OFF' ? 'Power turned OFF' : (srvLast.type === 'RELAY_ON' ? 'Power turned ON' : 'Safety shutoff reset');
          showToast(dev.name + ': ' + okMsg, 'ok');
        } else {
          showToast(dev.name + ': Command failed — ' + (srvLast.result_msg || 'Rejected by plug'), 'err');
        }
      }
    } else if (loc && !srvPend && (nowClientSec - loc.ts) > 20) {
      delete localPendingCmds[dev.id];
    }
  }

  // Overview Appliance Health Cards (filtered by selectedLocation)
  const visibleDevs = selectedLocation === 'ALL'
    ? s.devices
    : s.devices.filter(function (d) { return (d.profile && d.profile.location) === selectedLocation; });
  $('devCount').textContent = String(visibleDevs.length);
  const dg = $('devGrid');
  if (!visibleDevs.length) {
    dg.innerHTML = '<div class="subcard mut" style="text-align:center;padding:28px">No plugs in this view. Tap <b>Pair Plug</b> to protect a pump, freezer, or cabin circuit.</div>';
  } else {
    dg.innerHTML = visibleDevs.map(function (d) {
      const prof = d.profile || { appliance_type: 'sump_pump', location: '', safe_power_lock: true };
      const ins = d.insight || { health_status: 'PROTECTED', headline: 'Protected', runs_today: 0, runs_last_hour: 0, last_run_epoch: 0, last_run_duration_sec: 0, warnings: [] };
      const onl = d.online_status === 'ONLINE';
      const locked = String(d.last_pump_state || '').indexOf('LOCKOUT') === 0;
      const hs = ins.health_status;
      const stCls = hs === 'ACTION_REQUIRED' ? 'err' : (hs === 'WATCH' ? 'warn' : 'ok');
      const stLbl = hs === 'ACTION_REQUIRED' ? 'Action Needed' : (hs === 'WATCH' ? 'Watch' : 'Protected');
      const todayCost = Number(d.last_daily_kwh || 0) * rate;
      const isRun = d.last_pump_state === 'RUNNING';
      const topWarn = ins.warnings && ins.warnings[0];
      const extraWarns = (ins.warnings && ins.warnings.length > 1) ? ins.warnings.slice(1) : [];
      const warnHtml = topWarn
        ? '<div class="insight-alert ' + (topWarn.severity === 'CRITICAL' ? 'err' : '') + '">' + warnIco +
            '<div style="min-width:0"><div><b>' + esc(topWarn.title) + ':</b> ' + esc(topWarn.detail) + '</div>' +
            (extraWarns.length
              ? '<div class="warn-more">+' + extraWarns.length + ' more: ' + extraWarns.map(function (w) { return esc(w.title); }).join(' · ') + '</div>'
              : '') +
          '</div></div>'
        : '';
      const noun = applianceLabel(prof.appliance_type);
      const lastRunStr = isRun
        ? '<b style="color:var(--ok)">Running now</b>'
        : (ins.last_run_epoch ? fmtRelAge(ins.last_run_epoch) + ' · ' + fmtDuration(ins.last_run_duration_sec) : 'No runs yet');

      const pend = d.pending_command || localPendingCmds[d.id] || null;
      let orbCls = 'off';
      let barCls = 'is-off';
      let stateLbl = 'Power OFF';
      let stateCls = 'off';
      let stateSub = 'Outlet disconnected · Tap icon to turn ON';
      let orbAttrs = 'data-action="relay" data-turn-on="1" title="Power is OFF — Tap to turn ON" aria-label="Power is OFF for ' + esc(d.name) + '. Tap to turn ON."';
      let guardVal = locked ? 'Shutoff Active' : (d.last_relay_on ? (prof.safe_power_lock ? 'Protected ON' : 'Outlet ON') : 'Switched OFF');

      if (pend) {
        orbCls = 'pending';
        barCls = 'is-pending';
        stateCls = 'pending';
        stateLbl = pend.type === 'RELAY_OFF' ? 'Turning OFF…' : (pend.type === 'RELAY_ON' ? 'Turning ON…' : 'Resetting…');
        stateSub = !onl ? 'Queued — plug is offline' : (pend.status === 'DELIVERED' ? 'Delivered to plug — confirming…' : 'Waiting for plug check-in…');
        orbAttrs = 'disabled title="' + esc(stateLbl) + '" aria-label="' + esc(stateLbl) + '"';
        guardVal = pend.type === 'RELAY_OFF' ? 'Switching OFF…' : (pend.type === 'RELAY_ON' ? 'Switching ON…' : 'Resetting…');
      } else if (locked) {
        orbCls = 'locked';
        barCls = 'is-lock';
        stateCls = 'locked';
        stateLbl = 'Safety Shutoff (OFF)';
        stateSub = 'Auto-shutoff active · Reset lockout to restore power';
        orbAttrs = 'disabled title="Safety lockout active — use Reset Lockout" aria-label="Outlet locked OFF for ' + esc(d.name) + '"';
      } else if (d.last_relay_on) {
        orbCls = 'on';
        barCls = 'is-on';
        stateCls = 'on';
        stateLbl = 'Power ON';
        stateSub = (isRun ? 'Running now · ' : 'Standby · ') + Number(d.last_power_w || 0).toFixed(0) + ' W' + (prof.safe_power_lock ? ' · Protected' : '') + ' · Tap icon to turn OFF';
        orbAttrs = prof.safe_power_lock
          ? 'data-action="cut" title="Power is ON — Tap to turn OFF (2-step lock)" aria-label="Power is ON for ' + esc(d.name) + '. Tap to turn OFF."'
          : 'data-action="relay" data-turn-on="0" title="Power is ON — Tap to turn OFF" aria-label="Power is ON for ' + esc(d.name) + '. Tap to turn OFF."';
      }

      const relayBarHtml =
        '<div class="relay-bar ' + barCls + '">' +
          '<div class="relay-left">' +
            '<button type="button" class="pwr-orb ' + orbCls + '" data-id="' + esc(d.id) + '" ' + orbAttrs + '>' + pwrBigIco + '</button>' +
            '<div class="relay-meta">' +
              '<div class="relay-state-lbl ' + stateCls + '">' + esc(stateLbl) + '</div>' +
              '<div class="relay-sub">' + esc(stateSub) + '</div>' +
            '</div>' +
          '</div>' +
          (locked && !pend ? '<button type="button" class="btn warn sm" data-action="reset-lockout" data-id="' + esc(d.id) + '">Reset Lockout</button>' : '') +
        '</div>';

      return '<div class="plug-card">' +
        '<div class="between">' +
          '<div class="row" style="gap:10px;min-width:0;flex-wrap:nowrap">' +
            '<div class="app-ico" title="' + esc(noun) + '">' + applianceIcon(prof.appliance_type) + '</div>' +
            '<div style="min-width:0">' +
              '<div class="row" style="gap:5px;flex-wrap:nowrap">' +
                '<span style="font-weight:700;font-size:.98rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(d.name) + '</span>' +
              '</div>' +
              '<div class="mut" style="font-size:.73rem">' + esc(noun) + (prof.location ? ' · ' + esc(prof.location) : '') + ' · ' + esc(ins.headline) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="row" style="gap:6px;flex-shrink:0">' +
            wifiBarsHtml(d.last_rssi_dbm) +
            '<span class="pill ' + stCls + '"><span class="dot ' + (onl && hs === 'PROTECTED' ? 'pulse' : '') + '"></span>' + stLbl + '</span>' +
          '</div>' +
        '</div>' +
        relayBarHtml +
        warnHtml +
        '<div class="plug-metrics">' +
          '<div class="pm"><div class="pm-l">' + clkIco + 'Last Cycle</div><div class="pm-v num">' + lastRunStr + '</div></div>' +
          '<div class="pm"><div class="pm-l">' + runIco + 'Today</div><div class="pm-v num">' + ins.runs_today + (ins.runs_today === 1 ? ' run' : ' runs') + (ins.runs_last_hour > 0 ? ' <span class="mut">(' + ins.runs_last_hour + '/hr)</span>' : '') + '</div></div>' +
          '<div class="pm"><div class="pm-l">' + dayIco + 'Est. Cost</div><div class="pm-v num" style="color:var(--ok)">' + fmtCurrency(todayCost, currency) + ' <span class="mut">(' + Number(d.last_daily_kwh || 0).toFixed(2) + ' kWh)</span></div></div>' +
          '<div class="pm"><div class="pm-l">' + shldIco + 'Outlet Guard</div><div class="pm-v" style="font-size:.86rem">' + guardVal + '</div></div>' +
        '</div>' +
        '<details class="tech-drawer" data-drawer-id="' + esc(d.id) + '" ' + (openDrawers[d.id] ? 'open' : '') + '>' +
          '<summary><span>Diagnostics &amp; Live Meter (' + Number(d.last_power_w || 0).toFixed(0) + ' W · ' + Number(d.last_voltage_v || 0).toFixed(0) + ' V)</span><span class="mut">' + fmtRelAge(d.last_seen) + '</span></summary>' +
          '<div class="tech-grid num">' +
            '<div>Power: <b>' + Number(d.last_power_w || 0).toFixed(1) + ' W</b> (' + Number(d.last_current_a || 0).toFixed(2) + ' A)</div>' +
            '<div>Line: <b>' + Number(d.last_voltage_v || 0).toFixed(1) + ' V</b> · PF ' + Number(d.last_power_factor || 0).toFixed(2) + '</div>' +
            '<div>Lifetime: <b>' + Number(d.last_lifetime_kwh || 0).toFixed(2) + ' kWh</b></div>' +
            '<div>Seen: ' + fmtTime(d.last_seen, tz) + '</div>' +
            '<div class="mono">ID: ' + esc(d.id) + '</div>' +
            '<div class="mono">FW: v' + esc(d.firmware_version) + '</div>' +
          '</div>' +
        '</details>' +
        '<div class="plug-foot">' +
          '<div class="plug-actions">' +
            '<button type="button" class="icon-btn" title="Appliance Profile &amp; Watchdogs" aria-label="Profile settings for ' + esc(d.name) + '" data-action="profile" data-id="' + esc(d.id) + '">' + tuneIco + '</button>' +
            '<button type="button" class="icon-btn" title="Energy &amp; Bill" aria-label="Energy and bill for ' + esc(d.name) + '" data-action="energy" data-id="' + esc(d.id) + '">' + chartIco + '</button>' +
            '<button type="button" class="icon-btn err" title="Remove Plug" aria-label="Remove ' + esc(d.name) + '" data-action="remove" data-id="' + esc(d.id) + '">' + trashIco + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  // History Ledger (no fallback to unfiltered s.sessions when analytics is loaded)
  const sessList = (Array.isArray(an.sessions) ? an.sessions : s.sessions) || [];
  $('histCount').textContent = sessList.length + (an.sessions_truncated ? '+' : '') + ' cycles';
  const hb = $('histBody');
  const hc = $('histCards');
  if (!sessList.length) {
    hb.innerHTML = '<tr><td colspan="7" class="mut" style="text-align:center;padding:28px">No pump cycles logged yet in this range. As your pump starts and stops, cycles &amp; electricity costs appear here automatically.</td></tr>';
    if (hc) hc.innerHTML = '<div class="subcard mut" style="text-align:center;padding:22px">No pump cycles logged yet in this range.</div>';
  } else {
    hb.innerHTML = sessList.map(function (x) {
      const kwh = Number(x.energy_wh || 0) / 1000;
      const cost = x.cost != null ? x.cost : kwh * rate;
      const sr = stopReasonLabel(x.stop_reason);
      return '<tr>' +
        '<td class="num">' + esc(fmtTime(x.start_epoch, tz)) + '</td>' +
        '<td><b>' + esc(x.device_name || x.device_id) + '</b></td>' +
        '<td class="num">' + fmtDuration(x.duration_sec) + '</td>' +
        '<td class="num">' + kwh.toFixed(4) + ' kWh</td>' +
        '<td class="num" style="color:var(--ok);font-weight:650">' + fmtCurrency(cost, currency) + '</td>' +
        '<td class="num">' + Math.round(x.avg_watts || 0) + ' / ' + Math.round(x.peak_watts || 0) + ' W</td>' +
        '<td><span class="pill ' + sr[1] + '">' + esc(sr[0]) + '</span></td>' +
      '</tr>';
    }).join('');
    if (hc) {
      hc.innerHTML = sessList.map(function (x) {
        const kwh = Number(x.energy_wh || 0) / 1000;
        const cost = x.cost != null ? x.cost : kwh * rate;
        const sr = stopReasonLabel(x.stop_reason);
        return '<div class="hist-card">' +
          '<div class="between">' +
            '<div><b>' + esc(x.device_name || x.device_id) + '</b><div class="mut num" style="font-size:.71rem">' + esc(fmtTime(x.start_epoch, tz)) + '</div></div>' +
            '<span class="pill ' + sr[1] + '">' + esc(sr[0]) + '</span>' +
          '</div>' +
          '<div class="hist-card-meta num">' +
            '<div><div class="mut" style="font-size:.68rem">Est. Cost</div><b style="color:var(--ok)">' + fmtCurrency(cost, currency) + '</b></div>' +
            '<div><div class="mut" style="font-size:.68rem">Duration</div><b>' + fmtDuration(x.duration_sec) + '</b></div>' +
            '<div><div class="mut" style="font-size:.68rem">Energy / Peak</div><b>' + kwh.toFixed(3) + ' kWh · ' + Math.round(x.peak_watts || 0) + 'W</b></div>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }

  // Alerts
  let unread = 0;
  for (let i = 0; i < s.alerts.length; i++) if (!s.alerts[i].acknowledged) unread++;
  const ub = $('unreadBadge');
  const ubMob = $('unreadBadgeMob');
  ub.textContent = String(unread);
  ub.style.display = unread > 0 ? 'inline-block' : 'none';
  if (ubMob) {
    ubMob.textContent = String(unread);
    ubMob.style.display = unread > 0 ? 'inline-block' : 'none';
  }

  const ackIco = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="20 6 9 17 4 12"/></svg>';
  const al = $('alertList');
  if (!s.alerts.length) {
    al.innerHTML = '<div class="subcard mut" style="text-align:center;padding:24px">All clear — no safety or offline alerts.</div>';
  } else {
    al.innerHTML = s.alerts.map(function (a) {
      const sevCls = a.severity === 'CRITICAL' ? 'err' : (a.severity === 'WARNING' ? 'warn' : 'ok');
      return '<div class="subcard" style="margin-bottom:9px;opacity:' + (a.acknowledged ? '0.62' : '1') + '">' +
        '<div class="between">' +
          '<div class="row">' +
            '<span class="pill ' + sevCls + '">' + esc(a.severity) + '</span>' +
            '<b style="font-size:.82rem">' + esc(a.type) + '</b>' +
            '<span class="mut mono" style="font-size:.71rem">' + esc(a.device_id) + '</span>' +
          '</div>' +
          '<div class="row">' +
            '<span class="mut num">' + fmtTime(a.ts_epoch, tz) + '</span>' +
            (a.acknowledged ? '' : '<button type="button" class="icon-btn ok" title="Mark Read" aria-label="Mark alert read" data-action="ack" data-id="' + Number(a.id) + '">' + ackIco + '</button>') +
          '</div>' +
        '</div>' +
        '<div style="font-size:.81rem;margin-top:6px">' + esc(a.message) + '</div>' +
      '</div>';
    }).join('');
  }
}

// Custom Interactive SVG Chart
function renderChart(an) {
  const wrap = $('chartSvgWrap');
  const tip = $('chartTip');
  tip.style.display = 'none';
  const buckets = an.buckets || [];
  const sum = an.summary || {};
  const currency = sum.currency || 'CAD';

  const metricMeta =
    chartMetric === 'cost'
      ? { title: 'Electricity Cost Over Time', grad: 'url(#gCost)', stroke: '#10b981', fmt: function (v) { return fmtCurrency(v, currency); } }
      : chartMetric === 'kwh'
        ? { title: 'Energy Usage (kWh)', grad: 'url(#gKwh)', stroke: '#0ea5e9', fmt: function (v) { return Number(v).toFixed(3) + ' kWh'; } }
        : { title: 'Pump Run Cycles', grad: 'url(#gRuns)', stroke: '#8b5cf6', fmt: function (v) { return Math.round(v) + ' runs'; } };

  $('chartTitle').textContent = metricMeta.title;
  $('chartSub').textContent = (sum.timezone || 'Local') + ' · ' + (chartRange === '24h' ? 'Hourly breakdown' : 'Daily breakdown');

  const vals = buckets.map(function (b) {
    return chartMetric === 'cost' ? b.cost : (chartMetric === 'kwh' ? b.energy_kwh : b.cycles);
  });
  const maxVal = Math.max.apply(null, vals.concat([0]));

  if (!buckets.length || maxVal <= 0) {
    wrap.innerHTML =
      '<div class="empty-chart">' +
        '<strong style="color:var(--fg)">No pump cycles recorded in this window</strong>' +
        '<span class="mut">Run history bars and live electricity cost appear automatically as soon as your plug logs its next pump cycle.</span>' +
      '</div>';
    return;
  }

  const cw = Math.max(300, Math.round(wrap.clientWidth || 720));
  const H = cw < 460 ? 220 : 250;
  const padL = cw < 460 ? 48 : 62;
  const padR = 12, padT = 16, padB = 34;
  const pw = cw - padL - padR;
  const ph = H - padT - padB;
  const yMax = maxVal * 1.15;

  let svg = '<svg class="chart-svg" viewBox="0 0 ' + cw + ' ' + H + '">' +
    '<defs>' +
      '<linearGradient id="gCost" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669" stop-opacity="0.72"/></linearGradient>' +
      '<linearGradient id="gKwh" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0284c7" stop-opacity="0.72"/></linearGradient>' +
      '<linearGradient id="gRuns" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#a78bfa"/><stop offset="100%" stop-color="#7c3aed" stop-opacity="0.72"/></linearGradient>' +
    '</defs>';

  // Gridlines & Y labels (4 steps)
  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const y = padT + ph - frac * ph;
    const val = yMax * frac;
    const lbl = chartMetric === 'runs' ? String(Math.round(val)) : (chartMetric === 'cost' ? fmtCurrency(val, currency) : val.toFixed(2));
    svg += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + y.toFixed(1) + '" stroke="var(--grid)" stroke-dasharray="' + (g === 0 ? '' : '3 4') + '"/>';
    svg += '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="var(--mut)" font-size="10.5" class="num">' + esc(lbl) + '</text>';
  }

  const slotW = pw / buckets.length;
  const barW = Math.max(3, Math.min(34, slotW * 0.64));
  const maxLabels = Math.max(4, Math.floor(pw / (cw < 460 ? 58 : 72)));
  const labelEvery = Math.max(1, Math.ceil(buckets.length / maxLabels));

  svg += '<rect id="cGuide" x="0" y="' + padT + '" width="' + slotW.toFixed(1) + '" height="' + ph + '" rx="4" fill="var(--acc)" opacity="0"/>';

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const v = vals[i];
    const cx = padL + i * slotW + slotW / 2;
    const bx = cx - barW / 2;
    const bh = v > 0 ? Math.max(3, (v / yMax) * ph) : 0;
    const by = padT + ph - bh;

    if (bh > 0) {
      svg += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="4" fill="' + metricMeta.grad + '"/>';
    } else {
      svg += '<rect x="' + bx.toFixed(1) + '" y="' + (padT + ph - 1.5).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="1.5" rx="1" fill="var(--grid)"/>';
    }
    if (b.abnormal_stops > 0) {
      svg += '<circle cx="' + cx.toFixed(1) + '" cy="' + Math.max(padT + 4, by - 6).toFixed(1) + '" r="3.5" fill="var(--warn)"/>';
    }
    if (i % labelEvery === 0 || i === buckets.length - 1) {
      svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" fill="var(--mut)" font-size="10.5" class="num">' + esc(b.label) + '</text>';
    }
    svg += '<rect x="' + (padL + i * slotW).toFixed(1) + '" y="' + padT + '" width="' + slotW.toFixed(1) + '" height="' + ph + '" fill="transparent" data-idx="' + i + '" class="c-hit"/>';
  }
  svg += '</svg>';
  wrap.innerHTML = svg;

  const guide = $('cGuide');
  const hits = wrap.querySelectorAll('.c-hit');
  function showBarTip(idx) {
    const b = buckets[idx];
    if (!b) return;
    if (guide) {
      guide.setAttribute('x', (padL + idx * slotW).toFixed(1));
      guide.setAttribute('opacity', '0.10');
    }
    tip.innerHTML =
      '<div class="chart-tip-title">' + esc(b.label) + (b.abnormal_stops ? ' · <span style="color:var(--warn)">' + b.abnormal_stops + ' shutoff</span>' : '') + '</div>' +
      '<div class="chart-tip-row"><span>Cost</span><b style="color:var(--ok)">' + fmtCurrency(b.cost, currency) + '</b></div>' +
      '<div class="chart-tip-row"><span>Energy</span><b>' + Number(b.energy_kwh).toFixed(4) + ' kWh</b></div>' +
      '<div class="chart-tip-row"><span>Pump Cycles</span><b>' + b.cycles + ' runs</b></div>' +
      '<div class="chart-tip-row"><span>Total Runtime</span><b>' + fmtDuration(b.runtime_sec) + '</b></div>' +
      '<div class="chart-tip-row"><span>Peak Power</span><b>' + b.peak_watts + ' W</b></div>';
    tip.style.display = 'block';
    const rect = wrap.getBoundingClientRect();
    const xPx = ((padL + (idx + 0.5) * slotW) / cw) * rect.width;
    const tipW = tip.offsetWidth || 190;
    const leftPx = xPx + tipW + 24 > rect.width ? Math.max(8, xPx - tipW - 14) : Math.min(rect.width - tipW - 8, xPx + 14);
    tip.style.left = leftPx + 'px';
    tip.style.top = '14px';
  }
  for (let i = 0; i < hits.length; i++) {
    hits[i].addEventListener('mouseenter', function () {
      showBarTip(Number(this.getAttribute('data-idx')));
    });
    hits[i].addEventListener('click', function (ev) {
      ev.stopPropagation();
      showBarTip(Number(this.getAttribute('data-idx')));
    });
    hits[i].addEventListener('mouseleave', function () {
      if (guide) guide.setAttribute('opacity', '0');
      tip.style.display = 'none';
    });
  }
}

// Actions
function openPairModal() {
  $('pairModal').classList.add('open');
  $('pairOut').style.display = 'none';
  $('pairDoneBox').style.display = 'none';
  $('pairNameIn').focus();
}
function closePairModal() {
  $('pairModal').classList.remove('open');
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
async function genCode() {
  try {
    const d = await api('/portal/pair-code', {
      method: 'POST',
      body: JSON.stringify({ name: $('pairNameIn').value.trim() })
    });
    activeCode = d.code;
    $('pairOut').style.display = 'block';
    $('pairDoneBox').style.display = 'none';
    $('pairCodeTxt').textContent = d.formatted_code;
    $('pairSrvTxt').textContent = d.server_url;
    $('pairPollMsg').textContent = 'Waiting for plug to claim code...';
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async function () {
      try {
        const st = await api('/portal/pair-code/' + activeCode);
        if (st.status === 'claimed') {
          clearInterval(pollTimer);
          pollTimer = null;
          $('pairPollMsg').textContent = '';
          if (st.claimed_device_id && ($('pairTypeIn') || $('pairLocIn'))) {
            try {
              await api('/portal/devices/' + encodeURIComponent(st.claimed_device_id), {
                method: 'PATCH',
                body: JSON.stringify({
                  appliance_type: $('pairTypeIn') ? $('pairTypeIn').value : 'sump_pump',
                  location: $('pairLocIn') ? $('pairLocIn').value.trim() : ''
                })
              });
            } catch {}
          }
          $('pairDoneBox').style.display = 'block';
          loadAll();
        } else if (st.status === 'expired') {
          clearInterval(pollTimer);
          pollTimer = null;
          $('pairPollMsg').textContent = 'Code expired — click Generate again.';
        }
      } catch {}
    }, 2000);
  } catch (err) {
    showToast(err.message || 'Could not generate pairing code', 'err');
  }
}
async function copyText(id, btn) {
  const txt = ($(id) && $(id).textContent) || '';
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(txt);
      ok = true;
    }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }
  if (!ok) {
    showToast('Copy failed — please select and copy manually.', 'err');
    return;
  }
  if (btn) {
    const prev = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(function () { btn.textContent = prev; }, 1600);
  }
}

function openRateModal() {
  if (lastState && lastState.account) {
    $('mRate').value = String(lastState.account.electricity_rate_per_kwh != null ? lastState.account.electricity_rate_per_kwh : 0.15);
    $('mCurrency').value = lastState.account.currency || 'CAD';
  }
  $('rateMsg').textContent = '';
  $('rateModal').classList.add('open');
}
function closeRateModal() { $('rateModal').classList.remove('open'); }
async function saveQuickRate(e) {
  e.preventDefault();
  if (!lastState) return;
  const acc = lastState.account;
  $('rateMsg').textContent = 'Updating...';
  try {
    await api('/portal/settings', {
      method: 'PUT',
      body: JSON.stringify({
        timezone: acc.timezone,
        offline_timeout_sec: Number(acc.offline_timeout_sec || 300),
        electricity_rate_per_kwh: Number($('mRate').value),
        currency: $('mCurrency').value.trim().toUpperCase()
      })
    });
    settingsDirty = false;
    closeRateModal();
    loadAll();
  } catch (err) { $('rateMsg').textContent = err.message; }
}

async function autoSyncTz() {
  if (!detectedTz) return;
  $('sTz').value = detectedTz;
  settingsDirty = true;
  await saveSettings(null, true);
}
async function saveSettings(e, forceSync) {
  if (e) e.preventDefault();
  $('setMsg').textContent = 'Saving...';
  try {
    const res = await api('/portal/settings', {
      method: 'PUT',
      body: JSON.stringify({
        timezone: $('sTz').value.trim(),
        offline_timeout_sec: Number($('sTimeout').value),
        sync_devices: Boolean(forceSync),
        electricity_rate_per_kwh: Number($('sRate').value),
        currency: $('sCurrency').value.trim().toUpperCase() || 'CAD',
        secondary_email: $('sBackupEmail') ? $('sBackupEmail').value.trim() : '',
        notify: {
          email_enabled: $('sEmailEn').value === 'true',
          email_to: $('sEmailTo').value.trim(),
          secondary_email: $('sBackupEmail') ? $('sBackupEmail').value.trim() : '',
          sms_enabled: $('sSmsEn').value === 'true',
          sms_to: $('sSmsTo').value.trim(),
          ntfy_enabled: $('sNtfyEn').value === 'true',
          ntfy_topic: $('sNtfyTopic').value.trim(),
          discord_enabled: Boolean($('sDiscordUrl').value.trim()),
          discord_webhook_url: $('sDiscordUrl').value.trim(),
          push_enabled: true,
          push_on_status_change: $('sPushStatus') ? $('sPushStatus').value === 'true' : true,
          push_on_alerts: $('sPushAlerts') ? $('sPushAlerts').value === 'true' : true
        }
      })
    });
    settingsDirty = false;
    $('setMsg').textContent = res.synced_devices > 0
      ? 'Saved & auto-synced timezone to ' + res.synced_devices + ' plug' + (res.synced_devices === 1 ? '' : 's') + '!'
      : 'Settings saved!';
    loadAll();
  } catch (err) { $('setMsg').textContent = err.message; }
}

function setLocation(loc) {
  selectedLocation = loc || 'ALL';
  if (lastState) renderPortal(lastState, lastAnalytics || { summary: {}, buckets: [], sessions: null });
}
function openProfileModal(id) {
  if (!lastState || !lastState.devices) return;
  const dev = lastState.devices.find(function (d) { return d.id === id; });
  if (!dev) return;
  editingProfileId = id;
  const prof = dev.profile || {};
  $('pName').value = dev.name || '';
  $('pType').value = prof.appliance_type || 'sump_pump';
  $('pLoc').value = prof.location || '';
  $('pShort').value = String(prof.short_cycle_limit_hr != null ? prof.short_cycle_limit_hr : 8);
  $('pInact').value = String(prof.inactivity_warn_hours != null ? prof.inactivity_warn_hours : 0);
  $('pLock').checked = prof.safe_power_lock !== false;
  $('profMsg').textContent = '';
  $('profileModal').classList.add('open');
}
function closeProfileModal() { $('profileModal').classList.remove('open'); editingProfileId = ''; }
function onPresetChange() {
  const t = $('pType').value;
  if (t === 'sump_pump') { $('pShort').value = '8'; $('pInact').value = '0'; $('pLock').checked = true; }
  else if (t === 'freezer') { $('pShort').value = '6'; $('pInact').value = '6'; $('pLock').checked = true; }
  else if (t === 'well_pump') { $('pShort').value = '10'; $('pInact').value = '48'; $('pLock').checked = true; }
  else if (t === 'heat_tape') { $('pShort').value = '8'; $('pInact').value = '0'; $('pLock').checked = true; }
  else { $('pShort').value = '12'; $('pInact').value = '0'; $('pLock').checked = false; }
}
async function saveProfile(e) {
  e.preventDefault();
  if (!editingProfileId) return;
  $('profMsg').textContent = 'Saving...';
  try {
    await api('/portal/devices/' + encodeURIComponent(editingProfileId), {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('pName').value.trim(),
        appliance_type: $('pType').value,
        location: $('pLoc').value.trim(),
        short_cycle_limit_hr: Number($('pShort').value || 0),
        inactivity_warn_hours: Number($('pInact').value || 0),
        safe_power_lock: Boolean($('pLock').checked)
      })
    });
    closeProfileModal();
    loadAll();
  } catch (err) { $('profMsg').textContent = err.message; }
}
function openCutModal(id, name, noun) {
  pendingCutId = id;
  $('cutMsg').textContent = 'Are you sure you want to cut power to "' + name + '" (' + noun + ')? While off, it cannot protect against flooding, spoilage, or freeze-ups.';
  $('cutModal').classList.add('open');
}
function closeCutModal() { $('cutModal').classList.remove('open'); pendingCutId = ''; }
async function confirmCutPower() {
  if (!pendingCutId) return;
  const target = pendingCutId;
  closeCutModal();
  await sendCmd(target, 'RELAY_OFF', {});
}
async function sendTestAlert() {
  try {
    $('setMsg').textContent = 'Sending test alert...';
    const r = await api('/portal/test-alert', { method: 'POST' });
    $('setMsg').textContent = r.results.length
      ? r.results.map(function (x) { return x.channel + ': ' + (x.ok ? 'OK' : x.error); }).join(' | ')
      : 'Enable Email, SMS, ntfy, or Discord first.';
  } catch (err) {
    $('setMsg').textContent = err.message || 'Test alert failed';
  }
}
async function toggleRelay(id, turnOn, name) {
  if (!turnOn && !confirm('Turn OFF relay power for "' + name + '"? Make sure this pump can safely remain powered off.')) return;
  await sendCmd(id, turnOn ? 'RELAY_ON' : 'RELAY_OFF', {});
}
async function sendCmd(id, type, payload) {
  const isRelayCmd = (type === 'RELAY_ON' || type === 'RELAY_OFF' || type === 'RESET_LOCKOUT');
  try {
    if (isRelayCmd) {
      localPendingCmds[id] = { id: 'optimistic-' + Date.now(), type: type, status: 'PENDING', ts: Math.floor(Date.now() / 1000) };
      if (lastState) renderPortal(lastState, lastAnalytics || { summary: {}, buckets: [], sessions: null });
    }
    const res = await api('/portal/devices/' + encodeURIComponent(id) + '/command', {
      method: 'POST',
      body: JSON.stringify({ type: type, payload: payload || {} })
    });
    if (isRelayCmd && res && res.id) {
      localPendingCmds[id] = { id: res.id, type: type, status: 'PENDING', ts: Math.floor(Date.now() / 1000) };
    }
    showToast('Command queued — waiting for plug check-in.', 'ok');
    await loadAll(true);
    schedulePoll();
  } catch (err) {
    if (isRelayCmd) {
      delete localPendingCmds[id];
      if (lastState) renderPortal(lastState, lastAnalytics || { summary: {}, buckets: [], sessions: null });
    }
    showToast(err.message || 'Failed to queue command', 'err');
  }
}
async function removePlug(id, name) {
  if (!confirm('Remove "' + name + '" from Smart Pump Cloud?')) return;
  try {
    await api('/portal/devices/' + encodeURIComponent(id), { method: 'DELETE' });
    showToast('Plug removed.', 'ok');
    loadAll();
  } catch (err) {
    showToast(err.message || 'Failed to remove plug', 'err');
  }
}
async function ackAlert(id) {
  try {
    await api('/portal/alerts/' + Number(id) + '/ack', { method: 'POST' });
    loadAll();
  } catch (err) {
    showToast(err.message || 'Failed to acknowledge alert', 'err');
  }
}
function exportSessionsCsv() {
  window.location.href = '/api/v1/portal/sessions.csv?range=' + encodeURIComponent(chartRange) + '&device_id=' + encodeURIComponent(selectedDeviceId);
}

// Delegated listeners for dynamically rendered device/location/alert buttons (zero XSS risk)
function findDeviceById(id) {
  if (!lastState || !lastState.devices) return null;
  for (let i = 0; i < lastState.devices.length; i++) {
    if (lastState.devices[i].id === id) return lastState.devices[i];
  }
  return null;
}

document.addEventListener('click', function (e) {
  if (!e.target.closest || !e.target.closest('#chartSvgWrap')) {
    if ($('cGuide')) $('cGuide').setAttribute('opacity', '0');
    if ($('chartTip')) $('chartTip').style.display = 'none';
  }
  const actEl = e.target.closest ? e.target.closest('[data-action]') : null;
  if (!actEl) return;
  const action = actEl.getAttribute('data-action');
  const id = actEl.getAttribute('data-id') || '';
  if (action === 'loc') {
    setLocation(actEl.getAttribute('data-loc') || 'ALL');
    return;
  }
  if (action === 'ack') {
    ackAlert(id);
    return;
  }
  const dev = findDeviceById(id);
  const name = dev ? dev.name : id;
  if (action === 'cut') {
    const t = dev && dev.profile ? dev.profile.appliance_type : 'sump_pump';
    const noun = t === 'freezer' ? 'Freezer' : (t === 'well_pump' ? 'Well Pump' : (t === 'heat_tape' ? 'Heat Tape' : (t === 'general' ? 'Critical Load' : 'Sump Pump')));
    openCutModal(id, name, noun);
  } else if (action === 'relay') {
    toggleRelay(id, actEl.getAttribute('data-turn-on') === '1', name);
  } else if (action === 'reset-lockout') {
    sendCmd(id, 'RESET_LOCKOUT', { relay_on: true });
  } else if (action === 'profile') {
    openProfileModal(id);
  } else if (action === 'energy') {
    openPlugEnergy(id);
  } else if (action === 'remove') {
    removePlug(id, name);
  }
});

document.addEventListener('toggle', function (e) {
  const el = e.target;
  if (el && el.getAttribute && el.classList && el.classList.contains('tech-drawer')) {
    const did = el.getAttribute('data-drawer-id');
    if (did) openDrawers[did] = Boolean(el.open);
  }
}, true);

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { closePairModal(); closeRateModal(); closeProfileModal(); closeCutModal(); }
});
let resizeTimer = null;
window.addEventListener('resize', function () {
  if (!lastAnalytics || activeTab !== 'energy') return;
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function () { renderChart(lastAnalytics); }, 140);
});

let refreshPollTimer = null;
function hasPendingRelayWork() {
  if (Object.keys(localPendingCmds).length > 0) return true;
  if (!lastState || !Array.isArray(lastState.devices)) return false;
  for (let i = 0; i < lastState.devices.length; i++) {
    if (lastState.devices[i].pending_command) return true;
  }
  return false;
}
function schedulePoll() {
  if (refreshPollTimer) clearTimeout(refreshPollTimer);
  const delayMs = hasPendingRelayWork() ? 2500 : 10000;
  refreshPollTimer = setTimeout(async function () {
    if (isAuthenticated) await loadAll(true);
    schedulePoll();
  }, delayMs);
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    swRegistration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return swRegistration;
  } catch (err) {
    return null;
  }
}

async function refreshPushUi(pushInfo) {
  const pill = $('pushStatusPill');
  const btn = $('pushToggleBtn');
  const countEl = $('pushSubCount');
  const iosHint = $('pushIosHint');
  if (!pill || !btn) return;

  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ||
    Boolean(window.navigator.standalone);
  if (iosHint) {
    iosHint.style.display = (isIos && !isStandalone) ? 'block' : 'none';
  }

  const subCount = pushInfo && typeof pushInfo.subscription_count === 'number' ? pushInfo.subscription_count : 0;
  if (countEl) {
    countEl.textContent = subCount > 0 ? (subCount + ' device' + (subCount === 1 ? '' : 's') + ' subscribed') : 'No devices subscribed';
  }

  if (pushInfo && pushInfo.configured === false) {
    pill.className = 'pill warn';
    pill.textContent = 'Server VAPID Not Set';
    btn.disabled = true;
    btn.textContent = 'Unavailable';
    return;
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    pill.className = 'pill warn';
    pill.textContent = isIos && !isStandalone ? 'Install to Home Screen' : 'Not Supported';
    btn.disabled = true;
    btn.textContent = 'Enable Phone Push';
    return;
  }

  if (Notification.permission === 'denied') {
    pill.className = 'pill err';
    pill.textContent = 'Blocked in Browser';
    btn.disabled = true;
    btn.textContent = 'Blocked';
    return;
  }

  btn.disabled = false;
  try {
    const reg = swRegistration || await navigator.serviceWorker.getRegistration('/') || await registerServiceWorker();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      pill.className = 'pill ok';
      pill.textContent = 'Subscribed on This Device';
      btn.className = 'btn sec sm';
      btn.textContent = 'Disable on This Device';
    } else {
      pill.className = 'pill';
      pill.textContent = 'Not Subscribed';
      btn.className = 'btn ok sm';
      btn.textContent = 'Enable Phone Push';
    }
  } catch (err) {
    pill.className = 'pill warn';
    pill.textContent = 'Unavailable';
    btn.disabled = true;
  }
}

async function toggleWebPush() {
  const btn = $('pushToggleBtn');
  if (!btn) return;
  btn.disabled = true;
  try {
    const reg = swRegistration || await registerServiceWorker();
    if (!reg || !reg.pushManager) {
      showToast('Push notifications require HTTPS and a supported PWA browser.');
      return;
    }
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      const endpoint = existing.endpoint;
      await existing.unsubscribe();
      await api('/portal/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint })
      });
      showToast('Phone push disabled for this device.');
      await loadAll(true);
      return;
    }

    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Notification permission was not granted.');
      await refreshPushUi(lastState && lastState.push ? lastState.push : null);
      return;
    }

    let publicKey = lastState && lastState.push ? lastState.push.public_key : '';
    if (!publicKey) {
      const kRes = await api('/portal/push/vapid-key');
      if (!kRes.configured || !kRes.public_key) {
        showToast('Server VAPID keys are not configured yet.');
        return;
      }
      publicKey = kRes.public_key;
    }

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey)
    });
    const p256dhBuf = sub.getKey('p256dh');
    const authBuf = sub.getKey('auth');
    if (!p256dhBuf || !authBuf) {
      throw new Error('Browser did not provide push encryption keys');
    }

    await api('/portal/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: sub.endpoint,
        keys: {
          p256dh: arrayBufferToBase64Url(p256dhBuf),
          auth: arrayBufferToBase64Url(authBuf)
        },
        user_agent: (navigator.userAgent || '').slice(0, 250)
      })
    });
    showToast('Phone push enabled! You will be notified on pump events & alerts.');
    await loadAll(true);
  } catch (err) {
    showToast((err && err.message) ? err.message : 'Failed to update push subscription');
  } finally {
    btn.disabled = false;
  }
}

(async function boot() {
  registerServiceWorker();
  const params = new URLSearchParams(location.search);
  const urlToken = params.get('token');
  const urlTab = params.get('tab');
  const legacyToken = urlToken || localStorage.getItem('spm_cloud_token') || '';
  if (urlToken || urlTab) history.replaceState({}, '', '/');
  if (legacyToken) {
    localStorage.removeItem('spm_cloud_token');
    try {
      await api('/auth/token-login', { method: 'POST', body: JSON.stringify({ token: legacyToken }) });
    } catch {}
  }
  await loadAll(true);
  if (urlTab && ['overview', 'energy', 'history', 'alerts', 'settings'].indexOf(urlTab) !== -1) {
    setTab(urlTab);
  }
  schedulePoll();
})();
`;
