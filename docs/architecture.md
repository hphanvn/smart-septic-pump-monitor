# System & Technical Architecture

SmartPowerMonitor is a three-tier IoT system designed for high-reliability monitoring and autonomous protection of critical AC appliances (sump pumps, well pumps, deep freezers, and heat tape). It pairs **hardware-decoupled C++17 embedded firmware** with two interchangeable control-plane backends: a **self-hosted Companion Web App** and a **multi-tenant Cloudflare Workers Cloud**.

---

## 1. System Overview & Deployment Topologies

All three tiers share a single JSON/HTTP contract ([api-contract.md](api-contract.md)), allowing the same firmware binary to operate offline on a local network, report to a self-hosted Docker instance, or connect to a serverless edge backend.

```mermaid
flowchart LR
    subgraph Device["Embedded Device (SONOFF S31 / ESP32)"]
        CSE["CSE7766 / Meter IC\n4800 8E1 UART"] --> CORE["C++17 Core Engine\nPump FSM & Energy"]
        CORE --> RELAY["Relay Actuator\nGPIO12"]
        CORE --> LOCAL["Local Web UI & MQTT\nPROGMEM Gzipped HTML"]
    end

    subgraph SelfHosted["Self-Hosted Companion Web App (webapp/)"]
        HONO["Hono API Server\nNode.js + TypeScript"] --> SQLITE[("SQLite WAL\nDrizzle ORM")]
        REACT["React + Vite + Recharts\nDashboard"] --> HONO
        HONO --> NOTIFY_W["Webhooks / SMTP"]
    end

    subgraph EdgeCloud["Multi-Tenant Edge Cloud (cloud/)"]
        WORKER["Cloudflare Worker\nHono + 1-min Cron"] --> D1[("Cloudflare D1\nSQLite at Edge")]
        PORTAL["Portal SPA + PWA"] --> WORKER
        WORKER --> PUSH["RFC 8291/8292 Web Push\nResend Email / Twilio SMS"]
    end

    CORE -- "HTTP/HTTPS Telemetry\n+ Inline Command ACKs" --> HONO
    CORE -- "HTTPS Telemetry\n+ Inline Command ACKs" --> WORKER
    HONO -- "Pull OTA .bin\n(MD5 + SHA-256)" --> CORE
```

---

## 2. Firmware Architecture (`firmware/`)

### 2.1 Unidirectional Dependency Model

The firmware enforces strict compile-time separation between portable domain logic and vendor SDKs. `src/core/`, `src/hal/`, and `src/drivers/` contain **zero** Arduino or ESP SDK headers and compile natively on a host desktop via `[env:native]` (`pio test -e native`).

```text
src/core/  ──▶  src/hal/ (9 pure virtual C++17 interfaces)
                    ▲
        ┌───────────┴───────────┐
src/drivers/              src/platforms/
  (CSE7766, Stub, ...)      (esp8266, esp32, native)
                    ▲
              src/boards/ (BSP pinout + static BoardContext wiring)
```

### 2.2 Hardware Abstraction Layer (`src/hal/`)

| Interface | Responsibility |
| :--- | :--- |
| `IPlatform` | Monotonic `millis()`/`micros()`, SNTP + local date keys, hardware watchdog, reset reason, RTC retention RAM (`RtcBootState`), heap telemetry, reboot |
| `IPowerMeter` | Voltage, current, active/apparent power, power factor, `uint64_t` incremental micro-watt-hours (`delta_uwh`), runtime calibration multipliers |
| `IActuator` | Relay GPIO control (respecting `-DINITIAL_USB_FLASH_MODE=1` bench safety override) |
| `IInput` | Debounced physical button emitting `ShortPress`, `Hold3s`, and `Hold10s` events |
| `IIndicator` | Non-blocking status LED pattern scheduler |
| `IStorage` | Power-loss-safe atomic key-value store (`writeTextAtomic`) and bounded FIFO ring queue |
| `INetwork` | Non-blocking station reconnect with exponential backoff, captive setup/rescue AP, local HTTP server, single-flight `httpRequest()` |
| `IOta` | Push stream writer (`beginPush`/`writePushChunk`/`endPush`) and Pull URL fetcher (`pullFromUrl`) with MD5/SHA-256 verification |
| `ILogger` | 4 KB circular RAM ring buffer and optional UDP log sink (avoids colliding with UART-attached meter ICs) |

### 2.3 Core Domain Modules (`src/core/`)

