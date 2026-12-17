# Smart Pump Cloud — Cloudflare Workers Backend

Multi-tenant **Cloudflare Workers + D1 + Cron Trigger** backend for SmartPowerMonitor, providing edge-hosted device telemetry, dead-plug watchdog monitoring, and real-time alert delivery with zero VMs to manage.

### Architectural Highlights
- **1-Minute Edge Watchdog:** A Cloudflare Cron Trigger (`* * * * *`) evaluates device heartbeat freshness, short-cycling, and appliance-specific heuristics across all accounts.
- **Low-Write-Amplification D1 Design:** Heartbeats update a single `devices` row in-place (`last_seen`, live watts/volts, online status) rather than appending raw time-series rows on every 5-second tick.
- **Contract-Compatible:** Implements the same `/api/v1/pair/claim`, `/api/v1/devices/:id/telemetry`, `/sessions`, `/alerts`, and `/commands/:cmdId/ack` contract ([docs/api-contract.md](../docs/api-contract.md)) as the self-hosted `webapp/` backend.
- **Multi-Tenant Isolation:** Every plug, session, alert, command, pairing code, and push subscription is strictly scoped by `owner_id` (`accounts` table).
- **Zero-Dependency Web Push:** Pure Web Crypto implementation of RFC 8291 (`aes128gcm`) and RFC 8292 (VAPID ES256) in `src/webpush.ts`, alongside Resend email and Twilio SMS relays.

---

## Deploying to Cloudflare

```bash
cd cloud
npm install
npx wrangler login

# 1. Create the D1 database and paste the returned database_id into wrangler.toml
npx wrangler d1 create smart-pump-cloud

# 2. Run schema migrations on your Cloudflare D1 database
npm run db:migrate:remote

# 3. Generate Web Push VAPID keys (RFC 8292)
node scripts/gen-vapid.mjs

# 4. Configure mandatory & optional secrets (never stored in git)
# SESSION_SECRET (32+ random bytes) is REQUIRED for HttpOnly HMAC session cookies (fails closed if missing).
npx wrangler secret put SESSION_SECRET
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT     # e.g. "mailto:alerts@yourdomain.com"
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put RESEND_FROM       # e.g. "Smart Pump Alerts <alerts@yourdomain.com>"
# Optional Twilio SMS alerts:
# npx wrangler secret put TWILIO_ACCOUNT_SID
# npx wrangler secret put TWILIO_AUTH_TOKEN
# npx wrangler secret put TWILIO_FROM

# 5. Deploy Worker + 1-Minute Dead-Plug Cron Watchdog
npm run deploy
```

Open your deployed `https://smart-pump-cloud.<your-subdomain>.workers.dev` URL:
1. Create an account (Email + Password + Timezone).
2. Click **Pair Plug** to generate a 6-digit code.
3. On your plug (`http://<device-ip>` → **Settings → Connect to Web App / Cloud**), enter that 6-digit code and your Worker URL.

*(Note: verify HTTPS from ESP8266 BearSSL on your local plug first. If Cloudflare's edge TLS handshake hits ESP8266 heap limits under load, target the `esp32_template` / ESP32-C3 build.)*

---

## Run Local Tests

```bash
cd cloud
npm run typecheck
npm test
```

---

## Scale-Up Bindings (`wrangler.toml`)

| Capability | Binding in `wrangler.toml` |
| :--- | :--- |
| **Dedicated React Portal** | `[assets]` — Serve a React frontend aligned to Cloud's `snake_case` `/api/v1/portal/*` contract |
| **Fleet Wireless OTA** | `[[r2_buckets]]` (`OTA_BUCKET`) — Host signed `.bin` releases for `/api/v1/ota/releases/:id/download` |
| **High-Volume Time-Series** | `[[analytics_engine_datasets]]` (`TELEMETRY_AE`) — Write per-minute readings with zero D1 write amplification |
| **Burst Alert Fan-Out** | `[[queues.producers]]` (`ALERT_QUEUE`) — Async retry queue for high-volume email/SMS/push delivery |
