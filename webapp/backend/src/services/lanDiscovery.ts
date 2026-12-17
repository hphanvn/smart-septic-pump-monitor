import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import type { AppEnv } from '../config.js';

const execFileAsync = promisify(execFile);

export interface DiscoveredPlug {
  ip: string;
  device_id: string;
  device_name: string;
  board: string;
  firmware_version: string;
  rssi_dbm: number | null;
  relay_on: boolean;
  pump_state: string;
  paired: boolean;
  backend_url: string;
  local_auth_required: boolean;
  already_in_app: boolean;
}

export interface ServerNetworkInfo {
  mode: 'cloud' | 'local';
  server_url: string;
  lan_urls: string[];
  lan_ips: string[];
}

const IANA_TO_POSIX_MAP: Record<string, string> = {
  // North America
  'Pacific/Honolulu': 'HST10',
  'America/Anchorage': 'AKST9AKDT,M3.2.0,M11.1.0',
  'America/Juneau': 'AKST9AKDT,M3.2.0,M11.1.0',
  'America/Vancouver': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Tijuana': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Edmonton': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Denver': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Boise': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Yellowknife': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Phoenix': 'MST7',
  'America/Dawson_Creek': 'MST7',
  'America/Whitehorse': 'MST7',
  'America/Hermosillo': 'MST7',
  'America/Regina': 'CST6',
  'America/Mexico_City': 'CST6',
  'America/Winnipeg': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Toronto': 'EST5EDT,M3.2.0,M11.1.0',
  'America/New_York': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Detroit': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Montreal': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Halifax': 'AST4ADT,M3.2.0,M11.1.0',
  'America/Moncton': 'AST4ADT,M3.2.0,M11.1.0',
  'America/St_Johns': 'NST3:30NDT,M3.2.0,M11.1.0',
  // South America
  'America/Sao_Paulo': 'BRT3',
  'America/Argentina/Buenos_Aires': 'ART3',
  // Europe & UK
  'Europe/London': 'GMT0BST,M3.5.0/1,M10.5.0',
  'Europe/Lisbon': 'WET0WEST,M3.5.0/1,M10.5.0',
  'Europe/Berlin': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Paris': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Rome': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Madrid': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Amsterdam': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Zurich': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Vienna': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Stockholm': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Warsaw': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Athens': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Helsinki': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Bucharest': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Kyiv': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Istanbul': 'TRT-3',
  'Europe/Moscow': 'MSK-3',
  // Middle East & Africa
  'Asia/Riyadh': 'AST-3',
  'Asia/Dubai': 'GST-4',
  'Africa/Lagos': 'WAT-1',
  'Africa/Johannesburg': 'SAST-2',
  'Africa/Nairobi': 'EAT-3',
  // Asia
  'Asia/Kolkata': 'IST-5:30',
  'Asia/Calcutta': 'IST-5:30',
  'Asia/Dhaka': 'BDT-6',
  'Asia/Bangkok': 'ICT-7',
  'Asia/Ho_Chi_Minh': 'ICT-7',
  'Asia/Saigon': 'ICT-7',
  'Asia/Jakarta': 'WIB-7',
  'Asia/Singapore': 'SGT-8',
  'Asia/Kuala_Lumpur': 'MYT-8',
  'Asia/Shanghai': 'CST-8',
  'Asia/Hong_Kong': 'HKT-8',
  'Asia/Taipei': 'CST-8',
  'Asia/Manila': 'PHT-8',
  'Asia/Tokyo': 'JST-9',
  'Asia/Seoul': 'KST-9',
  // Oceania
  'Australia/Perth': 'AWST-8',
  'Australia/Adelaide': 'ACST-9:30ACDT,M10.1.0,M4.1.0/3',
  'Australia/Brisbane': 'AEST-10',
  'Australia/Sydney': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Australia/Melbourne': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Pacific/Auckland': 'NZST-12NZDT,M9.5.0,M4.1.0/3',
  // UTC
  UTC: 'UTC0',
  'Etc/UTC': 'UTC0',
  'Etc/GMT': 'UTC0',
};