- **`AppController`** (`app_controller.*`): Top-level coordinator orchestrating boot policy, Safe Mode checks, meter polling, button handling, and network sync ticks.
- **`PumpController`** (`pump_controller.*`): Debounced pump run-cycle state machine, max-runtime auto-shutoff, auto-cooldown, sustained overcurrent lockout, and dry-run detection.
- **`EnergyMeter`** (`energy_meter.*`): Accumulates 64-bit `uint64_t` micro-watt-hours (`> 5,000 kWh` headroom without float drift), tracks daily/monthly rollovers, and persists counters with flash-wear protection.
- **`SessionLogger`** (`session_logger.*`): Records completed appliance run sessions into a bounded 500-session FIFO ring buffer in flash when offline.
- **`TelemetrySync`** (`telemetry_sync.*`): Drives adaptive telemetry cadence (`5s` while `RUNNING`, `60s` while idle, immediate on state transitions), processes inline piggybacked commands (max 4 per response), and flushes queued sessions with exponential backoff.
- **`SafeMode`** (`safe_mode.*`): Evaluates RTC retention counters across resets to trip into Safe Mode after 3 consecutive abnormal boots within 30 seconds.
- **`ConfigCodec`** (`config_codec.*`) & **`ScratchBuffers`** (`scratch_buffers.h`): Deterministic JSON serialization/deserialization using static buffers and `ArduinoJson` without `String` heap churn.

### 2.4 Pump Protection State Machine

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> STARTING_DEBOUNCE : power_w >= start_threshold_w
    STARTING_DEBOUNCE --> IDLE : power_w < start_threshold_w
    STARTING_DEBOUNCE --> RUNNING : elapsed >= start_debounce_ms
    RUNNING --> STOPPING_DEBOUNCE : power_w < stop_threshold_w
    STOPPING_DEBOUNCE --> RUNNING : power_w >= stop_threshold_w
    STOPPING_DEBOUNCE --> IDLE : elapsed >= stop_debounce_ms
    RUNNING --> LOCKOUT_AUTO_SHUTOFF : run_sec >= max_run_minutes
    RUNNING --> LOCKOUT_OVERCURRENT : current_a >= max_amps for overcurrent_ms
    LOCKOUT_AUTO_SHUTOFF --> IDLE : 3s button / RESET_LOCKOUT / cooldown_minutes
    LOCKOUT_OVERCURRENT --> IDLE : 3s button / RESET_LOCKOUT
    IDLE --> SAFE_MODE : 3 abnormal resets in 30s
    SAFE_MODE --> [*] : OTA recovery / manual reboot
