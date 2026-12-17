# Smart Pump & Appliance Monitor — API Contract

**Contract Version:** `1.0.0`  
**Base Prefix (Backend):** `/api/v1`  
**Canonical Content-Type:** `application/json; charset=utf-8` (except binary OTA upload/download)

This document is the single source of truth shared between:
- **Firmware (`/firmware`)** — portable C++17 core + hardware HALs (SONOFF S31 first, portable to ESP32/RP2040/STM32)
- **Companion Web App (`/webapp`)** — backend API, SQL database, alert dispatcher, OTA release host, and React dashboard

---

## 1. Transport, Authentication & Embedded Constraints

### 1.1 Device-to-Backend Authentication
Every device-initiated HTTP(S) request MUST include:

```http
Authorization: Bearer <DEVICE_API_KEY>
Content-Type: application/json
X-Device-Board: sonoff_s31
X-Firmware-Version: 1.0.0
```

- API keys are generated per device in the Web App, stored server-side as SHA-256 hashes (`devices.api_key_hash`), and provisioned onto the device via the Captive Setup AP or local `/api/config`.
- Authentication failure returns `401 Unauthorized`.

### 1.2 ESP8266 / Low-RAM Transport Guarantees
- Both plain LAN `http://` and `https://` are supported.
- On ESP8266 (`BearSSL`), the firmware MUST:
  - Configure compact TLS buffers: `setBufferSizes(1024, 512)`.
  - Serialize outbound HTTP(S) requests strictly one at a time (never overlap telemetry, session flush, alerts, and OTA fetches).
  - Support configurable TLS mode: `PLAIN_HTTP`, `HTTPS_CA_CERT`, `HTTPS_FINGERPRINT`, or `HTTPS_INSECURE` (explicit opt-in only).
- Response bodies for device endpoints MUST remain compact (`< 2 KB` typical) so they fit comfortably in static response buffers without dynamic heap churn.

### 1.3 Timekeeping & Backfill Rules
- All API timestamps (`ts_epoch`, `start_epoch`, `end_epoch`, `server_epoch`) are **UTC Unix epoch seconds** (`uint64` / integer).
- Pump `duration_sec` is ALWAYS measured from monotonic uptime (`millis()`), never by subtracting wall-clock timestamps.
- If SNTP is unavailable at boot, the device MAY seed its clock from `server_epoch` returned in telemetry responses.
- If a pump run starts before time sync and finishes after time sync, the firmware backfills `start_epoch = end_epoch - round(duration_sec)`.
- If a run finishes while still unsynced (`end_epoch == 0`), the backend accepts `start_epoch = 0, end_epoch = 0` or stamps arrival time while preserving exact `duration_sec` and flagging unsynced metadata.

---

## 2. Canonical Enumerations & Defaults

| Type | Allowed Values |
|---|---|
| `pump_state` | `IDLE`, `STARTING_DEBOUNCE`, `RUNNING`, `STOPPING_DEBOUNCE`, `LOCKOUT_AUTO_SHUTOFF`, `LOCKOUT_OVERCURRENT`, `SAFE_MODE` |
| `stop_reason` | `NORMAL`, `AUTO_SHUTOFF_MAX_TIME`, `MANUAL_OFF`, `OVERCURRENT`, `POWER_LOSS` |
| `lockout_mode` | `MANUAL_RESET`, `AUTO_COOLDOWN` |
| `relay_boot_policy` | `ALWAYS_ON`, `ALWAYS_OFF`, `RESTORE_LAST` |
| `alert_type` | `AUTO_SHUTOFF_MAX_TIME`, `OVERCURRENT`, `SAFE_MODE`, `DRY_RUN`, `BOOT_RECOVERY`, `DEVICE_OFFLINE` |
| `alert_severity` | `INFO`, `WARNING`, `CRITICAL` |
| `command_type` | `RELAY_ON`, `RELAY_OFF`, `RESET_LOCKOUT`, `UPDATE_CONFIG`, `UPDATE_CALIBRATION`, `TRIGGER_OTA`, `REBOOT` |
| `command_status` | `PENDING`, `DELIVERED`, `SUCCESS`, `FAILED` |
| `tls_mode` | `PLAIN_HTTP`, `HTTPS_CA_CERT`, `HTTPS_FINGERPRINT`, `HTTPS_INSECURE` |

