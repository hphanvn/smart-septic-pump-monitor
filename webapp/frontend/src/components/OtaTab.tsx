import React, { useEffect, useState } from 'react';
import { Cpu, Rocket, ShieldCheck, Trash2, Upload } from 'lucide-react';
import {
  api,
  formatLocalTime,
  type DeviceInfo,
  type GlobalSettings,
  type OtaRelease,
} from '../api';
import { FieldLabel, InfoTooltip } from './InfoTooltip';

interface Props {
  devices: DeviceInfo[];
  settings: GlobalSettings;
}

export function OtaTab({ devices, settings }: Props) {
  const [releases, setReleases] = useState<OtaRelease[]>([]);
  const [board, setBoard] = useState('sonoff_s31');
  const [version, setVersion] = useState('1.0.7');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState('');
  const [deployRelease, setDeployRelease] = useState<OtaRelease | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const load = async () => {
    try {
      const res = await api.listOtaReleases();
      setReleases(res.releases);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to load OTA releases');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setMsg('Choose a compiled .bin firmware file first.');
      return;
    }
    setMsg('Uploading and verifying checksums...');
    try {
      const fd = new FormData();
      fd.append('board', board);
      fd.append('version', version);
      fd.append('notes', notes);
      fd.append('file', file);
      const res = await api.uploadOtaRelease(fd);
      setMsg(
        `Uploaded ${res.release.board} v${res.release.version} (${(res.release.sizeBytes / 1024).toFixed(1)} KB) — ready to deploy.`
      );
      setFile(null);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const remove = async (id: number) => {
    if (!confirm('Delete this firmware release from the server?')) return;
    try {
      await api.deleteOtaRelease(id);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const openDeploy = (rel: OtaRelease) => {
    setDeployRelease(rel);
    setSelectedIds(devices.filter((d) => d.board === rel.board).map((d) => d.id));
  };

  const runDeploy = async () => {
    if (!deployRelease || selectedIds.length === 0) return;
    try {
      const res = await api.deployOtaRelease(deployRelease.id, selectedIds);
      setMsg(
        `Wireless update sent to ${res.dispatched.length} plug(s)` +
          (res.skipped.length ? ` (${res.skipped.length} skipped).` : '.')
      );
      setDeployRelease(null);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Deploy failed');
    }
  };

  return (
    <div className="space-y-5">
      <form onSubmit={upload} className="ui-card p-6 space-y-5 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold">
              <Upload className="w-4 h-4 text-sky-500" />
              Upload Plug Firmware (.bin)
              <InfoTooltip
                align="left"
                title="Checksum-Protected Wireless Updates"
                text="Update your plugs remotely over Wi-Fi. Every binary is verified with MD5 & SHA-256 before flashing."
              />
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Upload a compiled binary, then deploy it wirelessly to matching plugs.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" /> MD5 + SHA-256 Verified
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <FieldLabel label="Hardware Model" tip="Prevents flashing an incompatible plug." />
            <select value={board} onChange={(e) => setBoard(e.target.value)} className="ui-input">
              <option value="sonoff_s31">SONOFF S31 (ESP8266)</option>
              <option value="esp32_template">ESP32 Board</option>
            </select>
          </div>
          <div>
            <FieldLabel label="Version" tip="e.g., 1.0.7" />
            <input value={version} onChange={(e) => setVersion(e.target.value)} className="ui-input font-mono" required />
          </div>
          <div>
            <FieldLabel label="Release Notes" tip="Optional summary of changes." />
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g., Pairing & Wi-Fi updates" className="ui-input" />
          </div>
          <div>
            <FieldLabel label="Firmware File (.bin)" tip="Must stay under 750 KB for SONOFF S31 OTA." />
            <input
              type="file"
              accept=".bin"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="ui-input file:mr-2 file:rounded-md file:border-0 file:bg-sky-500/15 file:px-2 file:py-1 file:text-xs file:font-semibold file:text-sky-600 dark:file:text-sky-300"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold"
          >
            <Upload className="w-4 h-4" /> Upload Firmware
          </button>
          {msg && <span className="text-sky-600 dark:text-sky-400 font-medium">{msg}</span>}
        </div>
      </form>

      <div className="ui-card p-6">
        <div className="flex items-center gap-2 text-sm font-bold mb-4">
          <Cpu className="w-4 h-4 text-sky-500" />
          Available Versions ({releases.length})
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-zinc-500 dark:text-zinc-400 border-b border-zinc-200 dark:border-white/[0.07]">
              <tr>
                <th className="py-2.5 pr-3">Hardware</th>
                <th className="py-2.5 pr-3">Version</th>
                <th className="py-2.5 pr-3">Size</th>
                <th className="py-2.5 pr-3">Verification Hash</th>
                <th className="py-2.5 pr-3">Uploaded</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/[0.05]">
              {releases.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-zinc-500">
                    No firmware files uploaded yet.
                  </td>
                </tr>
              ) : (
                releases.map((r) => {
                  const kb = r.sizeBytes / 1024;
                  const oversizeS31 = r.board === 'sonoff_s31' && kb > 750;
                  return (
                    <tr key={r.id}>
                      <td className="py-3 pr-3 font-semibold">{r.board}</td>
                      <td className="py-3 pr-3 font-mono font-semibold text-sky-600 dark:text-sky-400">v{r.version}</td>
                      <td className="py-3 pr-3 font-mono tabular-nums">
                        <span className={oversizeS31 ? 'text-red-500 font-bold' : 'text-emerald-600 dark:text-emerald-400'}>
                          {kb.toFixed(1)} KB
                        </span>
                      </td>
                      <td className="py-3 pr-3 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        <div>MD5: {r.md5}</div>
                        <div>SHA: {r.sha256.slice(0, 20)}…</div>
                      </td>
                      <td className="py-3 pr-3 text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {formatLocalTime(r.uploadedAt, settings.timezone)}
                      </td>
                      <td className="py-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          onClick={() => openDeploy(r)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold"
                        >
                          <Rocket className="w-3.5 h-3.5" /> Install on Plugs
                        </button>
                        <button
                          onClick={() => remove(r.id)}
                          title="Delete firmware file"
                          className="ui-btn-secondary inline-flex items-center p-1.5 text-zinc-500 hover:text-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {deployRelease && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="ui-card w-full max-w-md p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold">Update Plugs to v{deployRelease.version}</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              Select matching <strong>{deployRelease.board}</strong> plugs to update wirelessly:
            </p>
            <div className="space-y-2 max-h-52 overflow-y-auto">
              {devices
                .filter((d) => d.board === deployRelease.board)
                .map((d) => (
                  <label key={d.id} className="ui-subcard flex items-center gap-2.5 p-3 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(d.id)}
                      onChange={(e) =>
                        setSelectedIds(
                          e.target.checked
                            ? [...selectedIds, d.id]
                            : selectedIds.filter((x) => x !== d.id)
                        )
                      }
                    />
                    <div>
                      <div className="font-semibold">{d.name}</div>
                      <div className="text-[11px] text-zinc-500 font-mono">
                        {d.id} · currently v{d.firmwareVersion}
                      </div>
                    </div>
                  </label>
                ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setDeployRelease(null)} className="ui-btn-secondary px-4 py-2 text-xs">
                Cancel
              </button>
              <button
                disabled={selectedIds.length === 0}
                onClick={runDeploy}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-zinc-950 font-semibold text-xs"
              >
                Start Wireless Update ({selectedIds.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
