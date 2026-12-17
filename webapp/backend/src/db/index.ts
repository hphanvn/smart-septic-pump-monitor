import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import * as schema from './schema.js';
import { hashPassword } from '../utils/crypto.js';

export type AppDb = BetterSQLite3Database<typeof schema>;

export interface DbContext {
  sqlite: Database.Database;
  db: AppDb;
}

export interface WebhookSettings {
  ntfy: { enabled: boolean; url: string; topic: string; token: string };
  pushover: { enabled: boolean; appToken: string; userKey: string };
  discord: { enabled: boolean; webhookUrl: string };
  telegram: { enabled: boolean; botToken: string; chatId: string };
  smtp: {
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
    to: string;
  };
}

export interface TouRateSettings {
  enabled: boolean;
  off_peak_rate: number;
  mid_peak_rate: number;
  on_peak_rate: number;
  mid_peak_start_hour: number;
  mid_peak_end_hour: number;
  on_peak_start_hour: number;
  on_peak_end_hour: number;
  weekends_off_peak: boolean;
}

export interface ThresholdSettings {
  daily_kwh_budget: number;
  voltage_min_v: number;
  voltage_max_v: number;
  max_cycles_per_hour: number;
  inactivity_alert_hours: number;
  motor_drift_warn_pct: number;
  default_service_interval_hours: number;
  default_service_interval_cycles: number;
}

export interface AlertSubscriptionSettings {
  min_severity: 'INFO' | 'WARNING' | 'CRITICAL';
  enabled_types: {
    AUTO_SHUTOFF_MAX_TIME: boolean;
    OVERCURRENT: boolean;
    DRY_RUN: boolean;
    SAFE_MODE: boolean;
    BOOT_RECOVERY: boolean;
    DEVICE_OFFLINE: boolean;
    DEVICE_ONLINE: boolean;
    VOLTAGE_OUT_OF_RANGE: boolean;
    DAILY_BUDGET_EXCEEDED: boolean;
    CYCLE_ANOMALY: boolean;
    PUMP_INACTIVITY: boolean;
    MOTOR_WEAR_DRIFT: boolean;
    MAINTENANCE_DUE: boolean;
  };
}

export interface ReportSubscriptionSettings {
  daily: { enabled: boolean; hour_local: number; last_sent_key: string };
  weekly: { enabled: boolean; day_of_week: number; hour_local: number; last_sent_key: string };
  monthly: { enabled: boolean; day_of_month: number; hour_local: number; last_sent_key: string };
  channels: {
    ntfy: boolean;
    pushover: boolean;
    discord: boolean;
    telegram: boolean;
    smtp: boolean;
  };
}

export interface GlobalAppSettings {
  electricity_rate_per_kwh: number;
  currency: string;
  timezone: string;
  offline_timeout_sec: number;
  webhooks: WebhookSettings;
  tou_rates: TouRateSettings;
  thresholds: ThresholdSettings;
  alert_subscriptions: AlertSubscriptionSettings;
  reports: ReportSubscriptionSettings;
}