### Default Pump Detection & Protection Parameters

| Parameter | Default | Notes |
|---|---:|---|
| `start_threshold_w` | `50.0` | Watts to start debounce timer |
| `start_debounce_ms` | `2000` | Continuous ms above `start_threshold_w` |
| `stop_threshold_w` | `15.0` | Hysteresis threshold to detect pump stop |
| `stop_debounce_ms` | `2000` | Continuous ms below `stop_threshold_w` |
| `max_run_minutes` | `10.0` | `0` disables auto-shutoff |
| `lockout_mode` | `"MANUAL_RESET"` | `"MANUAL_RESET"` or `"AUTO_COOLDOWN"` |
| `cooldown_minutes` | `30.0` | Used only when `lockout_mode == "AUTO_COOLDOWN"` |
| `max_amps` | `13.5` | Sustained `>= overcurrent_ms` triggers `LOCKOUT_OVERCURRENT` |
| `overcurrent_ms` | `3000` | Overcurrent trip duration in ms |
| `dry_run_min_watts` | `0.0` | When `> 0`, alerts if running watts drop below value |
| `dry_run_ms` | `15000` | Sustained ms for dry-run alert |
| `relay_boot_policy` | `"ALWAYS_ON"` | Overridden to OFF when `INITIAL_USB_FLASH_MODE=1` |
| `button_single_tap_enabled` | `false` | 3s hold toggles relay / clears lockout; 10s hold opens setup AP |
| `timezone_posix` | `"PST8PDT,M3.2.0,M11.1.0"` | Display default: `America/Vancouver` |
| `telemetry_running_sec` | `5` | Telemetry push interval while `RUNNING` |
| `telemetry_idle_sec` | `60` | Telemetry push interval while not `RUNNING` |

---

## 3. Device → Web App REST Endpoints

### 3.1 Push Telemetry & Piggyback Pending Commands
**`POST /api/v1/devices/{device_id}/telemetry`**

Cadence: every `5s` while `pump_state == "RUNNING"`, every `60s` otherwise, plus immediately upon state transitions when online.

#### Request Body
```json
{
  "ts_epoch": 1764192000,
  "uptime_sec": 86420,
  "board": "sonoff_s31",
  "firmware_version": "1.0.0",
  "pump_state": "RUNNING",
  "relay_on": true,
  "voltage_v": 120.4,
  "current_a": 6.82,
  "power_w": 785.5,
  "apparent_va": 821.1,
  "power_factor": 0.96,
  "current_run_sec": 42.5,
  "lifetime_kwh": 142.8341,
  "daily_kwh": 0.412,
  "rssi_dbm": -58,
  "free_heap_bytes": 28416,
  "queued_sessions": 0
}
```

#### Response `200 OK`
Returns inline pending commands (max `4` per response to keep ESP8266 buffers bounded) and authoritative `server_epoch`:
```json
{
  "ok": true,
  "server_epoch": 1764192000,
  "commands": [
    {
      "id": "cmd_91",
      "type": "RELAY_OFF",
      "payload": {}
    },
    {
      "id": "cmd_92",
      "type": "UPDATE_CONFIG",
      "payload": {
        "max_run_minutes": 15,
        "start_threshold_w": 55.0
      }
    }
  ]
}
```

---

### 3.2 Record Completed Pump Run Session (Idempotent)
**`POST /api/v1/devices/{device_id}/sessions`**

Sent immediately when a pump run ends and drained chronologically from the 500-entry offline LittleFS ring buffer queue with exponential backoff (`5s → 10s → 20s → ... → 300s`).