export function isValidIanaTimezone(iana: string): boolean {
  const tz = (iana || '').trim();
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function ianaToPosixTz(iana: string): string {
  const tz = (iana || '').trim();
  if (IANA_TO_POSIX_MAP[tz]) return IANA_TO_POSIX_MAP[tz];

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(new Date());
    const offsetStr = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    if (offsetStr === 'GMT' || offsetStr === 'UTC') return 'UTC0';
    const match = offsetStr.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/);
    if (match) {
      const sign = match[1];
      const hours = Number(match[2]);
      const mins = Number(match[3] || '0');
      if (hours === 0 && mins === 0) return 'UTC0';
      const posixSign = sign === '+' ? '-' : '';
      const minPart = mins > 0 ? `:${String(mins).padStart(2, '0')}` : '';
      return `UTC${posixSign}${hours}${minPart}`;
    }
  } catch {
    // Fall through to UTC0
  }
  return 'UTC0';
}

function isPrivateLanIp(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n < 0 || n > 255)) return false;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 10) return true;
  return parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function isVirtualInterfaceName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('vethernet') ||
    n.includes('wsl') ||
    n.includes('docker') ||
    n.includes('vbox') ||
    n.includes('vmware') ||
    n.includes('virtual') ||
    n.includes('tailscale') ||
    n.includes('zerotier')
  );
}

export function detectServerNetworkInfo(env: AppEnv): ServerNetworkInfo {
  const ifaces = os.networkInterfaces();
  const ranked: Array<{ ip: string; score: number }> = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      let score = 0;
      if (addr.address.startsWith('192.168.')) score += 30;
      else if (addr.address.startsWith('10.')) score += 20;
      else if (isPrivateLanIp(addr.address)) score += 10;
      if (!isVirtualInterfaceName(name)) score += 50;
      if (name.toLowerCase().includes('wi-fi') || name.toLowerCase().includes('ethernet') || name.startsWith('en') || name.startsWith('eth') || name.startsWith('wl')) {
        score += 20;
      }
      ranked.push({ ip: addr.address, score });
    }
  }

  ranked.sort((a, b) => b.score - a.score);
  const lanIps = Array.from(new Set(ranked.map((r) => r.ip)));
  const lanUrls = lanIps.map((ip) => `http://${ip}:${env.port}`);

  const configured = (env.publicBaseUrl || '').trim().replace(/\/+$/, '');
  const isDefaultLocalhost =
    !configured ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured);

  let mode: 'cloud' | 'local' = 'local';
  if (!isDefaultLocalhost) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || (!isPrivateLanIp(u.hostname) && u.hostname !== 'localhost')) {
        mode = 'cloud';
      }
    } catch {
      mode = 'local';
    }
  }

  const serverUrl = !isDefaultLocalhost
    ? configured
    : lanUrls[0] || `http://localhost:${env.port}`;

  return {
    mode,
    server_url: serverUrl,
    lan_urls: lanUrls,
    lan_ips: lanIps,
  };
}

/**
 * Picks the exact server URL reachable from a target plug IP:
 * - In commercial Cloud mode (PUBLIC_BASE_URL is a public/HTTPS domain), returns PUBLIC_BASE_URL.
 * - In local LAN mode, matches the host NIC sharing the plug's /24 subnet (avoiding WSL/Docker NICs).
 */
export function pickBestServerUrlForTargetIp(targetIp: string, env: AppEnv): string {
  const info = detectServerNetworkInfo(env);
  if (info.mode === 'cloud') {
    return info.server_url;
  }
  const targetPrefix = targetIp.split('.').slice(0, 3).join('.');
  const sameSubnet = info.lan_ips.find((ip) => ip.split('.').slice(0, 3).join('.') === targetPrefix);
  if (sameSubnet) {
    return `http://${sameSubnet}:${env.port}`;
  }
  return info.server_url;
}