export const DEFAULT_APP_SETTINGS: GlobalAppSettings = {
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

export function initDatabase(
  dbPath: string,
  adminUsername: string,
  adminPassword: string
): DbContext {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const migrationPath = path.resolve(
    import.meta.dirname,
    'migrations',
    '0001_initial.sql'
  );
  const fallbackMigrationPath = path.resolve(
    import.meta.dirname,
    '..',
    '..',
    'src',
    'db',
    'migrations',
    '0001_initial.sql'
  );
  const sqlFile = fs.existsSync(migrationPath)
    ? migrationPath
    : fallbackMigrationPath;
  sqlite.exec(fs.readFileSync(sqlFile, 'utf8'));
  // Ensure incremental tables & columns exist on previously initialized SQLite databases
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS pairing_tokens (
      code TEXT PRIMARY KEY,
      device_name TEXT NOT NULL DEFAULT '',
      expected_device_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      claimed_at INTEGER,
      claimed_device_id TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0
    );
  `);

  const ensureColumn = (table: string, column: string, definition: string) => {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  };

  ensureColumn('users', 'session_version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('devices', 'last_current_run_sec', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('devices', 'last_daily_cycles', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('devices', 'last_daily_runtime_sec', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('devices', 'last_total_cycles', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('commands', 'delivery_attempts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('commands', 'last_delivered_at', 'INTEGER');
  ensureColumn('pairing_tokens', 'failed_attempts', 'INTEGER NOT NULL DEFAULT 0');

  const sessTable = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='pump_sessions'")
    .get() as { sql?: string } | undefined;
  const sessUniqueIdx = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_pump_sessions_device_event'")
    .get();
  if (
    sessTable?.sql &&
    !/UNIQUE\s*\(\s*device_id\s*,\s*event_id\s*\)/i.test(sessTable.sql) &&
    !sessUniqueIdx
  ) {
    sqlite.pragma('foreign_keys = OFF');
    try {
      sqlite.transaction(() => {
        sqlite.exec(`
          CREATE TABLE pump_sessions_new (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id       TEXT NOT NULL,
            event_id        TEXT NOT NULL,
            start_epoch     INTEGER NOT NULL,
            end_epoch       INTEGER NOT NULL,
            duration_sec    REAL NOT NULL,
            energy_wh       REAL NOT NULL,
            avg_watts       REAL NOT NULL,
            peak_watts      REAL NOT NULL,
            peak_amps       REAL NOT NULL,
            avg_voltage     REAL NOT NULL,
            stop_reason     TEXT NOT NULL,
            created_at      INTEGER NOT NULL,
            UNIQUE (device_id, event_id),
            FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
          );
          INSERT INTO pump_sessions_new (
            id, device_id, event_id, start_epoch, end_epoch, duration_sec,
            energy_wh, avg_watts, peak_watts, peak_amps, avg_voltage, stop_reason, created_at
          )
          SELECT
            id, device_id, event_id, start_epoch, end_epoch, duration_sec,
            energy_wh, avg_watts, peak_watts, peak_amps, avg_voltage, stop_reason, created_at
          FROM pump_sessions;
          DROP TABLE pump_sessions;
          ALTER TABLE pump_sessions_new RENAME TO pump_sessions;
          CREATE INDEX IF NOT EXISTS idx_pump_sessions_device_start ON pump_sessions (device_id, start_epoch DESC);
          CREATE INDEX IF NOT EXISTS idx_pump_sessions_device_reason ON pump_sessions (device_id, stop_reason);
        `);
      })();
    } finally {
      sqlite.pragma('foreign_keys = ON');
    }
  }

  const db = drizzle(sqlite, { schema });
  const nowSec = Math.floor(Date.now() / 1000);

  const existingUser = db
    .select({ id: schema.users.id })
    .from(schema.users)
    .limit(1)
    .get();
  if (!existingUser) {
    db.insert(schema.users)
      .values({
        username: adminUsername,
        passwordHash: hashPassword(adminPassword),
        role: 'admin',
        createdAt: nowSec,
      })
      .run();
  }

  const existingSettings = db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'global'))
    .get();
  if (!existingSettings) {
    db.insert(schema.appSettings)
      .values({
        key: 'global',
        valueJson: JSON.stringify(DEFAULT_APP_SETTINGS),
        updatedAt: nowSec,
      })
      .run();
  }

  return { sqlite, db };
}

export function getGlobalSettings(db: AppDb): GlobalAppSettings {
  const row = db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'global'))
    .get();
  if (!row) return structuredClone(DEFAULT_APP_SETTINGS);
  try {
    const parsed = JSON.parse(row.valueJson) as Partial<GlobalAppSettings>;
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      webhooks: {
        ntfy: { ...DEFAULT_APP_SETTINGS.webhooks.ntfy, ...parsed.webhooks?.ntfy },
        pushover: {
          ...DEFAULT_APP_SETTINGS.webhooks.pushover,
          ...parsed.webhooks?.pushover,
        },
        discord: {
          ...DEFAULT_APP_SETTINGS.webhooks.discord,
          ...parsed.webhooks?.discord,
        },
        telegram: {
          ...DEFAULT_APP_SETTINGS.webhooks.telegram,
          ...parsed.webhooks?.telegram,
        },
        smtp: { ...DEFAULT_APP_SETTINGS.webhooks.smtp, ...parsed.webhooks?.smtp },
      },
      tou_rates: {
        ...DEFAULT_APP_SETTINGS.tou_rates,
        ...parsed.tou_rates,
      },
      thresholds: {
        ...DEFAULT_APP_SETTINGS.thresholds,
        ...parsed.thresholds,
      },
      alert_subscriptions: {
        min_severity:
          parsed.alert_subscriptions?.min_severity ||
          DEFAULT_APP_SETTINGS.alert_subscriptions.min_severity,
        enabled_types: {
          ...DEFAULT_APP_SETTINGS.alert_subscriptions.enabled_types,
          ...parsed.alert_subscriptions?.enabled_types,
        },
      },
      reports: {
        daily: { ...DEFAULT_APP_SETTINGS.reports.daily, ...parsed.reports?.daily },
        weekly: { ...DEFAULT_APP_SETTINGS.reports.weekly, ...parsed.reports?.weekly },
        monthly: { ...DEFAULT_APP_SETTINGS.reports.monthly, ...parsed.reports?.monthly },
        channels: {
          ...DEFAULT_APP_SETTINGS.reports.channels,
          ...parsed.reports?.channels,
        },
      },
    };
  } catch {
    return structuredClone(DEFAULT_APP_SETTINGS);
  }
}

export function saveGlobalSettings(db: AppDb, settings: GlobalAppSettings): void {
  const nowSec = Math.floor(Date.now() / 1000);
  db.insert(schema.appSettings)
    .values({ key: 'global', valueJson: JSON.stringify(settings), updatedAt: nowSec })
    .onConflictDoUpdate({
      target: schema.appSettings.key,
      set: { valueJson: JSON.stringify(settings), updatedAt: nowSec },
    })
    .run();
}
