import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Radar,
  RefreshCw,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  api,
  copyToClipboard,
  type DiscoveredPlug,
  type PairingCodeResponse,
  type ServerNetworkInfo,
} from '../api';
import { friendlyWifiQuality } from '../uiHelpers';
import { FieldLabel, InfoTooltip } from './InfoTooltip';

interface Props {
  onClose: () => void;
  onCreated: (deviceId: string) => void;
}

type PairMode = 'discover' | 'code' | 'manual';

export function AddDeviceModal({ onClose, onCreated }: Props) {
  const [mode, setMode] = useState<PairMode>('discover');

  // --- Mode 1: 1-Click Local Wi-Fi Discovery ---
  const [scanning, setScanning] = useState(false);
  const [plugs, setPlugs] = useState<DiscoveredPlug[]>([]);
  const [serverInfo, setServerInfo] = useState<ServerNetworkInfo | null>(null);
  const [nameOverrides, setNameOverrides] = useState<Record<string, string>>({});
  const [pwOverrides, setPwOverrides] = useState<Record<string, string>>({});
  const [needsPwIp, setNeedsPwIp] = useState<string | null>(null);
  const [pairingIp, setPairingIp] = useState<string | null>(null);
  const [directIp, setDirectIp] = useState('');
  const [directName, setDirectName] = useState('');
  const [showDirectIp, setShowDirectIp] = useState(false);

  // --- Mode 2: 6-Digit Pairing Code (Cloud / Cross-Network) ---
  const [codeName, setCodeName] = useState('Basement Sump Pump');
  const [pairCode, setPairCode] = useState<PairingCodeResponse | null>(null);
  const [codeLoading, setCodeLoading] = useState(false);
  const [codeCountdown, setCodeCountdown] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // --- Mode 3: Manual Advanced ---
  const [id, setId] = useState('s31-pump-01');
  const [name, setName] = useState('Basement Sump Pump');
  const [board, setBoard] = useState('sonoff_s31');
  const [apiKey, setApiKey] = useState('');
  const [copiedKey, setCopiedKey] = useState(false);

  // --- Shared feedback ---
  const [error, setError] = useState('');
  const [pairedSuccess, setPairedSuccess] = useState<{
    id: string;
    name: string;
    detail: string;
  } | null>(null);

  const runScan = async (deep = false) => {
    setScanning(true);
    setError('');
    try {
      const res = await api.discoverLanPlugs(deep);
      setPlugs(res.plugs);
      setServerInfo(res.server_info);
      // If running in Cloud mode with no LAN plugs, hint the 6-digit code tab
      if (res.server_info.mode === 'cloud' && res.plugs.length === 0) {
        setMode('code');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    runScan(false);
  }, []);

  // Live poll 6-digit pairing code status until claimed or expired
  useEffect(() => {
    if (!pairCode || pairedSuccess) return;
    const tickCountdown = setInterval(() => {
      const rem = Math.max(0, pairCode.expires_at - Math.floor(Date.now() / 1000));
      setCodeCountdown(rem);
    }, 1000);

    const pollClaim = setInterval(async () => {
      try {
        const st = await api.checkPairingCode(pairCode.code);
        if (st.status === 'claimed' && st.claimed_device_id) {
          setPairedSuccess({
            id: st.claimed_device_id,
            name: codeName.trim() || st.claimed_device_id,
            detail: 'Your plug claimed the 6-digit code and is now syncing live!',
          });
          onCreated(st.claimed_device_id);
        } else if (st.status === 'expired') {
          setError('Pairing code expired. Generate a fresh code below.');
          setPairCode(null);
        }
      } catch {
        // Retry next tick
      }
    }, 2000);

    return () => {
      clearInterval(tickCountdown);
      clearInterval(pollClaim);
    };
  }, [pairCode, pairedSuccess]);

  const handleLanPair = async (ip: string, defaultName: string) => {
    setError('');
    setPairingIp(ip);
    try {
      const chosenName = (nameOverrides[ip] ?? defaultName).trim();
      const pw = pwOverrides[ip] || '';
      const res = await api.pairLanPlug({
        ip: ip.trim(),
        name: chosenName || undefined,
        local_password: pw || undefined,
      });
      setPairedSuccess({
        id: res.device.id,
        name: res.device.name,
        detail: `Paired remotely over Wi-Fi (${res.device.ip} → ${res.backend_url}). No API keys or cables needed!`,
      });
      onCreated(res.device.id);
    } catch (err) {
      const m = err instanceof Error ? err.message : 'Pairing failed';
      if (m.toLowerCase().includes('password')) {
        setNeedsPwIp(ip);
      }
      setError(m);
    } finally {
      setPairingIp(null);
    }
  };

  const handleGenerateCode = async () => {
    setError('');
    setCodeLoading(true);
    try {
      const res = await api.createPairingCode(codeName.trim());
      setPairCode(res);
      setCodeCountdown(res.expires_in_sec);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate pairing code');
    } finally {
      setCodeLoading(false);
    }
  };

  const handleManualCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await api.createDevice(id.trim(), name.trim(), board.trim());
      setApiKey(res.api_key);
      onCreated(res.device.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create plug');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="ui-card w-full max-w-xl p-6 shadow-2xl space-y-5 max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold">Add a Smart Plug</h2>
              <InfoTooltip
                align="left"
                title="Zero-Touch Remote Pairing"
                text="You never need to unplug or walk over to your smart plug. Use 1-Click Wi-Fi Discovery on your home network, or a 6-Digit Code when connecting remotely or via a Cloud server."
              />
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Connect your plug remotely in seconds — no manual API keys required.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-white"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Success Celebration Screen */}
        {pairedSuccess ? (
          <div className="py-6 text-center space-y-4">
            <div className="h-14 w-14 rounded-2xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-bold">{pairedSuccess.name} Connected!</h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
                {pairedSuccess.detail}
              </p>
            </div>
            <button
              onClick={onClose}
              className="px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs"
            >
              Open Live Dashboard
            </button>
          </div>
        ) : (
          <>
            {/* Pairing Method Selector */}
            <div className="grid grid-cols-3 gap-1.5 bg-zinc-100 dark:bg-white/[0.05] p-1 rounded-xl border border-zinc-200 dark:border-white/[0.07] text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode('discover');
                  setError('');
                }}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg font-semibold transition ${
                  mode === 'discover'
                    ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-white shadow-sm'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <Radar className="w-3.5 h-3.5" /> Nearby Wi-Fi
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('code');
                  setError('');
                }}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg font-semibold transition ${
                  mode === 'code'
                    ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-white shadow-sm'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <Cloud className="w-3.5 h-3.5" /> 6-Digit Code
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('manual');
                  setError('');
                }}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg font-semibold transition ${
                  mode === 'manual'
                    ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-white shadow-sm'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" /> Manual
              </button>
            </div>

            {error && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-600 dark:text-red-300">
                {error}
              </div>
            )}

            {/* ================================================================
                MODE 1: 1-CLICK LOCAL WI-FI DISCOVERY
               ================================================================ */}
            {mode === 'discover' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
                    {scanning ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                        Scanning your Wi-Fi for smart plugs...
                      </>
                    ) : (
                      <>
                        Found <strong>{plugs.length}</strong> smart plug{plugs.length === 1 ? '' : 's'} on your network
                      </>
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => runScan(false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} /> Rescan
                    </button>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => runScan(true)}
                      title="Scan every address on your local subnet if a brand-new plug didn't show up yet"
                      className="text-sky-600 dark:text-sky-400 hover:underline font-semibold disabled:opacity-50"
                    >
                      Deep Scan
                    </button>
                  </div>
                </div>

                {/* Discovered Plug Cards */}
                <div className="space-y-2.5">
                  {plugs.map((p) => {
                    const wf = friendlyWifiQuality(p.rssi_dbm);
                    const isBusy = pairingIp === p.ip;
                    const showPw = p.local_auth_required || needsPwIp === p.ip;
                    return (
                      <div
                        key={p.device_id}
                        className="ui-subcard p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold">{p.device_name}</span>
                              <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-300 text-[10px] font-mono font-semibold">
                                {p.ip}
                              </span>
                              {p.already_in_app ? (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                  Already Added
                                </span>
                              ) : p.paired ? (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                                  Paired Elsewhere
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                  Ready to Pair
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-2.5">
                              <span className="font-mono">{p.device_id}</span>
                              <span>· v{p.firmware_version}</span>
                              <span className={`inline-flex items-center gap-1 font-medium ${wf.tone}`}>
                                <Wifi className="w-3 h-3" /> {wf.label}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleLanPair(p.ip, p.device_name)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white font-semibold text-xs shadow-sm shadow-sky-500/20"
                          >
                            {isBusy ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Pairing...
                              </>
                            ) : p.already_in_app ? (
                              'Re-Pair Plug'
                            ) : (
                              'Pair in 1 Click'
                            )}
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                          <div>
                            <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                              Friendly Name
                            </label>
                            <input
                              value={nameOverrides[p.ip] ?? p.device_name}
                              onChange={(e) =>
                                setNameOverrides({ ...nameOverrides, [p.ip]: e.target.value })
                              }
                              placeholder="e.g., Basement Sump Pump"
                              className="ui-input !py-1.5 text-xs"
                            />
                          </div>
                          {showPw && (
                            <div>
                              <label className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 mb-1">
                                <Lock className="w-3 h-3" /> Plug Local Password
                              </label>
                              <input
                                type="password"
                                value={pwOverrides[p.ip] || ''}
                                onChange={(e) =>
                                  setPwOverrides({ ...pwOverrides, [p.ip]: e.target.value })
                                }
                                placeholder="Required for this plug"
                                className="ui-input !py-1.5 text-xs"
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {!scanning && plugs.length === 0 && (
                    <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-2 text-xs">
                      <p className="font-semibold">No smart plugs detected automatically yet.</p>
                      <p className="text-slate-500 dark:text-slate-400">
                        Try <strong>Deep Scan</strong>, enter your plug&apos;s IP address below, or use the{' '}
                        <button
                          type="button"
                          onClick={() => setMode('code')}
                          className="text-sky-600 dark:text-sky-400 font-semibold hover:underline"
                        >
                          6-Digit Pairing Code
                        </button>{' '}
                        tab.
                      </p>
                    </div>
                  )}
                </div>

                {/* Direct IP Fallback */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setShowDirectIp((v) => !v)}
                    className="text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-sky-500"
                  >
                    {showDirectIp ? '▾ Hide direct IP entry' : '▸ Know your plug’s IP address? Enter it directly'}
                  </button>
                  {showDirectIp && (
                    <div className="mt-3 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          value={directIp}
                          onChange={(e) => setDirectIp(e.target.value)}
                          placeholder="e.g., 192.168.1.78"
                          className="ui-input font-mono text-xs"
                        />
                        <input
                          value={directName}
                          onChange={(e) => setDirectName(e.target.value)}
                          placeholder="Name (optional)"
                          className="ui-input text-xs"
                        />
                        <button
                          type="button"
                          disabled={!directIp.trim() || pairingIp === directIp.trim()}
                          onClick={() => handleLanPair(directIp.trim(), directName.trim() || 'Smart Pump')}
                          className="px-3 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white font-semibold text-xs"
                        >
                          {pairingIp === directIp.trim() ? 'Pairing...' : 'Pair by IP'}
                        </button>
                      </div>
                      {needsPwIp === directIp.trim() && directIp.trim() !== '' && (
                        <input
                          type="password"
                          value={pwOverrides[directIp.trim()] || ''}
                          onChange={(e) =>
                            setPwOverrides({ ...pwOverrides, [directIp.trim()]: e.target.value })
                          }
                          placeholder="Plug Local Admin Password (required for this plug)"
                          className="ui-input text-xs"
                        />
                      )}
                    </div>
                  )}
                </div>

                {serverInfo && (
                  <div className="text-[11px] text-slate-400 flex items-center justify-between">
                    <span>
                      Server mode: <strong className="uppercase">{serverInfo.mode}</strong>
                    </span>
                    <span className="font-mono">{serverInfo.server_url}</span>
                  </div>
                )}
              </div>
            )}

            {/* ================================================================
                MODE 2: 6-DIGIT PAIRING CODE (CLOUD / COMMERCIAL / CROSS-NETWORK)
               ================================================================ */}
            {mode === 'code' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  <strong>Cloud &amp; Remote Ready:</strong> Works across routers, VPNs, and hosted Cloud servers. Generate a temporary 6-digit code, type it once into your plug&apos;s{' '}
                  <strong>Settings → Connect to Web App</strong> card, and the plug automatically downloads its own secure credentials.
                </div>

                {!pairCode ? (
                  <div className="space-y-3">
                    <div>
                      <FieldLabel
                        label="Friendly Name for This Plug"
                        tip="You can rename it anytime later. The plug will automatically receive this name when it claims the code."
                      />
                      <input
                        value={codeName}
                        onChange={(e) => setCodeName(e.target.value)}
                        placeholder="e.g., Basement Sump Pump"
                        className="ui-input"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={codeLoading}
                      onClick={handleGenerateCode}
                      className="w-full py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white font-semibold text-xs shadow-sm shadow-sky-500/20"
                    >
                      {codeLoading ? 'Generating...' : 'Generate 6-Digit Pairing Code'}
                    </button>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-sky-500/40 bg-sky-500/5 p-5 text-center space-y-4">
                    <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Enter this code on your Smart Plug&apos;s Settings page:
                    </div>
                    <div className="text-4xl font-extrabold tracking-[0.2em] font-mono text-sky-600 dark:text-sky-400 tabular-nums">
                      {pairCode.formatted_code}
                    </div>
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-white/[0.08] text-[11px] font-mono">
                      <span className="text-slate-500">Server:</span>
                      <span>{pairCode.server_url}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          if (await copyToClipboard(pairCode.server_url)) {
                            setCopiedUrl(true);
                            setTimeout(() => setCopiedUrl(false), 1500);
                          } else {
                            setError('Clipboard unavailable — please select and copy manually.');
                          }
                        }}
                        className="text-sky-500 hover:text-sky-400"
                        title="Copy Server URL"
                      >
                        {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    <div className="flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                      Waiting for plug to connect… expires in{' '}
                      <strong className="tabular-nums">
                        {Math.floor(codeCountdown / 60)}:
                        {String(codeCountdown % 60).padStart(2, '0')}
                      </strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPairCode(null)}
                      className="text-[11px] text-slate-500 hover:underline"
                    >
                      Generate a different code
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ================================================================
                MODE 3: ADVANCED MANUAL API KEY
               ================================================================ */}
            {mode === 'manual' &&
              (!apiKey ? (
                <form onSubmit={handleManualCreate} className="space-y-4">
                  <div>
                    <FieldLabel
                      label="Friendly Name"
                      tip="Everyday name shown throughout the dashboard."
                    />
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="ui-input"
                      required
                    />
                  </div>
                  <div>
                    <FieldLabel
                      label="Unique Plug ID"
                      tip="Must match the plug's Device ID (e.g., s31-e2ae15)."
                    />
                    <input
                      value={id}
                      onChange={(e) => setId(e.target.value)}
                      className="ui-input font-mono"
                      required
                    />
                  </div>
                  <div>
                    <FieldLabel label="Hardware Model" tip="Matches wireless firmware updates." />
                    <select
                      value={board}
                      onChange={(e) => setBoard(e.target.value)}
                      className="ui-input"
                    >
                      <option value="sonoff_s31">SONOFF S31 Smart Plug (ESP8266)</option>
                      <option value="esp32_template">ESP32 Power Monitor Board</option>
                    </select>
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs"
                    >
                      <Plus className="w-4 h-4" /> Create Manually
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                    <span>Copy this API Key now — it is hashed on the server and shown only once.</span>
                  </div>
                  <div className="ui-subcard p-3.5 font-mono text-xs space-y-1.5">
                    <div>Device ID: <strong className="text-sky-600 dark:text-sky-400">{id}</strong></div>
                    <div>Server URL: <strong className="text-sky-600 dark:text-sky-400">{serverInfo?.server_url || window.location.origin}</strong></div>
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-800">
                      <span className="truncate">API Key: <strong className="text-emerald-600 dark:text-emerald-400">{apiKey}</strong></span>
                      <button
                        type="button"
                        onClick={async () => {
                          if (await copyToClipboard(apiKey)) {
                            setCopiedKey(true);
                            setTimeout(() => setCopiedKey(false), 1800);
                          } else {
                            setError('Clipboard unavailable — please select and copy manually.');
                          }
                        }}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 text-white font-sans font-semibold text-[11px]"
                      >
                        {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button onClick={onClose} className="px-5 py-2 rounded-xl bg-sky-500 text-white font-semibold text-xs">
                      Done
                    </button>
                  </div>
                </div>
              ))}
          </>
        )}
      </div>
    </div>
  );
}