#### Request Body
```json
{
  "event_id": "s31-pump-01-1764192142-42",
  "start_epoch": 1764192000,
  "end_epoch": 1764192142,
  "duration_sec": 142.4,
  "energy_wh": 29.85,
  "avg_watts": 754.2,
  "peak_watts": 1120.5,
  "peak_amps": 9.8,
  "avg_voltage": 119.4,
  "stop_reason": "NORMAL"
}
```

#### Response
- `201 Created` — new session persisted: `{ "ok": true, "event_id": "...", "duplicate": false }`
- `200 OK` — duplicate `event_id` already stored (idempotent success): `{ "ok": true, "event_id": "...", "duplicate": true }`
- Firmware pops the head of its offline queue on **any `HTTP 2xx`** response.

---

### 3.3 Push High-Priority Alert
**`POST /api/v1/devices/{device_id}/alerts`**

Sent immediately on `AUTO_SHUTOFF_MAX_TIME`, `OVERCURRENT`, `SAFE_MODE`, `DRY_RUN`, or `BOOT_RECOVERY`.

#### Request Body
```json
{
  "type": "AUTO_SHUTOFF_MAX_TIME",
  "severity": "CRITICAL",
  "ts_epoch": 1764192600,
  "message": "Pump exceeded max runtime (10.0 min). Relay forced OFF and locked out."
}
```

#### Response `201 Created`
```json
{
  "ok": true,
  "alert_id": 104
}
```

---

### 3.4 Acknowledge Command Execution
**`POST /api/v1/devices/{device_id}/commands/{cmd_id}/ack`**

#### Request Body
```json
{
  "status": "SUCCESS",
  "message": "Updated max_run_minutes=15.0 and persisted config"
}
```

- `status`: `"SUCCESS"` or `"FAILED"`
- For `TRIGGER_OTA` and `REBOOT`, firmware SHOULD send the ACK **before** calling `reboot()` (for `TRIGGER_OTA`, after flash verification succeeds and immediately prior to reboot).

#### Response `200 OK`
```json
{
  "ok": true
}
```

---

### 3.5 Supported Command Payloads

| `type` | `payload` Schema | Behavior |
|---|---|---|
| `RELAY_ON` | `{}` | Turns relay ON unless locked out (returns `FAILED` if locked out) |
| `RELAY_OFF` | `{}` | Turns relay OFF; if running, stops session with `stop_reason: "MANUAL_OFF"` |
| `RESET_LOCKOUT` | `{ "relay_on": true }` | Clears `LOCKOUT_AUTO_SHUTOFF` / `LOCKOUT_OVERCURRENT`; optional `relay_on` (default `true`) |
| `UPDATE_CONFIG` | Partial `DeviceConfig` JSON (e.g., `max_run_minutes`, `start_threshold_w`, `stop_threshold_w`, `lockout_mode`, `cooldown_minutes`, `max_amps`, `dry_run_min_watts`, `relay_boot_policy`, `button_single_tap_enabled`, `timezone_posix`, `telemetry_running_sec`, `telemetry_idle_sec`) | Validates bounds, merges into live config, persists atomically to LittleFS |
| `UPDATE_CALIBRATION` | `{ "voltage_cal": 1.012, "current_cal": 0.995, "power_cal": 1.007 }` | Validates `(0.1..10.0)`, updates live `IPowerMeter`, persists atomically |
| `TRIGGER_OTA` | `{ "url": "http://.../api/v1/ota/releases/3/download", "version": "1.1.0", "md5": "...", "sha256": "..." }` | Persists energy totals, downloads `.bin` via `IOta::pullFromUrl`, verifies hash, ACKs `SUCCESS`, reboots |
| `REBOOT` | `{}` | Persists energy totals, ACKs `SUCCESS`, performs clean reboot |

---

### 3.6 Pull OTA Firmware Download
**`GET /api/v1/ota/releases/{release_id}/download`**

