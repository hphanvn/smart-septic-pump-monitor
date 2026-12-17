-- Smart Pump Cloud — Multi-Tenant Cloudflare D1 Schema (SQLite-compatible)
-- Designed to scale cleanly from MVP (Heartbeat Watchdog + Alert Relay)
-- to full commercial SaaS (Pro Dashboard, Stripe billing, R2 OTA, fleet mgmt).

CREATE TABLE IF NOT EXISTS accounts (
    id                  TEXT PRIMARY KEY,
    email               TEXT NOT NULL UNIQUE,
    name                TEXT NOT NULL DEFAULT '',
    plan                TEXT NOT NULL DEFAULT 'free',
    status_token_hash   TEXT NOT NULL UNIQUE,
    password_hash       TEXT,
    stripe_customer_id  TEXT,
    timezone            TEXT NOT NULL DEFAULT 'America/Edmonton',
    offline_timeout_sec INTEGER NOT NULL DEFAULT 300,
    notify_json         TEXT NOT NULL DEFAULT '{}',
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
    id                      TEXT PRIMARY KEY,
    owner_id                TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name                    TEXT NOT NULL,
    board                   TEXT NOT NULL DEFAULT 'sonoff_s31',
    firmware_version        TEXT NOT NULL DEFAULT 'unknown',
    api_key_hash            TEXT NOT NULL,
    online_status           TEXT NOT NULL DEFAULT 'OFFLINE',
    last_seen               INTEGER,
    last_pump_state         TEXT NOT NULL DEFAULT 'IDLE',
    last_relay_on           INTEGER NOT NULL DEFAULT 0,
    last_power_w            REAL NOT NULL DEFAULT 0,
    last_voltage_v          REAL NOT NULL DEFAULT 0,
    last_current_a          REAL NOT NULL DEFAULT 0,
    last_power_factor       REAL NOT NULL DEFAULT 0,
    last_daily_kwh          REAL NOT NULL DEFAULT 0,
    last_lifetime_kwh       REAL NOT NULL DEFAULT 0,
    last_rssi_dbm           INTEGER,
    last_free_heap_bytes    INTEGER,
    last_queued_sessions    INTEGER NOT NULL DEFAULT 0,
    offline_alerted_at      INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_owner
    ON devices (owner_id, name);

CREATE INDEX IF NOT EXISTS idx_devices_watchdog
    ON devices (online_status, last_seen);

CREATE TABLE IF NOT EXISTS pairing_codes (
    code                TEXT PRIMARY KEY,
    owner_id            TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device_name         TEXT NOT NULL DEFAULT '',
    created_at          INTEGER NOT NULL,
    expires_at          INTEGER NOT NULL,
    claimed_at          INTEGER,
    claimed_device_id   TEXT
);

CREATE TABLE IF NOT EXISTS pump_sessions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    owner_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    event_id        TEXT NOT NULL UNIQUE,
    start_epoch     INTEGER NOT NULL,
    end_epoch       INTEGER NOT NULL,
    duration_sec    REAL NOT NULL,
    energy_wh       REAL NOT NULL,
    avg_watts       REAL NOT NULL,
    peak_watts      REAL NOT NULL,
    peak_amps       REAL NOT NULL,
    avg_voltage     REAL NOT NULL,
    stop_reason     TEXT NOT NULL,
    created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_owner_device_start
    ON pump_sessions (owner_id, device_id, start_epoch DESC);

CREATE TABLE IF NOT EXISTS alerts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    owner_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    severity        TEXT NOT NULL,
    type            TEXT NOT NULL,
    message         TEXT NOT NULL,
    ts_epoch        INTEGER NOT NULL,
    acknowledged    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_alerts_owner_ts
    ON alerts (owner_id, ts_epoch DESC);

CREATE TABLE IF NOT EXISTS commands (
    id              TEXT PRIMARY KEY,
    device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    owner_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    type            TEXT NOT NULL,
    payload_json    TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'PENDING',
    created_at      INTEGER NOT NULL,
    acked_at        INTEGER,
    result_msg      TEXT
);

CREATE INDEX IF NOT EXISTS idx_commands_device_status
    ON commands (device_id, status, created_at);
