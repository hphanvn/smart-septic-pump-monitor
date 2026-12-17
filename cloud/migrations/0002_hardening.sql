-- Smart Pump Cloud — Hardening & Analytics Upgrade Migration

ALTER TABLE accounts ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;

ALTER TABLE devices ADD COLUMN last_daily_cycles INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN last_daily_runtime_sec INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN last_total_cycles INTEGER NOT NULL DEFAULT 0;

ALTER TABLE pairing_codes ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE commands ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commands ADD COLUMN last_delivered_at INTEGER;

-- Rebuild pump_sessions to scope event_id uniqueness per device instead of globally
CREATE TABLE pump_sessions_new (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    owner_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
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
    UNIQUE(device_id, event_id)
);

INSERT INTO pump_sessions_new (
    id, device_id, owner_id, event_id, start_epoch, end_epoch,
    duration_sec, energy_wh, avg_watts, peak_watts, peak_amps,
    avg_voltage, stop_reason, created_at
)
SELECT
    id, device_id, owner_id, event_id, start_epoch, end_epoch,
    duration_sec, energy_wh, avg_watts, peak_watts, peak_amps,
    avg_voltage, stop_reason, created_at
FROM pump_sessions;

DROP TABLE pump_sessions;
ALTER TABLE pump_sessions_new RENAME TO pump_sessions;

CREATE INDEX IF NOT EXISTS idx_sessions_owner_device_start
    ON pump_sessions (owner_id, device_id, start_epoch DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_owner_start
    ON pump_sessions (owner_id, start_epoch DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires
    ON pairing_codes (expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket       TEXT PRIMARY KEY,
    count        INTEGER NOT NULL,
    window_start INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS insight_alerts (
    device_id    TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    code         TEXT NOT NULL,
    last_sent_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, code)
);
