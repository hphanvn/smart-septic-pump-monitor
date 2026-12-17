import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  BarChart3,
  Bell,
  Clock,
  Cpu,
  HeartPulse,
  History,
  Home,
  LogOut,
  Moon,
  Plus,
  Sliders,
  Sun,
  Trash2,
  Zap,
} from 'lucide-react';
import { api, ApiError, type DeviceInfo, type GlobalSettings } from './api';
import { InfoTooltip } from './components/InfoTooltip';

const AddDeviceModal = lazy(() =>
  import('./components/AddDeviceModal').then((m) => ({ default: m.AddDeviceModal }))
);
const AlertsTab = lazy(() =>
  import('./components/AlertsTab').then((m) => ({ default: m.AlertsTab }))
);
const AnalyticsTab = lazy(() =>
  import('./components/AnalyticsTab').then((m) => ({ default: m.AnalyticsTab }))
);
const ConfigTab = lazy(() =>
  import('./components/ConfigTab').then((m) => ({ default: m.ConfigTab }))
);
const HealthTab = lazy(() =>
  import('./components/HealthTab').then((m) => ({ default: m.HealthTab }))
);
const LoginPage = lazy(() =>
  import('./components/LoginPage').then((m) => ({ default: m.LoginPage }))
);
const OtaTab = lazy(() =>
  import('./components/OtaTab').then((m) => ({ default: m.OtaTab }))
);
const OverviewTab = lazy(() =>
  import('./components/OverviewTab').then((m) => ({ default: m.OverviewTab }))
);
const SessionsTab = lazy(() =>
  import('./components/SessionsTab').then((m) => ({ default: m.SessionsTab }))
);

type ThemeMode = 'auto' | 'light' | 'dark';

function resolveThemeDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  const h = new Date().getHours();
  return h < 6 || h >= 19;
}

function nextThemeMode(mode: ThemeMode): ThemeMode {
  return mode === 'auto' ? 'light' : mode === 'light' ? 'dark' : 'auto';
}

type TabKey = 'overview' | 'analytics' | 'sessions' | 'health' | 'alerts' | 'config' | 'ota';

const DEFAULT_SETTINGS: GlobalSettings = {
  electricity_rate_per_kwh: 0.14,
  currency: 'CAD',
  timezone: 'America/Edmonton',
  offline_timeout_sec: 300,
  webhooks: {
    ntfy: { enabled: false, url: 'https://ntfy.sh', topic: '', token: '' },
    pushover: { enabled: false, appToken: '', userKey: '' },
    discord: { enabled: false, webhookUrl: '' },
    telegram: { enabled: false, botToken: '', chatId: '' },
    smtp: {
      enabled: false,
      host: '',
      port: 587,
      secure: false,
      user: '',
      pass: '',
      from: '',
      to: '',
    },
  },
  tou_rates: {
    enabled: false,
    off_peak_rate: 0.09,
    mid_peak_rate: 0.14,
    on_peak_rate: 0.22,
    mid_peak_start_hour: 7,
    mid_peak_end_hour: 16,
    on_peak_start_hour: 16,
    on_peak_end_hour: 21,
    weekends_off_peak: true,
  },
  thresholds: {
    daily_kwh_budget: 0,
    voltage_min_v: 105,
    voltage_max_v: 130,
    max_cycles_per_hour: 12,
    inactivity_alert_hours: 0,
    motor_drift_warn_pct: 20,
    default_service_interval_hours: 500,
    default_service_interval_cycles: 5000,
  },
  alert_subscriptions: {
    min_severity: 'INFO',
    enabled_types: {
      AUTO_SHUTOFF_MAX_TIME: true,
      OVERCURRENT: true,
      DRY_RUN: true,
      SAFE_MODE: true,
      BOOT_RECOVERY: true,
      DEVICE_OFFLINE: true,
      DEVICE_ONLINE: true,
      VOLTAGE_OUT_OF_RANGE: true,
      DAILY_BUDGET_EXCEEDED: true,
      CYCLE_ANOMALY: true,
      PUMP_INACTIVITY: true,
      MOTOR_WEAR_DRIFT: true,
      MAINTENANCE_DUE: true,
    },
  },
  reports: {
    daily: { enabled: false, hour_local: 8, last_sent_key: '' },
    weekly: { enabled: false, day_of_week: 1, hour_local: 8, last_sent_key: '' },
    monthly: { enabled: false, day_of_month: 1, hour_local: 8, last_sent_key: '' },
    channels: {
      ntfy: true,
      pushover: true,
      discord: true,
      telegram: true,
      smtp: true,
    },
  },
};

