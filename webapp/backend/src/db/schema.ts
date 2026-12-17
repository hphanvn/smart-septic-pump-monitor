// Smart Pump & Appliance Monitor — Drizzle ORM Database Schema (SQLite WAL)
// Designed with portable ANSI SQL column types for straightforward swap to PostgreSQL / Cloudflare D1.

import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('admin'),
  sessionVersion: integer('session_version').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    board: text('board').notNull(),
    firmwareVersion: text('firmware_version').notNull().default('unknown'),
    apiKeyHash: text('api_key_hash').notNull(),
    configJson: text('config_json').notNull().default('{}'),
    lastSeen: integer('last_seen'),
    onlineStatus: text('online_status').notNull().default('OFFLINE'),
    lastPumpState: text('last_pump_state').notNull().default('IDLE'),
    lastRelayOn: integer('last_relay_on').notNull().default(0),
    lastPowerW: real('last_power_w').notNull().default(0),
    lastVoltageV: real('last_voltage_v').notNull().default(0),
    lastCurrentA: real('last_current_a').notNull().default(0),
    lastPowerFactor: real('last_power_factor').notNull().default(0),
    lastLifetimeKwh: real('last_lifetime_kwh').notNull().default(0),
    lastDailyKwh: real('last_daily_kwh').notNull().default(0),
    lastRssiDbm: integer('last_rssi_dbm'),
    lastFreeHeapBytes: integer('last_free_heap_bytes'),
    lastQueuedSessions: integer('last_queued_sessions').notNull().default(0),
    lastCurrentRunSec: real('last_current_run_sec').notNull().default(0),
    lastDailyCycles: integer('last_daily_cycles').notNull().default(0),
    lastDailyRuntimeSec: integer('last_daily_runtime_sec').notNull().default(0),
    lastTotalCycles: integer('last_total_cycles').notNull().default(0),
    offlineAlertedAt: integer('offline_alerted_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    onlineLastSeenIdx: index('idx_devices_online_last_seen').on(
      t.onlineStatus,
      t.lastSeen
    ),
  })
);

export const pumpSessions = sqliteTable(
  'pump_sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    eventId: text('event_id').notNull(),
    startEpoch: integer('start_epoch').notNull(),
    endEpoch: integer('end_epoch').notNull(),
    durationSec: real('duration_sec').notNull(),
    energyWh: real('energy_wh').notNull(),
    avgWatts: real('avg_watts').notNull(),
    peakWatts: real('peak_watts').notNull(),
    peakAmps: real('peak_amps').notNull(),
    avgVoltage: real('avg_voltage').notNull(),
    stopReason: text('stop_reason').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    deviceEventUnique: uniqueIndex('uq_pump_sessions_device_event').on(
      t.deviceId,
      t.eventId
    ),
    deviceStartIdx: index('idx_pump_sessions_device_start').on(
      t.deviceId,
      t.startEpoch
    ),
    deviceReasonIdx: index('idx_pump_sessions_device_reason').on(
      t.deviceId,
      t.stopReason
    ),
  })
);

export const telemetrySamples = sqliteTable(
  'telemetry_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    tsEpoch: integer('ts_epoch').notNull(),
    voltageV: real('voltage_v').notNull(),
    currentA: real('current_a').notNull(),
    powerW: real('power_w').notNull(),
    apparentVa: real('apparent_va').notNull().default(0),
    powerFactor: real('power_factor').notNull(),
    lifetimeKwh: real('lifetime_kwh').notNull(),
    dailyKwh: real('daily_kwh').notNull().default(0),
    pumpState: text('pump_state').notNull(),
    relayOn: integer('relay_on').notNull().default(0),
    rssiDbm: integer('rssi_dbm'),
    freeHeapBytes: integer('free_heap_bytes'),
  },
  (t) => ({
    deviceTsIdx: index('idx_telemetry_device_ts').on(t.deviceId, t.tsEpoch),
  })
);

export const energyRollups = sqliteTable(
  'energy_rollups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    granularity: text('granularity').notNull(), // 'hourly' | 'daily' | 'monthly'
    bucketEpoch: integer('bucket_epoch').notNull(),
    energyWh: real('energy_wh').notNull().default(0),
    runtimeSec: real('runtime_sec').notNull().default(0),
    cycleCount: integer('cycle_count').notNull().default(0),
    avgWatts: real('avg_watts').notNull().default(0),
    peakWatts: real('peak_watts').notNull().default(0),
    avgVoltage: real('avg_voltage').notNull().default(0),
    sampleCount: integer('sample_count').notNull().default(0),
    minLifetimeKwh: real('min_lifetime_kwh').notNull().default(0),
    maxLifetimeKwh: real('max_lifetime_kwh').notNull().default(0),
  },
  (t) => ({
    uniqueBucket: uniqueIndex('uq_energy_rollups_bucket').on(
      t.deviceId,
      t.granularity,
      t.bucketEpoch
    ),
    lookupIdx: index('idx_energy_rollups_lookup').on(
      t.deviceId,
      t.granularity,
      t.bucketEpoch
    ),
  })
);

export const commands = sqliteTable(
  'commands',
  {
    id: text('id').primaryKey(),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payloadJson: text('payload_json').notNull().default('{}'),
    status: text('status').notNull().default('PENDING'),
    deliveryAttempts: integer('delivery_attempts').notNull().default(0),
    lastDeliveredAt: integer('last_delivered_at'),
    createdAt: integer('created_at').notNull(),
    ackedAt: integer('acked_at'),
    resultMsg: text('result_msg'),
  },
  (t) => ({
    deviceStatusIdx: index('idx_commands_device_status').on(
      t.deviceId,
      t.status,
      t.createdAt
    ),
  })
);

export const alerts = sqliteTable(
  'alerts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    severity: text('severity').notNull(),
    type: text('type').notNull(),
    message: text('message').notNull(),
    tsEpoch: integer('ts_epoch').notNull(),
    acknowledged: integer('acknowledged').notNull().default(0),
    acknowledgedAt: integer('acknowledged_at'),
  },
  (t) => ({
    deviceTsIdx: index('idx_alerts_device_ts').on(t.deviceId, t.tsEpoch),
    unackedIdx: index('idx_alerts_unacked').on(t.acknowledged, t.tsEpoch),
  })
);

export const otaReleases = sqliteTable(
  'ota_releases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    board: text('board').notNull(),
    version: text('version').notNull(),
    filename: text('filename').notNull(),
    md5: text('md5').notNull(),
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    notes: text('notes').notNull().default(''),
    uploadedAt: integer('uploaded_at').notNull(),
  },
  (t) => ({
    boardVersionUnique: uniqueIndex('uq_ota_releases_board_version').on(
      t.board,
      t.version
    ),
  })
);

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const pairingTokens = sqliteTable('pairing_tokens', {
  code: text('code').primaryKey(),
  deviceName: text('device_name').notNull().default(''),
  expectedDeviceId: text('expected_device_id').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  claimedAt: integer('claimed_at'),
  claimedDeviceId: text('claimed_device_id'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
});

export type DeviceRow = typeof devices.$inferSelect;
export type PumpSessionRow = typeof pumpSessions.$inferSelect;
export type TelemetrySampleRow = typeof telemetrySamples.$inferSelect;
export type EnergyRollupRow = typeof energyRollups.$inferSelect;
export type CommandRow = typeof commands.$inferSelect;
export type AlertRow = typeof alerts.$inferSelect;
export type OtaReleaseRow = typeof otaReleases.$inferSelect;
