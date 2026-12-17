export const PORTAL_STYLES = `
:root{
  color-scheme:light;
  --bg:#f8fafc;
  --bg-glow:radial-gradient(ellipse 80% 45% at 50% -10%,rgba(16,185,129,.10),transparent 70%);
  --card:#ffffff;
  --card-2:#f1f5f9;
  --fg:#09090b;
  --mut:#64748b;
  --bd:#e2e8f0;
  --bd-strong:#cbd5e1;
  --acc:#0ea5e9;
  --acc-fg:#ffffff;
  --ok:#10b981;
  --ok-bg:rgba(16,185,129,.12);
  --warn:#f59e0b;
  --warn-bg:rgba(245,158,11,.13);
  --err:#ef4444;
  --err-bg:rgba(239,68,68,.12);
  --violet:#8b5cf6;
  --grid:rgba(15,23,42,.08);
  --glass:rgba(248,250,252,.82);
  --shadow:0 1px 2px rgba(15,23,42,.04),0 8px 24px rgba(15,23,42,.04);
}
html.dark{
  color-scheme:dark;
  --bg:#09090b;
  --bg-glow:radial-gradient(ellipse 80% 42% at 50% -10%,rgba(16,185,129,.14),transparent 72%);
  --card:#111114;
  --card-2:#18181d;
  --fg:#fafafa;
  --mut:#9ca3af;
  --bd:rgba(255,255,255,.08);
  --bd-strong:rgba(255,255,255,.15);
  --acc:#38bdf8;
  --acc-fg:#041e2e;
  --ok:#22c55e;
  --ok-bg:rgba(34,197,94,.14);
  --warn:#fbbf24;
  --warn-bg:rgba(251,191,36,.14);
  --err:#f87171;
  --err-bg:rgba(248,113,113,.14);
  --violet:#a78bfa;
  --grid:rgba(255,255,255,.07);
  --glass:rgba(9,9,11,.80);
  --shadow:0 1px 2px rgba(0,0,0,.35),0 14px 36px rgba(0,0,0,.28);
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%;overflow-x:clip;-webkit-text-size-adjust:100%}
body{
  background:var(--bg);
  background-image:var(--bg-glow);
  background-attachment:fixed;
  color:var(--fg);
  font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  line-height:1.45;
  min-height:100dvh;
  -webkit-font-smoothing:antialiased;
}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
input:focus-visible,select:focus-visible{outline:none}
.num{font-variant-numeric:tabular-nums}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}

/* Top Bar */
.topbar{
  position:sticky;top:0;z-index:40;
  background:var(--glass);
  backdrop-filter:blur(14px);
  -webkit-backdrop-filter:blur(14px);
  border-bottom:1px solid var(--bd);
}
.topbar-in{
  max-width:1160px;margin:0 auto;padding:11px 20px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:nowrap;
}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:inherit;min-width:0}
.brand-txt{min-width:0}
.logo{
  width:36px;height:36px;border-radius:11px;
  background:linear-gradient(135deg,#10b981 0%,#0ea5e9 100%);
  display:flex;align-items:center;justify-content:center;
  color:#fff;box-shadow:0 4px 14px rgba(16,185,129,.28);flex-shrink:0;
}
.brand-title{font-size:.95rem;font-weight:700;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.brand-sub{font-size:.72rem;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* Shell */
.shell{max-width:1160px;margin:0 auto;padding:22px 20px 64px}
.between{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}

/* Segmented Tabs */
.seg{
  display:inline-flex;align-items:center;gap:2px;
  background:var(--card-2);border:1px solid var(--bd);
  border-radius:11px;padding:3px;
}
.seg-btn{
  border:0;background:transparent;color:var(--mut);
  padding:6px 12px;border-radius:8px;font-size:.76rem;font-weight:600;
  cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:all .15s;
}
.seg-btn:hover{color:var(--fg)}
.seg-btn.active{
  background:var(--card);color:var(--fg);
  box-shadow:0 1px 3px rgba(0,0,0,.18),0 0 0 1px var(--bd);
}
.badge-ct{
  background:var(--err);color:#fff;font-size:.66rem;font-weight:700;
  padding:1px 6px;border-radius:999px;line-height:1.3;
}

/* Surfaces */
.card{
  background:var(--card);border:1px solid var(--bd);
  border-radius:16px;padding:20px;margin-bottom:16px;
  box-shadow:var(--shadow);
}
.subcard{
  background:var(--card-2);border:1px solid var(--bd);
  border-radius:12px;padding:13px;
}
.mut{color:var(--mut);font-size:.78rem}
h1,h2,h3,h4{margin:0;letter-spacing:-.015em}
h2{font-size:1.2rem;font-weight:700}
h3{font-size:.94rem;font-weight:650}

/* Inputs & Buttons */
input,select{
  background:var(--card-2);color:var(--fg);border:1px solid var(--bd);
  border-radius:10px;padding:9px 11px;width:100%;font-size:.82rem;
  transition:border-color .15s,box-shadow .15s;
}
input:focus,select:focus{
  outline:none;border-color:var(--acc);box-shadow:0 0 0 3px rgba(56,189,248,.16);
}
label.fl{
  display:flex;align-items:center;justify-content:space-between;gap:6px;
  font-size:.74rem;font-weight:600;color:var(--mut);margin-bottom:5px;
}
.btn{
  padding:8px 14px;border-radius:10px;border:1px solid transparent;
  font-weight:600;cursor:pointer;background:linear-gradient(135deg,#0ea5e9,#0284c7);
  color:#fff;font-size:.78rem;display:inline-flex;align-items:center;justify-content:center;gap:6px;
  transition:transform .08s,opacity .15s,border-color .15s,background .15s;
  white-space:nowrap;
}
.btn:hover{opacity:.94}
.btn:active{transform:scale(.98)}
.btn.ok{background:linear-gradient(135deg,#10b981,#059669);color:#fff}
.btn.err{background:var(--err-bg);color:var(--err);border-color:rgba(239,68,68,.28)}
.btn.err:hover{background:rgba(239,68,68,.22)}
.btn.warn{background:var(--warn-bg);color:var(--warn);border-color:rgba(245,158,11,.35)}
.btn.sec{background:var(--card-2);color:var(--fg);border-color:var(--bd)}
.btn.sec:hover{border-color:var(--bd-strong)}
.btn.ghost{background:transparent;color:var(--mut);border-color:transparent;padding:6px 9px}
.btn.ghost:hover{color:var(--fg);background:var(--card-2)}
.btn.sm{padding:6px 10px;font-size:.74rem;border-radius:8px}
.btn.xs{padding:3px 8px;font-size:.69rem;border-radius:7px}
.icon-btn{
  width:34px;height:34px;padding:0;border-radius:9px;border:1px solid var(--bd);
  background:var(--card-2);color:var(--mut);cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;
  transition:color .15s,border-color .15s,background .15s;
}
.icon-btn:hover{color:var(--fg);border-color:var(--bd-strong)}
.icon-btn.ok{background:var(--ok-bg);color:var(--ok);border-color:rgba(16,185,129,.28)}
.icon-btn.err{background:var(--err-bg);color:var(--err);border-color:rgba(239,68,68,.28)}
.icon-btn.err:hover{background:rgba(239,68,68,.22);color:var(--err)}
.icon-btn.ghost{background:transparent;border-color:transparent;width:28px;height:28px;border-radius:7px}
.icon-btn.ghost:hover{background:var(--card-2);color:var(--fg)}
.theme-pill{gap:5px;padding:0 10px;width:auto}

/* Pills & Status Dot */
.pill{
  display:inline-flex;align-items:center;gap:5px;
  padding:3px 9px;border-radius:999px;font-size:.71rem;font-weight:650;
  border:1px solid var(--bd);background:var(--card-2);color:var(--mut);
}
.pill.ok{background:var(--ok-bg);color:var(--ok);border-color:rgba(16,185,129,.28)}
.pill.warn{background:var(--warn-bg);color:var(--warn);border-color:rgba(245,158,11,.30)}
.pill.err{background:var(--err-bg);color:var(--err);border-color:rgba(239,68,68,.30)}
.dot{width:7px;height:7px;border-radius:999px;background:currentColor;display:inline-block}
.dot.pulse{box-shadow:0 0 0 0 rgba(34,197,94,.55);animation:pulse 2.2s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.55)}70%{box-shadow:0 0 0 7px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}

/* KPI Grid */
.kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:16px}
.kpi{
  background:var(--card);border:1px solid var(--bd);border-radius:15px;
  padding:16px 18px;box-shadow:var(--shadow);transition:border-color .15s;
}
.kpi:hover{border-color:var(--bd-strong)}
.kpi-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.kpi-lbl{font-size:.74rem;font-weight:600;color:var(--mut)}
.kpi-ico{
  width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;
  background:var(--card-2);color:var(--mut);border:1px solid var(--bd);
}
.kpi-val{font-size:1.58rem;font-weight:750;letter-spacing:-.025em;line-height:1.15}
.kpi-sub{margin-top:6px;font-size:.73rem;color:var(--mut);display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.rate-chip{
  display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:7px;
  background:var(--ok-bg);color:var(--ok);border:1px solid rgba(16,185,129,.25);
  font-size:.69rem;font-weight:650;cursor:pointer;
}
.rate-chip:hover{filter:brightness(1.08)}

/* Chart Card */
.chart-wrap{position:relative;margin-top:12px;user-select:none}
.chart-svg{width:100%;height:auto;display:block;overflow:visible}
.chart-tip{
  position:absolute;z-index:20;pointer-events:none;
  min-width:180px;max-width:calc(100% - 16px);padding:10px 12px;border-radius:12px;
  background:var(--card);border:1px solid var(--bd-strong);
  box-shadow:0 16px 38px rgba(0,0,0,.38);font-size:.74rem;display:none;
}
.chart-tip-title{font-weight:700;margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid var(--bd)}
.chart-tip-row{display:flex;justify-content:space-between;gap:14px;margin:2px 0;color:var(--mut)}
.chart-tip-row b{color:var(--fg)}
.chart-foot{
  margin-top:12px;padding-top:12px;border-top:1px solid var(--bd);
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;
}
.cf-item{font-size:.72rem;color:var(--mut)}
.cf-item b{display:block;font-size:.88rem;color:var(--fg);margin-top:2px}
.empty-chart{
  height:240px;border:1px dashed var(--bd-strong);border-radius:13px;
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  text-align:center;padding:20px;color:var(--mut);gap:6px;margin-top:12px;
}

/* Plug Cards & Peace-of-Mind Shield Hero */
.shield-hero{
  display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;
  background:var(--card);border:1px solid var(--bd);border-radius:16px;
  padding:16px 18px;margin-bottom:14px;box-shadow:var(--shadow);
}
.shield-hero.ok{border-color:rgba(16,185,129,.35);background:linear-gradient(135deg,var(--card),rgba(16,185,129,.05))}
.shield-hero.warn{border-color:rgba(245,158,11,.40);background:linear-gradient(135deg,var(--card),rgba(245,158,11,.06))}
.shield-hero.err{border-color:rgba(239,68,68,.45);background:linear-gradient(135deg,var(--card),rgba(239,68,68,.07))}
.shield-badge{
  width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;flex-shrink:0;
  background:var(--ok-bg);color:var(--ok);
}
.shield-hero.warn .shield-badge{background:var(--warn-bg);color:var(--warn)}
.shield-hero.err .shield-badge{background:var(--err-bg);color:var(--err)}
.loc-pills{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px;margin-bottom:14px}
.loc-pill{
  border:1px solid var(--bd);background:var(--card);color:var(--mut);
  padding:5px 12px;border-radius:999px;font-size:.74rem;font-weight:600;cursor:pointer;white-space:nowrap;
}
.loc-pill.active{background:var(--fg);color:var(--bg);border-color:transparent}
.app-ico{
  width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;
  background:var(--card-2);border:1px solid var(--bd);color:var(--acc);flex-shrink:0;
}
.insight-alert{
  display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:11px;font-size:.75rem;
  background:var(--warn-bg);border:1px solid rgba(245,158,11,.32);color:var(--fg);
}
.insight-alert.err{background:var(--err-bg);border-color:rgba(239,68,68,.35)}
.tech-drawer{
  border-top:1px solid var(--bd);padding-top:8px;font-size:.73rem;
}
.tech-drawer summary{
  cursor:pointer;color:var(--mut);font-weight:600;list-style:none;
  display:flex;align-items:center;justify-content:space-between;
}
.tech-grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:8px;
  color:var(--mut);font-size:.72rem;
}
.niche-tags{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 16px}
.niche-tag{
  font-size:.7rem;font-weight:600;padding:3px 9px;border-radius:999px;
  background:var(--card-2);border:1px solid var(--bd);color:var(--mut);
}
.overview-bar{
  display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;
  background:var(--card);border:1px solid var(--bd);border-radius:15px;
  padding:14px 18px;margin-bottom:16px;box-shadow:var(--shadow);
}
.plug-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:14px}
.plug-card{
  background:var(--card);border:1px solid var(--bd);border-radius:16px;
  padding:18px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:14px;
  min-width:0;transition:border-color .15s;
}
.plug-card:hover{border-color:var(--bd-strong)}
.plug-metrics{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;
}
.pm{background:var(--card-2);border:1px solid var(--bd);border-radius:10px;padding:9px 11px;min-width:0}
.pm-l{font-size:.69rem;color:var(--mut);font-weight:500;display:flex;align-items:center;gap:4px}
.pm-v{font-size:.94rem;font-weight:700;margin-top:2px}
.plug-foot{
  display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;
  padding-top:10px;border-top:1px solid var(--bd);
}
.plug-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:flex-end;width:100%}

/* Prominent Color-Coded Power Icon Bar */
.relay-bar{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:11px 13px;border-radius:14px;
  background:var(--card-2);border:1px solid var(--bd);
  transition:border-color .2s,background .2s;
}
.relay-bar.is-on{
  border-color:rgba(16,185,129,.38);
  background:linear-gradient(135deg,rgba(16,185,129,.09),var(--card-2) 70%);
}
.relay-bar.is-off{
  border-color:rgba(239,68,68,.38);
  background:linear-gradient(135deg,rgba(239,68,68,.08),var(--card-2) 70%);
}
.relay-bar.is-pending{
  border-color:rgba(245,158,11,.48);
  background:linear-gradient(135deg,rgba(245,158,11,.10),var(--card-2) 70%);
}
.relay-bar.is-lock{
  border-color:rgba(239,68,68,.50);
  background:linear-gradient(135deg,rgba(239,68,68,.12),var(--card-2) 70%);
}
.relay-left{display:flex;align-items:center;gap:12px;min-width:0;flex:1}
.pwr-orb{
  width:54px;height:54px;border-radius:999px;padding:0;border:2px solid transparent;
  display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;
  cursor:pointer;position:relative;
  transition:transform .12s,box-shadow .2s,background .2s,border-color .2s,color .2s,opacity .15s;
}
.pwr-orb:active:not(:disabled){transform:scale(.94)}
.pwr-orb:disabled{cursor:not-allowed}
.pwr-orb.on{
  background:linear-gradient(135deg,#10b981,#059669);color:#ffffff;border-color:rgba(16,185,129,.85);
  box-shadow:0 0 0 4px rgba(16,185,129,.20),0 8px 18px -4px rgba(16,185,129,.55);
}
.pwr-orb.on:hover{filter:brightness(1.06)}
.pwr-orb.off{
  background:rgba(239,68,68,.12);color:var(--err);border-color:var(--err);
  box-shadow:0 0 0 3px rgba(239,68,68,.12);
}
.pwr-orb.off:hover{background:rgba(239,68,68,.20)}
.pwr-orb.pending{
  background:var(--warn-bg);color:var(--warn);border-color:rgba(245,158,11,.45);
  cursor:wait;
}
.pwr-orb.pending::after{
  content:'';position:absolute;inset:-4px;border-radius:999px;
  border:2.5px solid transparent;border-top-color:var(--warn);border-right-color:var(--warn);
  animation:pwrSpin .9s linear infinite;pointer-events:none;
}
.pwr-orb.locked{
  background:var(--err-bg);color:var(--err);border-color:var(--err);opacity:.85;
}
@keyframes pwrSpin{to{transform:rotate(360deg)}}
.relay-meta{min-width:0}
.relay-state-lbl{
  font-size:.92rem;font-weight:800;letter-spacing:-.01em;
  display:flex;align-items:center;gap:6px;line-height:1.25;
}
.relay-state-lbl.on{color:var(--ok)}
.relay-state-lbl.off{color:var(--err)}
.relay-state-lbl.pending{color:var(--warn)}
.relay-state-lbl.locked{color:var(--err)}
.relay-sub{font-size:.73rem;color:var(--mut);margin-top:2px;line-height:1.35}

/* Per-Plug Cost Breakdown */
.cost-list{display:grid;gap:9px;margin-top:12px}
.cost-row{
  display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;
  background:var(--card-2);border:1px solid var(--bd);border-radius:12px;padding:12px 14px;
}

/* Mobile Bottom Nav */
.bottom-nav{
  display:none;position:fixed;bottom:0;left:0;right:0;z-index:60;
  background:var(--glass);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
  border-top:1px solid var(--bd);
  padding:6px 6px calc(6px + env(safe-area-inset-bottom,0px));
  grid-template-columns:repeat(5,minmax(0,1fr));gap:2px;
}
.bnav-btn{
  position:relative;border:0;background:transparent;color:var(--mut);
  padding:5px 2px;border-radius:10px;font-size:.66rem;font-weight:600;
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
  cursor:pointer;
}
.bnav-btn.active{color:var(--acc);background:rgba(56,189,248,.10)}
.bnav-badge{
  position:absolute;top:2px;right:calc(50% - 17px);
  background:var(--err);color:#fff;font-size:.58rem;font-weight:700;
  padding:0 5px;border-radius:999px;line-height:1.4;
}

/* Wifi Bars */
.wifi{display:inline-flex;align-items:flex-end;gap:2px;height:12px}
.wifi i{display:block;width:3px;border-radius:1.5px;background:var(--bd-strong)}
.wifi i.on{background:var(--ok)}

/* Table & Mobile History Cards */
.tbl-wrap{overflow-x:auto;border:1px solid var(--bd);border-radius:12px}
table{width:100%;border-collapse:collapse;font-size:.78rem;text-align:left}
th{
  background:var(--card-2);color:var(--mut);font-weight:600;font-size:.71rem;
  text-transform:uppercase;letter-spacing:.04em;padding:10px 12px;border-bottom:1px solid var(--bd);
  white-space:nowrap;
}
td{padding:10px 12px;border-bottom:1px solid var(--bd);white-space:nowrap}
tr:last-child td{border-bottom:0}
tbody tr:hover{background:rgba(128,128,128,.05)}
.hist-cards{display:none;flex-direction:column;gap:10px}
.hist-card{
  background:var(--card-2);border:1px solid var(--bd);border-radius:12px;
  padding:12px 14px;display:flex;flex-direction:column;gap:8px;
}
.hist-card-meta{
  display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;
  padding-top:8px;border-top:1px solid var(--bd);font-size:.74rem;
}

/* Forms & Grids */
.fgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:13px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
.settings-group{padding-top:16px;margin-top:16px;border-top:1px solid var(--bd)}
.settings-group-title{font-size:.73rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--mut);margin-bottom:12px}

/* Tooltip */
.hq{
  display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;
  border-radius:999px;border:1px solid var(--bd);background:var(--card-2);
  color:var(--mut);font-size:10px;font-weight:800;cursor:pointer;padding:0;flex-shrink:0;
}
#htip{
  position:fixed;z-index:9999;max-width:270px;background:var(--card);color:var(--fg);
  border:1px solid var(--bd-strong);border-radius:12px;padding:10px 12px;font-size:.75rem;
  box-shadow:0 16px 36px rgba(0,0,0,.42);display:none;pointer-events:none;
}
#htip b{display:block;margin-bottom:3px}

/* Modals */
.modal-bg{
  position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.62);
  backdrop-filter:blur(6px);display:none;align-items:center;justify-content:center;padding:16px;
}
.modal-bg.open{display:flex}
.modal{
  width:100%;max-width:460px;max-height:calc(100dvh - 28px);overflow-y:auto;overscroll-behavior:contain;
  background:var(--card);border:1px solid var(--bd-strong);
  border-radius:20px;padding:22px;box-shadow:0 24px 64px rgba(0,0,0,.55);
}
.codebox{
  font-size:2.1rem;font-weight:800;letter-spacing:.22em;color:var(--acc);
  padding:14px 10px;background:var(--card-2);border:1px solid var(--bd);
  border-radius:12px;text-align:center;margin:10px 0;
}
.msg{font-size:.79rem;color:var(--acc);font-weight:600;margin-top:8px}
.toast{
  position:fixed;bottom:76px;right:18px;z-index:90;max-width:340px;
  padding:10px 14px;border-radius:12px;font-size:.78rem;font-weight:600;
  background:var(--card);color:var(--fg);border:1px solid var(--bd-strong);
  box-shadow:0 12px 30px rgba(0,0,0,.38);display:none;
}
.toast.show{display:block}
.toast.ok{border-color:rgba(16,185,129,.45);color:var(--ok)}
.toast.err{border-color:rgba(239,68,68,.45);color:var(--err)}
.warn-more{margin-top:5px;font-size:.71rem;color:var(--mut)}

/* Onboarding Hero */
.auth-shell{max-width:480px;margin:34px auto}
.feat-row{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:18px}
.feat-box{background:var(--card-2);border:1px solid var(--bd);border-radius:11px;padding:10px;font-size:.72rem}
.feat-box b{display:block;color:var(--fg);margin-bottom:2px}

@media(max-width:960px){
  .kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .chart-foot{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:760px){
  .shell{padding:14px 12px calc(92px + env(safe-area-inset-bottom,0px))}
  .topbar-in{padding:10px 12px}
  #topNav,#syncPill,.brand-sub,.hide-xs{display:none!important}
  .bottom-nav.authed{display:grid}
  input,select{font-size:16px;min-height:42px}
  .btn{min-height:40px}
  .btn.xs{min-height:30px}
  .icon-btn{width:40px;height:40px}
  .icon-btn.theme-pill{width:auto;padding:0 10px}
  .icon-btn.ghost{width:34px;height:34px}
  .seg-btn{min-height:36px}
  .bnav-btn{min-height:46px}
  .plug-foot{flex-direction:column;align-items:stretch}
  .plug-actions{width:100%}
  .plug-actions .btn{flex:1}
}
@media(max-width:680px){
  .tbl-wrap{display:none}
  .hist-cards{display:flex}
}
@media(max-width:600px){
  .modal-bg{align-items:flex-end;padding:0}
  .modal{
    max-width:100%;border-radius:20px 20px 0 0;border-bottom:0;
    padding:20px 16px calc(22px + env(safe-area-inset-bottom,0px));
    max-height:90dvh;
  }
  #analyticsBar{flex-direction:column;align-items:stretch}
  #analyticsBar .row,#analyticsBar select{width:100%!important}
  #analyticsBar .seg{width:100%}
  #analyticsBar .seg-btn{flex:1;justify-content:center}
}
@media(max-width:520px){
  .kpi-grid{grid-template-columns:1fr}
  .feat-row{grid-template-columns:1fr}
  .overview-bar{padding:12px 14px}
  .card{padding:16px}
  .auth-shell{margin:12px auto}
}
@media(prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}
}
`;