export async function probePlugAtIp(
  ip: string,
  timeoutMs = 750,
  existingIds?: Set<string>
): Promise<DiscoveredPlug | null> {
  if (!isPrivateLanIp(ip)) return null;
  try {
    const res = await fetch(`http://${ip}/api/status`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      !data ||
      typeof data.device_id !== 'string' ||
      typeof data.board !== 'string' ||
      typeof data.pump_state !== 'string'
    ) {
      return null;
    }
    return {
      ip,
      device_id: data.device_id,
      device_name: typeof data.device_name === 'string' && data.device_name ? data.device_name : data.device_id,
      board: data.board,
      firmware_version: typeof data.firmware_version === 'string' ? data.firmware_version : 'unknown',
      rssi_dbm: typeof data.rssi_dbm === 'number' ? data.rssi_dbm : null,
      relay_on: Boolean(data.relay_on),
      pump_state: data.pump_state,
      paired: Boolean(data.paired),
      backend_url: typeof data.backend_url === 'string' ? data.backend_url : '',
      local_auth_required: Boolean(data.local_auth_required),
      already_in_app: existingIds ? existingIds.has(data.device_id) : false,
    };
  } catch {
    return null;
  }
}

async function readArpCandidates(lanIps: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('arp', ['-a'], { timeout: 2500 });
    const matches = stdout.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
    const selfSet = new Set(lanIps);
    const subnets = new Set(lanIps.map((ip) => ip.split('.').slice(0, 3).join('.')));
    const out: string[] = [];
    const seen = new Set<string>();

    for (const ip of matches) {
      if (seen.has(ip) || selfSet.has(ip)) continue;
      if (!isPrivateLanIp(ip)) continue;
      if (ip.endsWith('.0') || ip.endsWith('.255')) continue;
      const prefix = ip.split('.').slice(0, 3).join('.');
      if (subnets.size > 0 && !subnets.has(prefix)) continue;
      seen.add(ip);
      out.push(ip);
    }
    return out;
  } catch {
    return [];
  }
}

async function probeBatch(
  ips: string[],
  timeoutMs: number,
  concurrency: number,
  existingIds?: Set<string>
): Promise<DiscoveredPlug[]> {
  const found: DiscoveredPlug[] = [];
  for (let i = 0; i < ips.length; i += concurrency) {
    const slice = ips.slice(i, i + concurrency);
    const results = await Promise.all(
      slice.map((ip) => probePlugAtIp(ip, timeoutMs, existingIds))
    );
    for (const r of results) {
      if (r) found.push(r);
    }
  }
  return found;
}

export async function discoverLanPlugs(
  env: AppEnv,
  options: { deep?: boolean; existingIds?: Set<string> } = {}
): Promise<{ plugs: DiscoveredPlug[]; server_info: ServerNetworkInfo }> {
  const serverInfo = detectServerNetworkInfo(env);
  const selfSet = new Set(serverInfo.lan_ips);

  // Fast pass: inspect OS ARP table (~20-50 ms + ~600 ms probe)
  const arpIps = await readArpCandidates(serverInfo.lan_ips);
  const byId = new Map<string, DiscoveredPlug>();

  if (arpIps.length > 0) {
    const fastHits = await probeBatch(arpIps, 750, 32, options.existingIds);
    for (const p of fastHits) byId.set(p.device_id, p);
  }

  // Deep pass: sweep primary /24 subnet if requested OR if ARP found nothing
  if ((options.deep || byId.size === 0) && serverInfo.lan_ips.length > 0) {
    const primaryPrefix = serverInfo.lan_ips[0].split('.').slice(0, 3).join('.');
    const alreadyTried = new Set([...arpIps, ...selfSet]);
    const sweepIps: string[] = [];
    for (let host = 1; host <= 254; host++) {
      const ip = `${primaryPrefix}.${host}`;
      if (!alreadyTried.has(ip)) sweepIps.push(ip);
    }
    const deepHits = await probeBatch(sweepIps, 420, 48, options.existingIds);
    for (const p of deepHits) byId.set(p.device_id, p);
  }

  const plugs = Array.from(byId.values()).sort((a, b) => {
    if (a.already_in_app !== b.already_in_app) return a.already_in_app ? 1 : -1;
    return a.ip.localeCompare(b.ip);
  });

  return { plugs, server_info: serverInfo };
}
