import { PORTAL_SCRIPT } from './portalScript.js';
import { PORTAL_STYLES } from './portalStyles.js';

function escHtml(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPortalHtml(appName = 'Smart Pump Cloud'): string {
  const safeAppName = escHtml(appName || 'Smart Pump Cloud');
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#09090b">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Smart Pump">
<title>${safeAppName} — Pump Watchdog &amp; Energy Analytics</title>
<style>${PORTAL_STYLES}</style>
<script>(function(){try{var m=localStorage.getItem('spm_theme_mode')||'auto';var h=new Date().getHours();var d=m==='dark'||(m==='auto'&&(h<6||h>=19));document.documentElement.classList.toggle('dark',d);var tc=document.querySelector('meta[name="theme-color"]');if(tc)tc.setAttribute('content',d?'#09090b':'#f8fafc');}catch(e){}})();</script>
</head>
<body>
<div id="htip" role="tooltip"></div>
<div id="toast" class="toast" role="status" aria-live="polite"></div>
<datalist id="tzList"></datalist>

<header class="topbar">
  <div class="topbar-in">
    <div class="brand">
      <div class="logo" aria-hidden="true">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
      </div>
      <div class="brand-txt">
        <div class="brand-title">${safeAppName}</div>
        <div class="brand-sub">Watchdog &amp; Energy</div>
      </div>
    </div>

    <div id="topNav" class="seg" style="display:none">
      <button id="nav-overview" type="button" class="seg-btn active" onclick="setTab('overview')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>Overview</button>
      <button id="nav-energy" type="button" class="seg-btn" onclick="setTab('energy')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>Energy</button>
      <button id="nav-history" type="button" class="seg-btn" onclick="setTab('history')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>History</button>
      <button id="nav-alerts" type="button" class="seg-btn" onclick="setTab('alerts')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>Alerts <span id="unreadBadge" class="badge-ct" style="display:none">0</span></button>
      <button id="nav-settings" type="button" class="seg-btn" onclick="setTab('settings')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.44 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>Settings</button>
    </div>

    <div class="row" style="gap:6px;flex-wrap:nowrap;flex-shrink:0">
      <span id="syncPill" class="pill ok" style="display:none"><span class="dot pulse"></span>Live</span>
      <button id="addPlugTopBtn" type="button" class="btn ok sm" style="display:none" title="Pair New Plug" aria-label="Pair New Plug" onclick="openPairModal()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span class="hide-xs">Add</span></button>
      <button id="themeBtn" type="button" class="icon-btn theme-pill" aria-label="Cycle theme (Auto / Light / Dark)" onclick="toggleTheme()"></button>
      <button id="signOutBtn" type="button" class="icon-btn err" style="display:none" title="Sign Out" aria-label="Sign Out" onclick="signOut()"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg></button>
    </div>
  </div>
</header>

<main class="shell">
  <!-- VIEW 1: COMMERCIAL SIGN IN / CREATE ACCOUNT -->
  <section id="authView" class="auth-shell">
    <div class="card">
      <div class="between" style="margin-bottom:12px">
        <div class="pill ok"><span class="dot pulse"></span>Cloudflare Watchdog</div>
        <div class="seg">
          <button id="authTabLogin" type="button" class="seg-btn active" onclick="setAuthMode('login')">Sign In</button>
          <button id="authTabReg" type="button" class="seg-btn" onclick="setAuthMode('register')">Create Account</button>
        </div>
      </div>

      <h2>Prevent Floods, Spoiled Food &amp; Burned-Out Motors</h2>
      <p class="mut" style="margin:6px 0 8px">Real-time outage, short-cycling, and failure alerts before a \$15,000 disaster happens.</p>
      <div class="niche-tags">
        <span class="niche-tag">Sump Pumps</span>
        <span class="niche-tag">Chest Freezers</span>
        <span class="niche-tag">Well Pumps</span>
        <span class="niche-tag">Cabins &amp; Rentals</span>
      </div>

      <!-- SIGN IN FORM -->
      <form id="loginForm" onsubmit="loginAccount(event)">
        <div style="margin-bottom:12px">
          <label class="fl">Email Address</label>
          <input id="loginEmail" type="email" required autocomplete="email" placeholder="you@example.com">
        </div>
        <div style="margin-bottom:15px">
          <label class="fl">Password</label>
          <input id="loginPass" type="password" required autocomplete="current-password" placeholder="Enter your password">
        </div>
        <button class="btn ok" type="submit" style="width:100%;padding:10px">Sign In</button>
      </form>

      <!-- CREATE ACCOUNT FORM -->
      <form id="registerForm" style="display:none" onsubmit="registerAccount(event)">
        <div style="margin-bottom:11px">
          <label class="fl">Your Name <span style="font-weight:400">(optional)</span></label>
          <input id="regName" autocomplete="name" placeholder="Alex">
        </div>
        <div style="margin-bottom:11px">
          <label class="fl">Alert Email <button type="button" class="hq" data-h="Account &amp; Alerts|Used to sign in and receive urgent pump &amp; offline watchdog notifications.">?</button></label>
          <input id="regEmail" type="email" required autocomplete="email" placeholder="you@example.com">
        </div>
        <div style="margin-bottom:11px">
          <label class="fl">Password <span style="font-weight:400">(min 8 characters)</span></label>
          <input id="regPass" type="password" required minlength="8" autocomplete="new-password" placeholder="Create a strong password">
        </div>
        <div style="margin-bottom:15px">
          <label class="fl">Local Timezone <button type="button" class="hq" data-h="Automatic Sync|Auto-detected from your browser. Type any city or region to search, and every plug you pair receives the matching DST clock automatically.">?</button></label>
          <input id="regTz" list="tzList" autocomplete="off" onfocus="ensureTzList()" placeholder="Search city or region">
        </div>
        <button class="btn ok" type="submit" style="width:100%;padding:10px">Create Free Account</button>
      </form>

      <details style="margin-top:16px;padding-top:12px;border-top:1px solid var(--bd)">
        <summary class="mut" style="cursor:pointer;font-weight:600">Have an early-access Status Token?</summary>
        <div class="row" style="margin-top:10px">
          <input id="tokIn" placeholder="spms_..." style="flex:1">
          <button class="btn sec" type="button" onclick="useExistingToken()">Continue</button>
        </div>
      </details>
      <div id="authMsg" class="msg"></div>
    </div>
  </section>

  <!-- VIEW 2: PRIVATE PORTAL -->
  <section id="portalView" style="display:none">
    <div id="upgradePassBanner" class="card" style="display:none;border-color:rgba(245,158,11,.45)">
      <div class="between" style="margin-bottom:10px">
        <div>
          <strong style="color:var(--warn)">Set a Password to Replace Your Token Link</strong>
          <div class="mut">Signed in as <b id="upgradeEmail"></b>. Create a password so you can sign in cleanly without any token in the URL.</div>
        </div>
      </div>
      <form class="row" onsubmit="upgradePassword(event)">
        <input id="upPassIn" type="password" required minlength="8" autocomplete="new-password" placeholder="New password (min 8 chars)" style="flex:1;min-width:220px">
        <button class="btn ok" type="submit">Save Password</button>
        <span id="upPassMsg" class="msg" style="margin-top:0"></span>
      </form>
    </div>

    <!-- Shared Analytics Filter Strip (Energy & History Tabs Only) -->
    <div id="analyticsBar" class="between" style="display:none;margin-bottom:14px">
      <div class="row">
        <span class="mut" style="font-weight:600">Plug:</span>
        <select id="devFilter" onchange="onDeviceFilterChange()" style="width:auto;min-width:170px;padding:6px 10px;font-weight:600"></select>
      </div>
      <div class="seg">
        <button type="button" class="seg-btn" data-range="24h" onclick="setRange('24h')">24H</button>
        <button type="button" class="seg-btn active" data-range="7d" onclick="setRange('7d')">7D</button>
        <button type="button" class="seg-btn" data-range="30d" onclick="setRange('30d')">30D</button>
        <button type="button" class="seg-btn" data-range="90d" onclick="setRange('90d')">90D</button>
      </div>
    </div>

    <!-- TAB 1: OVERVIEW (Peace-of-Mind Hero + Property Filter + Appliance Health Cards) -->
    <div id="tab-overview">
      <div id="fleetBanner" class="shield-hero ok">
        <div class="row" style="gap:12px;flex-wrap:nowrap;min-width:0">
          <div id="fleetShieldIco" class="shield-badge" aria-hidden="true">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>
          </div>
          <div style="min-width:0">
            <div class="row" style="gap:7px">
              <h3 id="fleetHeadline">All Systems Protected</h3>
              <span id="devCount" class="pill">0</span>
            </div>
            <div id="fleetSub" class="mut">Watchdog monitoring active across all plugs</div>
          </div>
        </div>
        <button type="button" class="btn ok sm" onclick="openPairModal()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Pair Plug</button>
      </div>
      <div id="locPills" class="loc-pills" style="display:none"></div>
      <div id="devGrid" class="plug-grid"></div>
    </div>

    <!-- TAB 2: ENERGY & BILL -->
    <div id="tab-energy" style="display:none">
      <!-- KPI Strip -->
      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-top">
            <span id="kpiPeriodLabel" class="kpi-lbl">7-Day Electricity Cost</span>
            <span class="kpi-ico" style="color:var(--ok)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></span>
          </div>
          <div id="kpiPeriodCost" class="kpi-val num">$0.00</div>
          <div class="kpi-sub">
            <span id="kpiTodaySub">Today: $0.00</span>
            <button id="kpiRateBtn" type="button" class="rate-chip" onclick="openRateModal()">$0.15/kWh · Edit</button>
          </div>
        </div>

        <div class="kpi">
          <div class="kpi-top">
            <span class="kpi-lbl">Projected Monthly Bill</span>
            <span class="kpi-ico" style="color:var(--acc)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg></span>
          </div>
          <div id="kpiMonthCost" class="kpi-val num">$0.00/mo</div>
          <div class="kpi-sub"><span id="kpiMonthSub">Estimating from run history</span></div>
        </div>

        <div class="kpi">
          <div class="kpi-top">
            <span id="kpiEnergyLabel" class="kpi-lbl">7-Day Energy Used</span>
            <span class="kpi-ico" style="color:var(--acc)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg></span>
          </div>
          <div id="kpiPeriodEnergy" class="kpi-val num">0.000 kWh</div>
          <div class="kpi-sub"><span id="kpiPeriodPeakSub">Peak draw: 0 W</span></div>
        </div>

        <div class="kpi">
          <div class="kpi-top">
            <span class="kpi-lbl">Pump Cycles</span>
            <span class="kpi-ico" style="color:var(--violet)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg></span>
          </div>
          <div id="kpiRuns" class="kpi-val num">0 runs</div>
          <div class="kpi-sub"><span id="kpiRunsSub">No pump cycles yet</span></div>
        </div>
      </div>

      <!-- Run History & Cost Chart Card -->
      <div class="card">
        <div class="between">
          <div>
            <h3 id="chartTitle">Electricity Cost Over Time</h3>
            <div id="chartSub" class="mut">Daily breakdown</div>
          </div>
          <div class="seg">
            <button type="button" class="seg-btn active" data-metric="cost" onclick="setMetric('cost')">Cost ($)</button>
            <button type="button" class="seg-btn" data-metric="kwh" onclick="setMetric('kwh')">Energy (kWh)</button>
            <button type="button" class="seg-btn" data-metric="runs" onclick="setMetric('runs')">Runs</button>
          </div>
        </div>

        <div class="chart-wrap">
          <div id="chartSvgWrap"></div>
          <div id="chartTip" class="chart-tip num"></div>
        </div>

        <div class="chart-foot">
          <div class="cf-item">Period Energy<b id="cfEnergy" class="num">0.000 kWh</b></div>
          <div class="cf-item">Peak Draw<b id="cfPeak" class="num">0 W</b></div>
          <div class="cf-item">Today Estimated<b id="cfToday" class="num">$0.00</b></div>
          <div class="cf-item">Lifetime Metered<b id="cfLifetime" class="num">$0.00</b></div>
        </div>
      </div>

      <!-- Per-Plug Bill Breakdown -->
      <div class="card">
        <div class="between">
          <div>
            <h3>Energy &amp; Cost by Plug</h3>
            <div class="mut">Live daily consumption and lifetime cumulative bill across your plugs.</div>
          </div>
          <button type="button" class="btn sec sm" onclick="openRateModal()">Edit Rate</button>
        </div>
        <div id="plugBillList" class="cost-list"></div>
      </div>
    </div>

    <!-- TAB 2: RUN HISTORY LEDGER -->
    <div id="tab-history" style="display:none">
      <div class="card">
        <div class="between" style="margin-bottom:14px">
          <div class="row">
            <h3>Run History</h3>
            <span id="histCount" class="pill">0</span>
          </div>
          <button type="button" class="btn sec sm" title="Download CSV" onclick="exportSessionsCsv()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>CSV</button>
        </div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Plug</th>
                <th>Duration</th>
                <th>Energy</th>
                <th>Est. Cost</th>
                <th>Avg / Peak Power</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody id="histBody"></tbody>
          </table>
        </div>
        <div id="histCards" class="hist-cards"></div>
      </div>
    </div>

    <!-- TAB 3: ALERTS -->
    <div id="tab-alerts" style="display:none">
      <div class="card">
        <div class="between" style="margin-bottom:12px">
          <div class="row">
            <h3>Alerts</h3>
            <button type="button" class="hq" data-h="Safety &amp; Watchdog Alerts|Overcurrent, max-run auto shutoffs, safe-mode trips, and dead-plug notifications.">?</button>
          </div>
          <button type="button" class="btn sec sm" onclick="setTab('settings')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>Channels</button>
        </div>
        <div id="alertList"></div>
      </div>
    </div>

    <!-- TAB 4: SETTINGS -->
    <div id="tab-settings" style="display:none">
      <div class="card">
        <div class="between" style="margin-bottom:14px">
          <h3>Settings</h3>
          <button type="button" class="btn sec sm" onclick="sendTestAlert()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>Test Alert</button>
        </div>
        <form id="settingsForm" oninput="settingsDirty=true" onchange="settingsDirty=true" onsubmit="saveSettings(event)">
          <div class="settings-group-title">Utility Tariff &amp; Timezone</div>
          <div class="fgrid" style="margin-bottom:4px">
            <div><label class="fl">Rate ($/kWh)</label><input id="sRate" type="number" step="0.001" min="0" max="100"></div>
            <div><label class="fl">Currency</label><input id="sCurrency" maxlength="8" placeholder="CAD"></div>
            <div><label class="fl">Offline Timeout (sec)</label><input id="sTimeout" type="number" min="60" max="86400"></div>
            <div>
              <label class="fl">
                <span>Timezone <button type="button" class="hq" data-h="Auto-Sync to Plugs|Changing timezone automatically syncs the clock &amp; DST rule to all paired plugs on their next heartbeat.">?</button></span>
                <button type="button" class="btn sec xs" onclick="autoSyncTz()">Auto-Sync</button>
              </label>
              <input id="sTz" list="tzList" autocomplete="off" onfocus="ensureTzList()" placeholder="Search city or region">
              <div id="tzHint" class="mut" style="margin-top:4px;font-size:.7rem;display:none"></div>
            </div>
          </div>

          <div class="settings-group">
            <div class="settings-group-title">Phone Push Notifications (PWA)</div>
            <div class="subcard" style="margin-bottom:14px">
              <div class="between" style="gap:10px;margin-bottom:8px">
                <div class="row" style="gap:8px">
                  <span id="pushStatusPill" class="pill">Checking...</span>
                  <span id="pushSubCount" class="mut" style="font-size:.75rem"></span>
                </div>
                <button id="pushToggleBtn" type="button" class="btn ok sm" onclick="toggleWebPush()">Enable Phone Push</button>
              </div>
              <div id="pushIosHint" class="mut" style="display:none;font-size:.73rem;margin-top:4px">
                On iPhone/iPad: tap <b>Share → Add to Home Screen</b> first, then open the app from your Home Screen to enable push notifications.
              </div>
            </div>
            <div class="fgrid" style="margin-bottom:16px">
              <div><label class="fl">Push on Pump Start / Stop</label><select id="sPushStatus"><option value="true">On</option><option value="false">Off</option></select></div>
              <div><label class="fl">Push on Safety &amp; Watchdog Alerts</label><select id="sPushAlerts"><option value="true">On</option><option value="false">Off</option></select></div>
            </div>
          </div>

          <div class="settings-group">
            <div class="settings-group-title">Alert Delivery &amp; Emergency Contact</div>
            <div class="fgrid" style="margin-bottom:16px">
              <div><label class="fl">Email Alerts</label><select id="sEmailEn"><option value="false">Off</option><option value="true">On</option></select></div>
              <div><label class="fl">Primary Email</label><input id="sEmailTo" placeholder="you@example.com"></div>
              <div><label class="fl"><span>Backup / Plumber Email <button type="button" class="hq" data-h="Secondary Contact|Receives copies of emergency &amp; offline alerts (great for a spouse, tenant, or plumber).">?</button></span></label><input id="sBackupEmail" placeholder="spouse-or-plumber@example.com"></div>
              <div><label class="fl">SMS Alerts (Twilio)</label><select id="sSmsEn"><option value="false">Off</option><option value="true">On</option></select></div>
              <div><label class="fl">Mobile Phone (+1...)</label><input id="sSmsTo" placeholder="+15551234567"></div>
              <div><label class="fl">ntfy Push</label><select id="sNtfyEn"><option value="false">Off</option><option value="true">On</option></select></div>
              <div><label class="fl">ntfy Private Topic</label><input id="sNtfyTopic" placeholder="my-pump-alerts-918"></div>
              <div><label class="fl">Discord Webhook</label><input id="sDiscordUrl" placeholder="https://discord.com/api/webhooks/..."></div>
            </div>
          </div>
          <div class="row">
            <button class="btn ok" type="submit">Save Settings</button>
            <span id="setMsg" class="msg" style="margin-top:0"></span>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="between" style="margin-bottom:12px">
          <div>
            <h3>Account &amp; Password Security</h3>
            <div class="mut">Signed in as <b id="accEmail">--</b> · Session protected via HttpOnly cookie</div>
          </div>
        </div>
        <form id="passForm" onsubmit="savePassword(event)">
          <div class="fgrid" style="margin-bottom:14px">
            <div id="curPassWrap">
              <label class="fl">Current Password</label>
              <input id="curPass" type="password" autocomplete="current-password" placeholder="Current password">
            </div>
            <div>
              <label class="fl">New Password (min 8 characters)</label>
              <input id="newPass" type="password" required minlength="8" autocomplete="new-password" placeholder="Enter new password">
            </div>
          </div>
          <div class="row">
            <button class="btn sec" type="submit">Update Password</button>
            <span id="passMsg" class="msg" style="margin-top:0"></span>
          </div>
        </form>
      </div>
    </div>
  </section>
</main>

<!-- MODAL: PAIR NEW PLUG -->
<div id="pairModal" class="modal-bg" onclick="if(event.target===this)closePairModal()">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="pairModalTitle">
    <div class="between" style="margin-bottom:10px">
      <h3 id="pairModalTitle">Pair a Smart Pump Plug</h3>
      <button type="button" class="btn ghost sm" onclick="closePairModal()">Close</button>
    </div>
    <p class="mut" style="margin:0 0 12px">Generate a single-use 6-digit code, then enter it once inside your plug's local <b>Settings → Connect to Cloud</b> page.</p>
    <div class="fgrid" style="margin-bottom:10px">
      <div><label class="fl" for="pairNameIn">Plug Name</label><input id="pairNameIn" placeholder="e.g. Basement Sump Pump"></div>
      <div>
        <label class="fl" for="pairTypeIn">Appliance Preset</label>
        <select id="pairTypeIn">
          <option value="sump_pump">Sump / Sewage Pump</option>
          <option value="freezer">Freezer / Cold Storage</option>
          <option value="well_pump">Well / Booster Pump</option>
          <option value="heat_tape">Heat Tape / Dehumidifier</option>
          <option value="general">Critical Appliance</option>
        </select>
      </div>
      <div><label class="fl" for="pairLocIn">Location (optional)</label><input id="pairLocIn" maxlength="48" placeholder="Main Home, Cabin"></div>
    </div>
    <button type="button" class="btn ok" style="width:100%;margin-bottom:10px" onclick="genCode()">Generate 6-Digit Pairing Code</button>
    <div id="pairOut" class="subcard" style="display:none;text-align:center">
      <div class="mut">Pairing Code (valid 10 minutes)</div>
      <div id="pairCodeTxt" class="codebox num">------</div>
      <button type="button" class="btn sec xs" onclick="copyText('pairCodeTxt',this)">Copy Code</button>
      <div style="margin-top:12px">
        <div class="mut" style="margin-bottom:4px">Server URL</div>
        <div class="row" style="justify-content:center">
          <code id="pairSrvTxt" class="mono" style="font-size:.73rem"></code>
          <button type="button" class="btn sec xs" onclick="copyText('pairSrvTxt',this)">Copy URL</button>
        </div>
      </div>
      <div id="pairPollMsg" class="msg">Waiting for plug...</div>
      <div id="pairDoneBox" style="display:none;margin-top:10px">
        <div class="pill ok" style="margin-bottom:8px"><span class="dot"></span>Plug Paired &amp; Online</div>
        <div><button type="button" class="btn ok sm" onclick="closePairModal()">View Dashboard</button></div>
      </div>
    </div>
  </div>
</div>

<!-- MODAL: APPLIANCE PROFILE & SMART WATCHDOG -->
<div id="profileModal" class="modal-bg" onclick="if(event.target===this)closeProfileModal()">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="profileModalTitle">
    <div class="between" style="margin-bottom:10px">
      <h3 id="profileModalTitle">Appliance Profile &amp; Watchdogs</h3>
      <button type="button" class="btn ghost sm" onclick="closeProfileModal()">Close</button>
    </div>
    <p class="mut" style="margin:0 0 14px">Tailor smart warnings, property grouping, and accidental shutoff protection to what this plug guards.</p>
    <form onsubmit="saveProfile(event)">
      <div class="fgrid" style="margin-bottom:12px">
        <div><label class="fl">Plug Name</label><input id="pName" required maxlength="64" placeholder="Basement Sump Pump"></div>
        <div>
          <label class="fl">Appliance Preset</label>
          <select id="pType" onchange="onPresetChange()">
            <option value="sump_pump">Sump / Sewage Pump</option>
            <option value="freezer">Freezer / Cold Storage</option>
            <option value="well_pump">Well / Booster Pump</option>
            <option value="heat_tape">Heat Tape / Dehumidifier</option>
            <option value="general">Critical Appliance</option>
          </select>
        </div>
        <div><label class="fl">Property / Location</label><input id="pLoc" maxlength="48" placeholder="e.g. Main Home, Lake Cabin"></div>
        <div><label class="fl"><span>Short-Cycle Warn (/hr) <button type="button" class="hq" data-h="Short-Cycling|Warns if the motor starts too many times in 1 hour (0 = off).">?</button></span></label><input id="pShort" type="number" min="0" max="120"></div>
        <div><label class="fl"><span>Inactivity Alert (hrs) <button type="button" class="hq" data-h="Silent Compressor / Pump|Warns if no run occurs within X hours — essential for chest freezers (e.g. 6 hrs; 0 = off).">?</button></span></label><input id="pInact" type="number" min="0" max="720"></div>
      </div>
      <label class="subcard row" style="margin-bottom:14px;cursor:pointer;justify-content:space-between">
        <div>
          <b style="font-size:.81rem">Safe Power-Cut Lock</b>
          <div class="mut" style="font-size:.72rem">Requires 2-step confirmation before turning off critical equipment</div>
        </div>
        <input id="pLock" type="checkbox" style="width:20px;height:20px;flex-shrink:0">
      </label>
      <div class="between">
        <span id="profMsg" class="msg" style="margin-top:0"></span>
        <button type="submit" class="btn ok">Save Profile</button>
      </div>
    </form>
  </div>
</div>

<!-- MODAL: SAFE MAINTENANCE POWER-CUT -->
<div id="cutModal" class="modal-bg" onclick="if(event.target===this)closeCutModal()">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="cutModalTitle">
    <div class="between" style="margin-bottom:10px">
      <h3 id="cutModalTitle" style="color:var(--warn)">Confirm Power Cut</h3>
      <button type="button" class="btn ghost sm" onclick="closeCutModal()">Cancel</button>
    </div>
    <p id="cutMsg" style="margin:0 0 16px;font-size:.84rem"></p>
    <div class="row" style="justify-content:flex-end">
      <button type="button" class="btn sec" onclick="closeCutModal()">Keep Power ON</button>
      <button id="cutBtn" type="button" class="btn err" onclick="confirmCutPower()">Turn Power OFF</button>
    </div>
  </div>
</div>

<!-- MODAL: QUICK EDIT ELECTRICITY RATE -->
<div id="rateModal" class="modal-bg" onclick="if(event.target===this)closeRateModal()">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="rateModalTitle">
    <div class="between" style="margin-bottom:10px">
      <h3 id="rateModalTitle">Electricity Tariff</h3>
      <button type="button" class="btn ghost sm" onclick="closeRateModal()">Close</button>
    </div>
    <p class="mut" style="margin:0 0 14px">Set your utility electricity rate so charts, daily totals, and monthly forecasts reflect real energy cost.</p>
    <form onsubmit="saveQuickRate(event)">
      <div class="fgrid" style="margin-bottom:14px">
        <div><label class="fl">Rate per kWh</label><input id="mRate" type="number" step="0.001" min="0" max="100" required></div>
        <div><label class="fl">Currency</label><input id="mCurrency" maxlength="8" required placeholder="CAD"></div>
      </div>
      <div class="between">
        <span id="rateMsg" class="msg" style="margin-top:0"></span>
        <button type="submit" class="btn ok">Apply Rate</button>
      </div>
    </form>
  </div>
</div>

<nav id="bottomNav" class="bottom-nav" aria-label="Mobile navigation">
  <button id="mnav-overview" type="button" class="bnav-btn active" onclick="setTab('overview')">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
    <span>Overview</span>
  </button>
  <button id="mnav-energy" type="button" class="bnav-btn" onclick="setTab('energy')">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
    <span>Energy</span>
  </button>
  <button id="mnav-history" type="button" class="bnav-btn" onclick="setTab('history')">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>
    <span>History</span>
  </button>
  <button id="mnav-alerts" type="button" class="bnav-btn" onclick="setTab('alerts')">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
    <span>Alerts</span>
    <span id="unreadBadgeMob" class="bnav-badge" style="display:none">0</span>
  </button>
  <button id="mnav-settings" type="button" class="bnav-btn" onclick="setTab('settings')">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.44 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
    <span>Settings</span>
  </button>
</nav>

<script>${PORTAL_SCRIPT}</script>
</body>
</html>`;
}
