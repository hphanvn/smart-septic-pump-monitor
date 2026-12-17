-- Smart Pump & Appliance Monitor — Initial Database Schema (SQLite WAL + Postgres-compatible SQL)
-- Unlimited retention for telemetry samples, pump run sessions, and multi-granularity energy rollups.
--
-- For SQLite runtime connection setup, execute:
--   PRAGMA journal_mode = WAL;
--   PRAGMA synchronous = NORMAL;
--   PRAGMA foreign_keys = ON;
--   PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    role            TEXT NOT NULL DEFAULT 'admin',
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
    id                      TEXT PRIMARY KEY,
    name                    TEXT NOT NULL,
    board                   TEXT NOT NULL,
    firmware_version        TEXT NOT NULL DEFAULT 'unknown',
    api_key_hash            TEXT NOT NULL,
    config_json             TEXT NOT NULL DEFAULT '{}',
    last_seen               INTEGER,
    online_status           TEXT NOT NULL DEFAULT 'OFFLINE',
    last_pump_state         TEXT NOT NULL DEFAULT 'IDLE',
    last_relay_on           INTEGER NOT NULL DEFAULT 0,
    last_power_w            REAL NOT NULL DEFAULT 0,
    last_voltage_v          REAL NOT NULL DEFAULT 0,
    last_current_a          REAL NOT NULL DEFAULT 0,
    last_power_factor       REAL NOT NULL DEFAULT 0,
    last_lifetime_kwh       REAL NOT NULL DEFAULT 0,
    last_daily_kwh          REAL NOT NULL DEFAULT 0,
    last_rssi_dbm           INTEGER,
    last_free_heap_bytes    INTEGER,
    last_queued_sessions    INTEGER NOT NULL DEFAULT 0,
    last_current_run_sec    REAL NOT NULL DEFAULT 0,
    last_daily_cycles       INTEGER NOT NULL DEFAULT 0,
    last_daily_runtime_sec  INTEGER NOT NULL DEFAULT 0,
    last_total_cycles       INTEGER NOT NULL DEFAULT 0,
    offline_alerted_at      INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_online_last_seen
    ON devices (online_status, last_seen);

CREATE TABLE IF NOT EXISTS pump_sessions (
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

CREATE INDEX IF NOT EXISTS idx_pump_sessions_device_start
    ON pump_sessions (device_id, start_epoch DESC);

CREATE INDEX IF NOT EXISTS idx_pump_sessions_device_reason
    ON pump_sessions (device_id, stop_reason);

CREATE TABLE IF NOT EXISTS telemetry_samples (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id       TEXT NOT NULL,
    ts_epoch        INTEGER NOT NULL,
    voltage_v       REAL NOT NULL,
    current_a       REAL NOT NULL,
    power_w         REAL NOT NULL,
    apparent_va     REAL NOT NULL DEFAULT 0,
    power_factor    REAL NOT NULL,
    lifetime_kwh    REAL NOT NULL,
    daily_kwh       REAL NOT NULL DEFAULT 0,
    pump_state      TEXT NOT NULL,
    relay_on        INTEGER NOT NULL DEFAULT 0,
    rssi_dbm        INTEGER,
    free_heap_bytes INTEGER,
    FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_ts
    ON telemetry_samples (device_id, ts_epoch);

CREATE TABLE IF NOT EXISTS energy_rollups (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id           TEXT NOT NULL,
    granularity         TEXT NOT NULL, -- 'hourly' | 'daily' | 'monthly'
    bucket_epoch        INTEGER NOT NULL,
    energy_wh           REAL NOT NULL DEFAULT 0,
    runtime_sec         REAL NOT NULL DEFAULT 0,
    cycle_count         INTEGER NOT NULL DEFAULT 0,
    avg_watts           REAL NOT NULL DEFAULT 0,
    peak_watts          REAL NOT NULL DEFAULT 0,
    avg_voltage         REAL NOT NULL DEFAULT 0,
    sample_count        INTEGER NOT NULL DEFAULT 0,
    min_lifetime_kwh    REAL NOT NULL DEFAULT 0,
    max_lifetime_kwh    REAL NOT NULL DEFAULT 0,
    UNIQUE (device_id, granularity, bucket_epoch),
    FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_energy_rollups_lookup
    ON energy_rollups (device_id, granularity, bucket_epoch);

CREATE TABLE IF NOT EXISTS commands (
    id              TEXT PRIMARY KEY,
    device_id       TEXT NOT NULL,
    type            TEXT NOT NULL,
    payload_json    TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'DELIVERED' | 'SUCCESS' | 'FAILED'
    delivery_attempts INTEGER NOT NULL DEFAULT 0,
    last_delivered_at INTEGER,
    created_at      INTEGER NOT NULL,
    acked_at        INTEGER,
    result_msg      TEXT,
    FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_commands_device_status
    ON commands (device_id, status, created_at);

CREATE TABLE IF NOT EXISTS alerts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id       TEXT NOT NULL,
    severity        TEXT NOT NULL, -- 'INFO' | 'WARNING' | 'CRITICAL'
    type            TEXT NOT NULL, -- 'AUTO_SHUTOFF_MAX_TIME' | 'OVERCURRENT' | 'SAFE_MODE' | 'DRY_RUN' | 'BOOT_RECOVERY' | 'DEVICE_OFFLINE'
    message         TEXT NOT NULL,
    ts_epoch        INTEGER NOT NULL,
    acknowledged    INTEGER NOT NULL DEFAULT 0,
    acknowledged_at INTEGER,
    FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_alerts_device_ts
    ON alerts (device_id, ts_epoch DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_unacked
    ON alerts (acknowledged, ts_epoch DESC);

CREATE TABLE IF NOT EXISTS ota_releases (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    board           TEXT NOT NULL,
    version         TEXT NOT NULL,
    filename        TEXT NOT NULL,
    md5             TEXT NOT NULL,
    sha256          TEXT NOT NULL,
    size_bytes      INTEGER NOT NULL,
    notes           TEXT NOT NULL DEFAULT '',
    uploaded_at     INTEGER NOT NULL,
    UNIQUE (board, version)
);

CREATE TABLE IF NOT EXISTS app_settings (
    key             TEXT PRIMARY KEY,
    value_json      TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pairing_tokens (
    code                TEXT PRIMARY KEY,
    device_name         TEXT NOT NULL DEFAULT '',
    expected_device_id  TEXT NOT NULL DEFAULT '',
    created_at          INTEGER NOT NULL,
    expires_at          INTEGER NOT NULL,
    claimed_at          INTEGER,
    claimed_device_id   TEXT,
    failed_attempts     INTEGER NOT NULL DEFAULT 0
);
