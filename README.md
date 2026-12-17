# SmartPowerMonitor

End-to-end IoT monitoring and autonomous protection platform for critical AC appliances (sump pumps, well pumps, deep freezers, and heat tape). The monorepo combines **hardware-decoupled C++17 embedded firmware** (first target: **SONOFF S31** ESP8266 + CSE7766, portable to ESP32) with two interchangeable backends: a **self-hosted Companion Web App** (Hono + SQLite WAL + React) and a **multi-tenant Cloudflare Workers Cloud** (D1 + Cron Watchdog + Web Push).

---

## Engineering Highlights

- **Hardware-Decoupled C++17 & Host-Native Testing:** `firmware/src/core/`, `src/hal/`, and `src/drivers/` compile with zero Arduino/ESP SDK headers under `[env:native]` (`pio test -e native`), enabling deterministic Unity unit tests for UART frame parsing, 64-bit energy accumulation, and pump protection state machines on a desktop host.
- **ESP8266 Low-RAM & Fail-Safe Resilience:** Engineered for ~80 KB DRAM using `-fno-exceptions -fno-rtti`, `VTABLES_IN_FLASH`, static scratch buffers, compact BearSSL (`1024/512`), single-flight HTTP serialization, 500-session flash FIFO ring buffering, 3-crash RTC Safe Mode rescue AP, and MD5 + streaming SHA-256 Pull OTA.
- **Dual Control-Plane Backends:** A single [API Contract](docs/api-contract.md) powers both a Dockerized LAN-first Companion Web App (`webapp/`) and a serverless multi-tenant Cloudflare Workers + D1 Watchdog (`cloud/`) with 1-minute dead-plug detection.
- **Zero-Dependency Web Push (RFC 8291 / 8292):** Pure Web Crypto implementation of `aes128gcm` payload encryption and ES256 VAPID signing in `cloud/src/webpush.ts`, alongside Resend email, Twilio SMS, and webhook/SMTP alerting.

---

## Architecture Overview

See [docs/architecture.md](docs/architecture.md) for the full technical architecture, pump protection state machine, ESP8266 memory design, and security model.

```mermaid
flowchart LR
    DEV["SONOFF S31 / ESP32\nC++17 Core + 9 HALs"] -- "HTTP/HTTPS Telemetry\n+ Inline Command ACKs" --> WEBAPP["Self-Hosted Web App\nHono + SQLite WAL + React"]
    DEV -- "HTTPS Telemetry\n+ Inline Command ACKs" --> CLOUD["Cloudflare Workers Cloud\nD1 + 1-min Cron + Web Push"]
    DEV -. "Offline Fallback" .-> LOCAL["Local PROGMEM Web UI\n& MQTT"]
```

---

## Repository Layout

```text
├── cloud/                     # Multi-tenant Cloudflare Workers + D1 Watchdog & Web Push Portal
├── docs/
│   ├── architecture.md        # System architecture, FSMs, ESP8266 memory & security model
│   ├── api-contract.md        # Single source of truth for Device <-> Backend JSON API
│   └── porting-guide.md       # 3-step guide to add a new metering IC, MCU, or board
├── firmware/
│   ├── platformio.ini         # Envs: sonoff_s31_usb_init, sonoff_s31_ota, esp32_template, native
│   ├── src/
│   │   ├── core/              # 100% portable C++17 (zero Arduino/ESP SDK headers)
│   │   ├── hal/               # 9 pure virtual HAL interfaces
│   │   ├── drivers/           # Reusable meter drivers (CSE7766 24-byte UART + stub template)
│   │   ├── platforms/         # MCU HALs: esp8266/, esp32/ template, native/ mocks
│   │   ├── boards/            # Board Support Packages (sonoff_s31/, esp32_template/)
│   │   └── web_ui/            # Gzipped PROGMEM local fallback dashboard & Safe Mode rescue UI
│   └── test/                  # Native host Unity unit tests
└── webapp/
    ├── backend/               # TypeScript Hono API + Drizzle/SQLite WAL + Alert Webhooks + OTA host
    ├── frontend/              # React + Vite + Tailwind + Recharts dashboard
    ├── Dockerfile
    ├── docker-compose.yml
    └── .env.example
```

