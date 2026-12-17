const CURATED_TIMEZONES = [
  'Pacific/Honolulu',
  'America/Anchorage',
  'America/Vancouver',
  'America/Los_Angeles',
  'America/Edmonton',
  'America/Denver',
  'America/Phoenix',
  'America/Regina',
  'America/Winnipeg',
  'America/Chicago',
  'America/Mexico_City',
  'America/Toronto',
  'America/New_York',
  'America/Halifax',
  'America/St_Johns',
  'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires',
  'Europe/London',
  'Europe/Lisbon',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Rome',
  'Europe/Madrid',
  'Europe/Amsterdam',
  'Europe/Zurich',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Europe/Athens',
  'Europe/Helsinki',
  'Europe/Istanbul',
  'Asia/Dubai',
  'Asia/Riyadh',
  'Asia/Kolkata',
  'Asia/Dhaka',
  'Asia/Bangkok',
  'Asia/Ho_Chi_Minh',
  'Asia/Jakarta',
  'Asia/Singapore',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Manila',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Perth',
  'Australia/Adelaide',
  'Australia/Brisbane',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
];

const IANA_TO_POSIX_MAP: Record<string, string> = {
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
  'America/Sao_Paulo': 'BRT3',
  'America/Argentina/Buenos_Aires': 'ART3',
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
  'Asia/Riyadh': 'AST-3',
  'Asia/Dubai': 'GST-4',
  'Africa/Lagos': 'WAT-1',
  'Africa/Johannesburg': 'SAST-2',
  'Africa/Nairobi': 'EAT-3',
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
  'Australia/Perth': 'AWST-8',
  'Australia/Adelaide': 'ACST-9:30ACDT,M10.1.0,M4.1.0/3',
  'Australia/Brisbane': 'AEST-10',
  'Australia/Sydney': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Australia/Melbourne': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Pacific/Auckland': 'NZST-12NZDT,M9.5.0,M4.1.0/3',
  UTC: 'UTC0',
  'Etc/UTC': 'UTC0',
  'Etc/GMT': 'UTC0',
};

let cachedTimezones: string[] | null = null;

/**
 * Returns every supported IANA timezone name (with curated global fallback),
 * ensuring 'UTC' is always included.
 */
export function getAllTimezones(): string[] {
  if (cachedTimezones) return cachedTimezones;
  let zones: string[] = [];
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    zones = typeof intl.supportedValuesOf === 'function'
      ? intl.supportedValuesOf('timeZone')
      : CURATED_TIMEZONES;
  } catch {
    zones = CURATED_TIMEZONES;
  }
  cachedTimezones = zones.includes('UTC') ? zones : ['UTC', ...zones];
  return cachedTimezones;
}

/**
 * Detects the user's current browser IANA timezone, or empty string if unavailable.
 */
export function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

/**
 * Formats the short UTC offset label for an IANA timezone (e.g. "GMT-7").
 */
export function formatTzOffset(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value || '';
  } catch {
    return '';
  }
}

/**
 * Maps any IANA timezone to an ESP8266/newlib-compatible POSIX TZ string.
 */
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