export default function App() {
  const [user, setUser] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [settings, setSettings] = useState<GlobalSettings>(DEFAULT_SETTINGS);
  const [unackedAlerts, setUnackedAlerts] = useState(0);
  const [tab, setTab] = useState<TabKey>('overview');
  const [showAdd, setShowAdd] = useState(false);
  const [removingDevice, setRemovingDevice] = useState<DeviceInfo | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [connIssue, setConnIssue] = useState(false);
  const [bannerErr, setBannerErr] = useState('');
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('spm_theme_mode');
    return saved === 'light' || saved === 'dark' || saved === 'auto' ? saved : 'auto';
  });
  const [isDark, setIsDark] = useState<boolean>(() => resolveThemeDark(themeMode));

  useEffect(() => {
    const apply = () => {
      const darkNow = resolveThemeDark(themeMode);
      setIsDark(darkNow);
      document.documentElement.classList.toggle('dark', darkNow);
      const tc = document.querySelector('meta[name="theme-color"]');
      if (tc) tc.setAttribute('content', darkNow ? '#09090b' : '#f6f7f9');
    };
    localStorage.setItem('spm_theme_mode', themeMode);
    apply();
    if (themeMode !== 'auto') return;
    const id = setInterval(apply, 60_000);
    return () => clearInterval(id);
  }, [themeMode]);

  const loadAll = async () => {
    try {
      const [devRes, setRes, alertRes] = await Promise.all([
        api.listDevices(),
        api.getSettings(),
        api.listAlerts(),
      ]);
      setDevices(devRes.devices);
      setSettings(setRes.settings);
      setUnackedAlerts(alertRes.alerts.filter((a) => !a.acknowledged).length);
      setSelectedId((prev) => {
        if (prev && devRes.devices.some((d) => d.id === prev)) return prev;
        return devRes.devices[0]?.id || '';
      });
      setConnIssue(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
      } else {
        setConnIssue(true);
      }
    }
  };

  useEffect(() => {
    api
      .me()
      .then((res) => setUser(res.user.username))
      .catch(() => setUser(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    loadAll();
    const id = setInterval(loadAll, 5000);
    return () => clearInterval(id);
  }, [user]);

  const logout = async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session regardless of network state
    } finally {
      setUser(null);
    }
  };

  const confirmRemoveDevice = async () => {
    if (!removingDevice) return;
    setRemoveBusy(true);
    setBannerErr('');
    try {
      await api.deleteDevice(removingDevice.id);
      const remaining = devices.filter((d) => d.id !== removingDevice.id);
      setDevices(remaining);
      setSelectedId(remaining[0]?.id || '');
      setRemovingDevice(null);
      await loadAll();
    } catch (err) {
      setBannerErr(err instanceof Error ? err.message : 'Failed to remove device');
      setRemovingDevice(null);
    } finally {
      setRemoveBusy(false);
    }
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center text-zinc-500 dark:text-zinc-400 text-sm">
        Connecting to Smart Pump Monitor...
      </div>
    );
  }

  if (!user) {
    return (
      <Suspense fallback={<div className="min-h-[100dvh] flex items-center justify-center text-xs text-zinc-500">Loading...</div>}>
        <LoginPage onSuccess={(u) => setUser(u)} />
      </Suspense>
    );
  }

  const activeDevice = devices.find((d) => d.id === selectedId) || devices[0] || null;

  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    desc: string;
    icon: React.ReactNode;
    badge?: number;
    section: 'main' | 'system';
  }> = [
    {
      key: 'overview',
      label: 'Overview',
      shortLabel: 'Home',
      desc: 'Live power draw, outlet switch, and quick countdown timer',
      icon: <Home className="w-4 h-4" />,
      section: 'main',
    },
    {
      key: 'analytics',
      label: 'Energy & Bills',
      shortLabel: 'Energy',
      desc: 'Electricity usage and estimated cost by day, week, month, or custom date',
      icon: <BarChart3 className="w-4 h-4" />,
      section: 'main',
    },
    {
      key: 'sessions',
      label: 'Run Log',
      shortLabel: 'Runs',
      desc: 'Every pump cycle with duration, energy used, and why it stopped',
      icon: <History className="w-4 h-4" />,
      section: 'main',
    },
    {
      key: 'health',
      label: 'Pump Health',
      shortLabel: 'Health',
      desc: 'Motor wear drift, service reminders, and inactivity monitoring',
      icon: <HeartPulse className="w-4 h-4" />,
      section: 'main',
    },
    {
      key: 'alerts',
      label: 'Alerts & Reports',
      shortLabel: 'Alerts',
      desc: 'Phone/email notifications, watchdogs, electricity rates, and scheduled reports',
      icon: <Bell className="w-4 h-4" />,
      badge: unackedAlerts,
      section: 'main',
    },
    {
      key: 'config',
      label: 'Device Settings',
      shortLabel: 'Settings',
      desc: 'Auto-shutoff safety limits, offline schedules, push alerts, and server management',
      icon: <Sliders className="w-4 h-4" />,
      section: 'system',
    },
    {
      key: 'ota',
      label: 'Firmware Updates',
      shortLabel: 'Updates',
      desc: 'Wireless software updates for your connected smart plugs',
      icon: <Cpu className="w-4 h-4" />,
      section: 'system',
    },
  ];

  const activeNav = navItems.find((n) => n.key === tab) || navItems[0];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* Desktop Sidebar — Sleek Neutral Obsidian in Dark Mode */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0d0d10]">
        <div className="px-5 py-4 flex items-center gap-3 border-b border-zinc-200 dark:border-white/[0.08]">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-sky-500 to-emerald-500 flex items-center justify-center text-white shadow-md shadow-sky-500/20">
            <Zap className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight">Smart Pump</div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Home Energy &amp; Safety
            </div>
          </div>
        </div>

        {/* Active Plug Selector */}
        <div className="p-4 border-b border-zinc-200 dark:border-white/[0.08] space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1">
              Active Plug
              <InfoTooltip
                align="left"
                title="Switch Smart Plug"
                text="Choose which monitored pump or appliance you want to view and control."
              />
            </span>
            {activeDevice && (
              <button
                type="button"
                onClick={() => setRemovingDevice(activeDevice)}
                title={`Remove ${activeDevice.name}`}
                className="text-zinc-400 hover:text-red-500 transition p-0.5 rounded"
                aria-label={`Remove ${activeDevice.name}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {devices.length > 0 ? (
            <select
              value={activeDevice?.id || ''}
              onChange={(e) => setSelectedId(e.target.value)}
              className="ui-input font-medium"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.onlineStatus === 'ONLINE' ? '●' : d.onlineStatus === 'SAFE_MODE' ? '▲' : '○'}{' '}
                  {d.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="text-xs text-zinc-500 dark:text-zinc-400 py-1">No plugs added yet</div>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-5 overflow-y-auto">
          <div className="space-y-0.5">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Monitor
            </div>
            {navItems
              .filter((i) => i.section === 'main')
              .map((item) => (
                <button
                  key={item.key}
                  onClick={() => setTab(item.key)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition ${
                    tab === item.key
                      ? 'bg-sky-500/12 dark:bg-white/[0.08] text-sky-600 dark:text-white font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className={tab === item.key ? 'text-sky-500 dark:text-sky-400' : ''}>
                      {item.icon}
                    </span>
                    {item.label}
                  </span>
                  {item.badge ? (
                    <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-bold">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              ))}
          </div>

          <div className="space-y-0.5">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Setup &amp; System
            </div>
            {navItems
              .filter((i) => i.section === 'system')
              .map((item) => (
                <button
                  key={item.key}
                  onClick={() => setTab(item.key)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition ${
                    tab === item.key
                      ? 'bg-sky-500/12 dark:bg-white/[0.08] text-sky-600 dark:text-white font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className={tab === item.key ? 'text-sky-500 dark:text-sky-400' : ''}>
                      {item.icon}
                    </span>
                    {item.label}
                  </span>
                </button>
              ))}
          </div>
        </nav>

        {/* Bottom Theme & Account */}
        <div className="p-3 border-t border-zinc-200 dark:border-white/[0.08] flex items-center justify-between gap-2">
          <button
            onClick={() => setThemeMode((m) => nextThemeMode(m))}
            title={
              themeMode === 'auto'
                ? `Theme: Auto (${isDark ? 'Night' : 'Day'} 6AM–7PM) — click for Light`
                : `Theme: ${themeMode === 'light' ? 'Light' : 'Dark'} — click to cycle`
            }
            aria-label={`Theme mode: ${themeMode}`}
            className="ui-btn-secondary flex items-center gap-1.5 px-2.5 py-1.5 text-xs"
          >
            {themeMode === 'auto' ? (
              <Clock className="w-3.5 h-3.5 text-emerald-500" />
            ) : themeMode === 'light' ? (
              <Sun className="w-3.5 h-3.5 text-amber-500" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-sky-400" />
            )}
            <span className="capitalize">{themeMode}</span>
          </button>
          <button
            onClick={logout}
            title={`Sign out (${user})`}
            aria-label="Sign out"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs text-zinc-500 dark:text-zinc-400 hover:text-red-500 dark:hover:text-red-400 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-[100dvh] pb-[calc(5.2rem+env(safe-area-inset-bottom,0px))] lg:pb-10">
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 border-b border-zinc-200 dark:border-white/[0.08] bg-white/85 dark:bg-[#09090b]/85 backdrop-blur-md">
          <div className="max-w-6xl mx-auto px-3 sm:px-6 py-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold tracking-tight truncate">{activeNav.label}</h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 hidden sm:block truncate">
                {activeNav.desc}
              </p>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {devices.length > 0 && (
                <select
                  value={activeDevice?.id || ''}
                  onChange={(e) => setSelectedId(e.target.value)}
                  className="lg:hidden ui-input !w-auto max-w-[130px] sm:max-w-[200px] !py-1.5 text-xs font-medium truncate"
                >
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                onClick={() => setThemeMode((m) => nextThemeMode(m))}
                className="lg:hidden ui-btn-secondary p-2 flex items-center gap-1 text-[11px]"
                title={`Theme: ${themeMode}`}
                aria-label={`Toggle theme (${themeMode})`}
              >
                {themeMode === 'auto' ? (
                  <Clock className="w-4 h-4 text-emerald-500" />
                ) : themeMode === 'light' ? (
                  <Sun className="w-4 h-4 text-amber-500" />
                ) : (
                  <Moon className="w-4 h-4 text-sky-400" />
                )}
              </button>

              <button
                onClick={() => setShowAdd(true)}
                title="Pair New Plug"
                aria-label="Pair New Plug"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white text-xs font-semibold shadow-sm shadow-sky-500/20 transition"
              >
                <Plus className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Add Plug</span>
              </button>

              <button
                onClick={logout}
                title="Sign out"
                aria-label="Sign out"
                className="lg:hidden ui-btn-secondary p-2 text-zinc-500 dark:text-zinc-400 hover:text-red-500"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Page Content */}
        <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 flex-1">
          {connIssue && (
            <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2">
              <span>Reconnecting to server… live polling will resume automatically.</span>
            </div>
          )}
          {bannerErr && (
            <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
              <span>{bannerErr}</span>
              <button type="button" onClick={() => setBannerErr('')} className="underline">
                Dismiss
              </button>
            </div>
          )}
          <Suspense fallback={<div className="py-12 text-center text-xs text-zinc-500">Loading view...</div>}>
          {tab === 'alerts' ? (
            <AlertsTab
              settings={settings}
              onSettingsChanged={setSettings}
              onAlertsUpdated={loadAll}
            />
          ) : tab === 'ota' ? (
            <OtaTab devices={devices} settings={settings} />
          ) : !activeDevice ? (
            <div className="ui-card p-12 text-center space-y-4 max-w-lg mx-auto mt-8">
              <div className="h-14 w-14 rounded-2xl bg-sky-500/15 text-sky-500 flex items-center justify-center mx-auto">
                <Zap className="w-7 h-7" />
              </div>
              <h2 className="text-lg font-bold">Connect Your First Smart Plug</h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                Pair your SONOFF S31 pump monitor over Wi-Fi in one click for live wattage, automatic burnout protection, energy bills, and instant phone alerts.
              </p>
              <button
                onClick={() => setShowAdd(true)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs shadow-md shadow-sky-500/20"
              >
                <Plus className="w-4 h-4" /> Pair My First Plug
              </button>
            </div>
          ) : tab === 'overview' ? (
            <OverviewTab device={activeDevice} settings={settings} onRefresh={loadAll} />
          ) : tab === 'sessions' ? (
            <SessionsTab device={activeDevice} settings={settings} />
          ) : tab === 'analytics' ? (
            <AnalyticsTab device={activeDevice} />
          ) : tab === 'health' ? (
            <HealthTab device={activeDevice} settings={settings} />
          ) : (
            <ConfigTab
              device={activeDevice}
              onRefresh={loadAll}
              onRequestRemove={() => setRemovingDevice(activeDevice)}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Mobile Bottom Navigation — Safe-Area Padded */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-zinc-200 dark:border-white/[0.08] bg-white/95 dark:bg-[#0d0d10]/95 backdrop-blur-md px-1 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom,0px))] flex justify-between overflow-x-auto">
        {navItems.map((item) => (
          <button
            key={item.key}
            onClick={() => setTab(item.key)}
            className={`relative flex-1 min-w-[48px] flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10px] font-medium ${
              tab === item.key
                ? 'text-sky-600 dark:text-sky-400 font-semibold'
                : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            {item.icon}
            <span className="truncate max-w-[52px]">{item.shortLabel}</span>
            {item.badge ? (
              <span className="absolute -top-0.5 right-1 h-4 min-w-[16px] px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                {item.badge}
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      {/* Add / Pair Plug Modal */}
      {showAdd && (
        <Suspense fallback={null}>
          <AddDeviceModal
            onClose={() => setShowAdd(false)}
            onCreated={(newId) => {
              setSelectedId(newId);
              loadAll();
            }}
          />
        </Suspense>
      )}

      {/* Remove Plug Confirmation Modal */}
      {removingDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="ui-card w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-red-500/15 text-red-500 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold">Remove &ldquo;{removingDevice.name}&rdquo;?</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  This deletes <strong>{removingDevice.name}</strong> (<span className="font-mono">{removingDevice.id}</span>) and its stored server history from this Web App. Your physical plug will continue protecting your pump normally in standalone mode and can be re-paired anytime in 1 click.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={removeBusy}
                onClick={() => setRemovingDevice(null)}
                className="ui-btn-secondary px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={removeBusy}
                onClick={confirmRemoveDevice}
                className="px-4 py-2 rounded-xl bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white font-semibold text-xs"
              >
                {removeBusy ? 'Removing...' : 'Remove Plug'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