- Authenticated with `Authorization: Bearer <DEVICE_API_KEY>` (or dashboard session).
- Response headers:
  - `Content-Type: application/octet-stream`
  - `Content-Length: <size_bytes>`
  - `X-Firmware-Version: <version>`
  - `X-Firmware-Board: <board>`
  - `X-Firmware-MD5: <32-char lowercase hex>`
  - `X-Firmware-SHA256: <64-char lowercase hex>`

---

## 4. Local Device Fallback HTTP API & Web UI

Served directly by the device on port `80` (both on LAN IP and on Fallback AP `192.168.4.1`).
Mutating endpoints require HTTP `Authorization: Basic ...` or `X-Local-Password: <local_admin_password>` when `local_admin_password` is configured (or open during first-time unconfigured setup AP).

| Method & Path | Safe Mode? | Auth | Description |
|---|:---:|:---:|---|
| `GET /` | Yes (Rescue UI) | No | Gzip-compressed single-page dashboard (or minimal rescue page in Safe Mode) |
| `GET /api/status` | Yes | No | Live V/A/W/VA/PF, kWh totals, pump state, relay state, Wi-Fi RSSI, heap, uptime, safe mode flag |
| `GET /api/config` | Yes | Yes | Current `DeviceConfig` JSON with secrets (`wifi_password`, `api_key`, `local_admin_password`) redacted |
| `POST /api/config` | Yes | Yes | Partial or full config + calibration update; persisted atomically to LittleFS |
| `POST /api/relay` | No | Yes | `{ "action": "on" \| "off" \| "toggle" \| "reset_lockout" }` |
| `GET /api/sessions` | No | No | JSON array of up to the 20 most recent buffered/logged sessions |
| `GET /api/logs` | Yes | No | Plain-text contents of the 4 KB circular RAM diagnostic log buffer |
| `POST /update` | Yes | Yes | Push OTA `.bin` upload (`multipart/form-data` or raw binary), optional `X-MD5` header; returns JSON then reboots |
| `POST /api/reboot` | Yes | Yes | Clean reboot (also clears safe-mode crash counter when user triggers recovery reboot) |

---

## 5. Web App Dashboard API (`/api/v1/...`)

Dashboard endpoints use HTTP-only JWT cookie (`spm_session`) or `Authorization: Bearer <USER_JWT>`.

| Group | Endpoints |
|---|---|
| **Auth** | `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` |
| **Devices** | `GET /api/v1/devices`, `POST /api/v1/devices` (returns one-time raw `api_key`), `GET /api/v1/devices/{id}`, `PATCH /api/v1/devices/{id}`, `DELETE /api/v1/devices/{id}`, `POST /api/v1/devices/{id}/rotate-key` |
| **Sessions** | `GET /api/v1/devices/{id}/sessions?from=&to=&stop_reason=&limit=&offset=`, `GET /api/v1/devices/{id}/sessions/export.csv` |
| **Telemetry & Analytics** | `GET /api/v1/devices/{id}/telemetry?from=&to=&limit=`, `GET /api/v1/devices/{id}/analytics?granularity=hourly\|daily\|monthly\|yearly&from=&to=` |
| **Commands** | `GET /api/v1/devices/{id}/commands`, `POST /api/v1/devices/{id}/commands` |
| **Alerts** | `GET /api/v1/alerts?device_id=&acknowledged=`, `POST /api/v1/alerts/{alert_id}/ack` |
| **OTA Releases** | `GET /api/v1/ota/releases`, `POST /api/v1/ota/releases` (multipart `.bin` + `board` + `version`), `DELETE /api/v1/ota/releases/{id}`, `POST /api/v1/ota/releases/{id}/deploy` |
| **Settings** | `GET /api/v1/settings`, `PUT /api/v1/settings` (electricity rate `$/kWh`, display timezone, offline timeout, webhook providers: ntfy / Pushover / Discord / Telegram / SMTP) |