---

## Documentation

- [Technical & System Architecture](docs/architecture.md) — System topologies, 9-interface HAL, pump state machine, ESP8266 RAM/flash engineering, and security model.
- [Device ↔ Backend API Contract](docs/api-contract.md) — Canonical endpoints, enumerations, timekeeping/backfill rules, and inline command/ACK protocol.
- [Hardware Porting Guide](docs/porting-guide.md) — Step-by-step instructions to add a new metering IC, MCU family, or Board Support Package without touching `src/core/`.
- [Cloudflare Workers Backend Guide](cloud/README.md) — Deployment, D1 migrations, VAPID Web Push setup, and local test suite.

---

## Quick Start & Testing

### 1. Firmware (Native Unit Tests & Cross-Compilation)

```bash
cd firmware

# Run host-native Unity test suite (zero hardware required)
pio test -e native

# Build production OTA image (sonoff_s31_ota) and ESP32 reference target
pio run
pio run -e esp32_template
```

*(On Windows without MinGW `g++` on PATH, install WinLibs MinGW-w64 or run `pio test -e native` inside WSL.)*

### 2. Companion Web App (`webapp/`)

**Docker Compose (Recommended for Self-Hosting):**

```bash
cd webapp
cp .env.example .env
# Edit .env: set PUBLIC_BASE_URL, JWT_SECRET (>=32 chars), and ADMIN_PASSWORD (>=10 chars)
docker compose up -d --build
```

Open `http://<host>:3000` and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

**Local Development & Tests:**

```bash
# Terminal 1 — Backend API (port 3000)
cd webapp/backend
npm install
npm test
npm run dev

# Terminal 2 — React Dashboard (port 5173, proxied to :3000)
cd webapp/frontend
npm install
npm run dev
```

### 3. Serverless Cloud Backend (`cloud/`)

```bash
cd cloud
npm install
npm run typecheck
npm test
```

See [cloud/README.md](cloud/README.md) for Cloudflare D1 setup, VAPID Web Push key generation, and deployment.

---

## SONOFF S31 Bench Flash & Enclosure Workflow

> **Safety Warning:** Disconnect AC mains completely before opening the SONOFF S31 enclosure or attaching a 3.3 V USB-to-TTL adapter.

1. **Initial USB-to-TTL Flash (`sonoff_s31_usb_init`):** Hold `GPIO0` while powering from a 3.3 V USB-to-TTL adapter and run `cd firmware && pio run -e sonoff_s31_usb_init -t upload`. This build sets `-DINITIAL_USB_FLASH_MODE=1`, forcing the relay (`GPIO12`) OFF at boot to protect 3.3 V adapters from brownout. `UART0` (`GPIO1`/`GPIO3`) is strictly reserved for the CSE7766 at `4800 8E1`.
2. **Seal Enclosure & Provision:** Reassemble the enclosure, plug into AC power, connect to Captive AP `PumpNode-Setup-<last4mac>` (`http://192.168.4.1/`), and enter Wi-Fi credentials plus either a 6-digit pairing code or manual server URL + API key.
3. **Upgrade to Production OTA (`sonoff_s31_ota`):** Build `pio run -e sonoff_s31_ota` and upload `firmware/.pio/build/sonoff_s31_ota/firmware.bin` via local `POST /update` or Remote Pull OTA from the Companion Web App.
4. **Enclosure-Free Recovery:** Hold the button **3s** to clear lockouts or toggle the relay; hold **10s** to re-open the Setup/OTA AP; 3 consecutive abnormal resets within 30s automatically enter Safe Mode (`PumpNode-Rescue-<last4mac>`).