```

### 2.5 ESP8266 Low-RAM & Reliability Engineering

Operating TLS, HTTP, LittleFS, and real-time UART metering within the ESP8266's ~80 KB DRAM requires deliberate systems constraints:
- **Compiler & Runtime Diet:** Built with `-fno-exceptions -fno-rtti`, `-DVTABLES_IN_FLASH`, and `-DPIO_FRAMEWORK_ARDUINO_LWIP2_LOW_MEMORY`.
- **Static Allocation & Lazy State:** Core structs use static `BoardContext` wiring and shared `ScratchBuffers`; MQTT state is lazily initialized to reclaim ~2.4 KB of static DRAM when unused.
- **Compact TLS & Single-Flight HTTP:** `BearSSL` uses `setBufferSizes(1024, 512)`. Outbound HTTP(S) requests (telemetry, session flush, alerts, OTA) are strictly serialized one at a time.
- **UART0 Isolation:** On SONOFF S31, `UART0` (`GPIO1`/`GPIO3`) is exclusively dedicated to the CSE7766 metering IC at `4800 8E1` with zero `Serial` debug prints.
- **Monotonic Timekeeping & NTP Backfill:** Run `duration_sec` is always measured via monotonic `millis()`. If SNTP completes mid-run, the firmware backfills `start_epoch = end_epoch - round(duration_sec)`.
- **Crash-Loop Safe Mode & Bench Protection:** `-DINITIAL_USB_FLASH_MODE=1` forces the relay OFF at boot during 3.3 V USB-TTL bench flashing to prevent brownouts. In production, 3 consecutive abnormal resets within 30s boot into Safe Mode (`PumpNode-Rescue-<last4mac>`), holding the relay OFF and exposing only `/update` and `/api/logs`.
- **Verified Pull OTA:** Remote firmware updates verify both MD5 and streaming BearSSL SHA-256 checksums before committing the flash slot.

---

## 3. Self-Hosted Companion Web App (`webapp/`)

Designed for local LAN or private VPS deployments via Docker Compose:
- **Backend (`webapp/backend/`):** TypeScript + Hono API server backed by **SQLite WAL** (`better-sqlite3` + Drizzle ORM).
- **Frontend (`webapp/frontend/`):** React + Vite + Tailwind CSS + Recharts dashboard with light/dark themes, interactive run-history charts, cost analytics (flat & TOU rates), motor wear drift detection, and firmware release management.
- **Key Subsystems:**
  - **Authentication & Security:** Per-device SHA-256 hashed Bearer API keys (`devices.api_key_hash`), JWT HttpOnly dashboard sessions, login rate limiting, and fail-closed startup validation in `NODE_ENV=production`.
  - **Zero-Touch Onboarding:** LAN auto-discovery (`lanDiscovery.ts`) and 6-digit claim-code pairing (`/api/v1/pair/claim`).
  - **Background Services:** Daily/monthly energy rollups (`rollups.ts`), offline device watchdog (`offlineMonitor.ts`), pump health heuristics (`pumpHealth.ts`), scheduled reports (`reportScheduler.ts`), and webhook/SMTP notifications (`notifier.ts`).

---

## 4. Multi-Tenant Serverless Cloud (`cloud/`)

Designed for edge-hosted multi-tenant monitoring with zero VM maintenance:
- **Runtime:** Cloudflare Workers (Hono) + **Cloudflare D1** (edge SQLite) + 1-minute **Cron Trigger** (`* * * * *`).
- **Low-Write-Amplification Heartbeats:** Incoming telemetry updates a single `devices` row in-place (`last_seen`, live electrical readings, online status) rather than appending raw time-series rows on every 5-second tick.
- **Multi-Tenant Isolation:** Every plug, session, alert, command, pairing code, and push subscription is strictly scoped by `owner_id` (`accounts` table).
- **Smart Watchdog Insights (`insights.ts` & `watchdog.ts`):** Evaluates appliance-specific heuristics (silent compressor, short-cycling, offline GFCI trip) and dispatches alerts to primary and backup/plumber contacts.
- **Zero-Dependency Web Push (`webpush.ts`):** Implements **RFC 8291 (`aes128gcm`)** payload encryption and **RFC 8292 (VAPID ES256)** signing using pure Web Crypto APIs with zero Node.js built-ins, alongside Resend email and Twilio SMS relays (`notifier.ts`).

---

## 5. Security Model

- **Device Authentication:** Every device request carries `Authorization: Bearer <DEVICE_API_KEY>`. Keys are generated per plug during pairing and stored only as SHA-256 hashes server-side.
- **Configurable Transport Security:** Firmware supports `PLAIN_HTTP` (for trusted LANs), `HTTPS_CA_CERT`, `HTTPS_FINGERPRINT`, and explicit opt-in `HTTPS_INSECURE`.
- **Fail-Closed Secrets:**
  - `webapp/` refuses to start in production if `JWT_SECRET` (`>= 32` chars) or `ADMIN_PASSWORD` (`>= 10` chars) are left at defaults.
  - `cloud/` fails closed if `SESSION_SECRET` is missing when signing/verifying HttpOnly HMAC session cookies.
- **Secret Hygiene:** All production secrets are injected at runtime via `.env` (self-hosted) or `wrangler secret put` (Cloudflare Workers) and excluded from version control.

---

## 6. Testing & Verification Strategy

| Tier | Command | Scope & What It Verifies |
| :--- | :--- | :--- |
| **Firmware (Native)** | `cd firmware && pio test -e native` | Unity host tests for CSE7766 24-byte frame decoding, checksum resync, `0xF2` zero-load handling, 16-bit CF wraparound, 64-bit energy accumulation, pump FSM debounce/lockouts, 500-session ring buffer, and 3-crash Safe Mode. |
| **Firmware (Targets)** | `cd firmware && pio run` | Cross-compiles `sonoff_s31_ota`, `sonoff_s31_usb_init`, and `esp32_template` to verify HAL/BSP decoupling across MCUs. |
| **Cloud Backend** | `cd cloud && npm run typecheck && npm test` | Runs against an in-memory D1 mock (`mockD1.ts`) covering multi-tenant isolation, pairing claim flow, watchdog offline alerts, Web Push encryption/VAPID signing, and fail-closed auth. |
| **WebApp Backend** | `cd webapp/backend && npm test` | End-to-end API integration tests (`api.test.ts`) covering device telemetry, command queuing/ACKs, rollups, and dashboard auth. |
