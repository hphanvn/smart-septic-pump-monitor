#include "esp8266_network.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <ESP8266HTTPClient.h>
#include <ESP8266WiFi.h>
#include <WiFiClientSecureBearSSL.h>
#include <WiFiUdp.h>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>

#include "../../core/scratch_buffers.h"
#include "../../web_ui/web_ui_assets.h"

namespace spm::esp8266 {

namespace {
constexpr const char* kTag = "NET";
constexpr uint32_t kMinBackoffMs = 15000;             // 15s initial STA reconnect retry
constexpr uint32_t kMaxBackoffMs = 60000;             // 60s max STA reconnect retry
constexpr uint8_t kHardResetEveryAttempts = 4;        // Full WIFI_OFF -> WIFI_STA cycle every 4 failed attempts
constexpr uint32_t kApAutoCloseAfterStaMs = 180000;   // Auto-close Setup AP after 3 min of stable STA
constexpr uint32_t kBadRssiResetMs = 30000;           // 30s continuous invalid RSSI (>=0) => zombie link
constexpr uint32_t kKeepaliveIntervalMs = 60000;      // 60s lightweight gateway UDP keepalive
constexpr uint8_t kKeepaliveFailThreshold = 5;        // 5 consecutive failed keepalives => zombie link
constexpr uint8_t kZombieHttpFailMinCount = 10;       // >=10 consecutive outbound transport errors...
constexpr uint32_t kZombieHttpFailWindowMs = 600000;  // ...sustained over >=10 minutes
constexpr uint32_t kLocalActivityGraceMs = 300000;    // Avoid cycling Wi-Fi during active LAN UI session
constexpr uint32_t kForceRecoveryCooldownMs = 600000; // Max one forced radio recovery per 10 minutes

bool eqCaseInsensitivePrefix(const char* s, const char* prefix) {
    if (!s || !prefix) return false;
    while (*prefix != '\0') {
        if (*s == '\0') return false;
        if (std::tolower(static_cast<unsigned char>(*s)) !=
            std::tolower(static_cast<unsigned char>(*prefix))) {
            return false;
        }
        ++s;
        ++prefix;
    }
    return true;
}

bool parseUrlHostPort(const char* url, char* host_out, size_t host_cap, uint16_t& port_out) {
    if (!url || !host_out || host_cap == 0) return false;
    const char* p = nullptr;
    uint16_t default_port = 80;
    if (std::strncmp(url, "https://", 8) == 0) {
        p = url + 8;
        default_port = 443;
    } else if (std::strncmp(url, "http://", 7) == 0) {
        p = url + 7;
        default_port = 80;
    } else {
        return false;
    }
    const char* slash = std::strchr(p, '/');
    const char* end = slash ? slash : (p + std::strlen(p));
    const char* colon = nullptr;
    for (const char* q = p; q < end; ++q) {
        if (*q == ':') colon = q;
    }
    const size_t hlen = static_cast<size_t>((colon ? colon : end) - p);
    if (hlen == 0 || hlen >= host_cap) return false;
    std::memcpy(host_out, p, hlen);
    host_out[hlen] = '\0';
    port_out = default_port;
    if (colon && colon + 1 < end) {
        const long parsed = std::strtol(colon + 1, nullptr, 10);
        if (parsed > 0 && parsed <= 65535) {
            port_out = static_cast<uint16_t>(parsed);
        }
    }
    return true;
}
}  // namespace

Esp8266Network::Esp8266Network(ILogger& logger, IStorage& storage)
    : logger_(logger), storage_(storage), mqtt_(logger) {}

void Esp8266Network::applyRadioTuning() {
    // Mains-powered device: disable Wi-Fi modem sleep so router ARP/beacons are never missed,
    // maximize TX power (+20.5 dBm), and use 802.11g (b/g) PHY for stability on modern routers.
    // Must be called AFTER WiFi.mode(...) because ESP8266 SDK resets radio settings on mode changes.
    WiFi.setSleepMode(WIFI_NONE_SLEEP);
    WiFi.setOutputPower(20.5f);
    WiFi.setPhyMode(WIFI_PHY_MODE_11G);
    WiFi.setAutoReconnect(true);
    if (hostname_[0] != '\0') {
        WiFi.hostname(hostname_);
    }
}

bool Esp8266Network::begin(const char* hostname, const char* ssid, const char* password) {
    if (hostname && hostname[0] != '\0') {
        copyStr(hostname_, sizeof(hostname_), hostname);
    }
    copyStr(ssid_, sizeof(ssid_), ssid);
    copyStr(password_, sizeof(password_), password);

    WiFi.persistent(false);  // Avoid unnecessary SDK flash writes on every WiFi.begin()!
    backoff_ms_ = kMinBackoffMs;
    failed_connect_attempts_ = 0;

    if (ssid_[0] != '\0') {
        WiFi.mode(ap_active_ ? WIFI_AP_STA : WIFI_STA);
        applyRadioTuning();
        beginStaAttempt(::millis(), /*hard_reset=*/false, /*disconnect_first=*/false);
    } else {
        WiFi.mode(ap_active_ ? WIFI_AP : WIFI_OFF);
        if (ap_active_) {
            applyRadioTuning();
        }
        state_ = ap_active_ ? (ap_rescue_mode_ ? NetworkState::ApRescue
                                               : NetworkState::ApProvisioning)
                            : NetworkState::Disconnected;
    }
    return true;
}

void Esp8266Network::setCredentials(const char* ssid, const char* password) {
    copyStr(ssid_, sizeof(ssid_), ssid);
    copyStr(password_, sizeof(password_), password);
    backoff_ms_ = kMinBackoffMs;
    failed_connect_attempts_ = 0;
    if (ssid_[0] != '\0') {
        WiFi.mode(ap_active_ ? WIFI_AP_STA : WIFI_STA);
        applyRadioTuning();
        beginStaAttempt(::millis(), /*hard_reset=*/false, /*disconnect_first=*/true);
    }
}

void Esp8266Network::beginStaAttempt(uint32_t now_ms, bool hard_reset, bool disconnect_first) {
    if (ssid_[0] == '\0') {
        return;
    }
    last_connect_attempt_ms_ = now_ms;
    state_ = ap_active_ ? (ap_rescue_mode_ ? NetworkState::ApRescue
                                           : NetworkState::ApProvisioning)
                        : NetworkState::Connecting;

    if (hard_reset && !ap_active_) {
        SPM_LOGW(&logger_, kTag, "Wi-Fi full radio reset (attempt=%u, ssid='%s')",
                 static_cast<unsigned>(failed_connect_attempts_), ssid_);
        WiFi.disconnect(false);
        WiFi.mode(WIFI_OFF);
        ESP.wdtFeed();
        ::delay(100);
        ESP.wdtFeed();
        WiFi.mode(WIFI_STA);
        applyRadioTuning();
    } else {
        if (disconnect_first) {
            // Clear stale STA association/channel state without erasing config or stopping SoftAP.
            WiFi.disconnect(false);
        }
        applyRadioTuning();
        SPM_LOGI(&logger_, kTag, "Connecting Wi-Fi STA ssid='%s' (attempt=%u, backoff=%lus)",
                 ssid_,
                 static_cast<unsigned>(failed_connect_attempts_),
                 static_cast<unsigned long>(backoff_ms_ / 1000u));
    }

    WiFi.begin(ssid_, password_);
}

void Esp8266Network::forceStaRecovery(uint32_t now_ms, const char* reason) {
    if (ssid_[0] == '\0' || http_busy_) {
        return;
    }
    if (has_forced_recovery_ &&
        static_cast<uint32_t>(now_ms - last_forced_recovery_ms_) < kForceRecoveryCooldownMs) {
        return;
    }

    has_forced_recovery_ = true;
    last_forced_recovery_ms_ = now_ms;
    bad_rssi_active_ = false;
    http_fail_active_ = false;
    consecutive_http_failures_ = 0;
    keepalive_failures_ = 0;
    was_connected_ = false;
    backoff_ms_ = kMinBackoffMs;
    failed_connect_attempts_ = 1;

    SPM_LOGW(&logger_, kTag, "Forcing Wi-Fi STA recovery (%s); relay untouched",
             reason ? reason : "watchdog");
    beginStaAttempt(now_ms, /*hard_reset=*/!ap_active_, /*disconnect_first=*/true);
}

bool Esp8266Network::sendGatewayKeepalive() {
    const IPAddress gw = WiFi.gatewayIP();
    if (gw == IPAddress(0, 0, 0, 0)) {
        // Routerless/isolated LAN without gateway: do not treat as failure.
        return true;
    }
    // Single 1-byte UDP packet to RFC 863 Discard port on local gateway refreshes
    // the router's 802.11 idle-station timer and ARP table without blocking.
    WiFiUDP udp;
    if (udp.beginPacket(gw, 9) != 1) {
        return false;
    }
    udp.write(static_cast<uint8_t>(0));
    return udp.endPacket() == 1;
}

void Esp8266Network::noteLocalHttpActivity() {
    has_local_http_activity_ = true;
    last_local_http_ms_ = ::millis();
}

void Esp8266Network::poll(uint32_t now_ms) {
    bool connected = isConnected();

    if (connected) {
        if (!was_connected_) {
            was_connected_ = true;
            connected_since_ms_ = now_ms;
            last_keepalive_ms_ = now_ms;
            backoff_ms_ = kMinBackoffMs;
            failed_connect_attempts_ = 0;
            bad_rssi_active_ = false;
            http_fail_active_ = false;
            consecutive_http_failures_ = 0;
            keepalive_failures_ = 0;
            WiFi.setSleepMode(WIFI_NONE_SLEEP);
            char ip[24];
            getIpAddress(ip, sizeof(ip));
            SPM_LOGI(&logger_, kTag, "Wi-Fi connected IP=%s RSSI=%d dBm", ip,
                     static_cast<int>(rssiDbm()));
        }
        state_ = NetworkState::Connected;

        // Auto-stop Setup Fallback AP once STA has stayed stable (never in Rescue Safe Mode),
        // returning radio to pure WIFI_STA for best sensitivity and range.
        if (ap_active_ && !ap_rescue_mode_ &&
            static_cast<uint32_t>(now_ms - connected_since_ms_) >= kApAutoCloseAfterStaMs &&
            static_cast<uint32_t>(now_ms - ap_started_ms_) >= kApAutoCloseAfterStaMs) {
            SPM_LOGI(&logger_, kTag, "STA stable for 3m; auto-closing Setup AP");
            stopFallbackAp();
        }

        // Zombie-link check 1: ESP8266 SDK returns RSSI=+31 (or >=0) on silently dropped links.
        const int32_t rssi = WiFi.RSSI();
        if (rssi >= 0 || rssi < -110) {
            if (!bad_rssi_active_) {
                bad_rssi_active_ = true;
                bad_rssi_since_ms_ = now_ms;
            } else if (static_cast<uint32_t>(now_ms - bad_rssi_since_ms_) >= kBadRssiResetMs) {
                forceStaRecovery(now_ms, "invalid RSSI for 30s");
                connected = false;
            }
        } else {
            bad_rssi_active_ = false;
        }

        // Zombie-link check 2: Periodic 60s gateway UDP keepalive prevents router ARP/idle expiry.
        if (connected && !http_busy_ &&
            static_cast<uint32_t>(now_ms - last_keepalive_ms_) >= kKeepaliveIntervalMs) {
            last_keepalive_ms_ = now_ms;
            if (sendGatewayKeepalive()) {
                keepalive_failures_ = 0;
            } else {
                if (keepalive_failures_ < 255) {
                    ++keepalive_failures_;
                }
                if (keepalive_failures_ >= kKeepaliveFailThreshold) {
                    forceStaRecovery(now_ms, "gateway keepalive failed");
                    connected = false;
                }
            }
        }

        // Zombie-link check 3: Sustained outbound HTTP transport failures over >= 10 minutes
        // only when corroborated by keepalive failure or weak/invalid RSSI.
        if (connected && http_fail_active_ &&
            (keepalive_failures_ > 0 || bad_rssi_active_ || rssi < -88) &&
            consecutive_http_failures_ >= kZombieHttpFailMinCount &&
            static_cast<uint32_t>(now_ms - first_http_fail_ms_) >= kZombieHttpFailWindowMs) {
            const bool recent_lan =
                has_local_http_activity_ &&
                static_cast<uint32_t>(now_ms - last_local_http_ms_) < kLocalActivityGraceMs;
            if (!recent_lan) {
                forceStaRecovery(now_ms, "sustained outbound HTTP failures");
                connected = false;
            }
        }
    } else {
        if (was_connected_) {
            was_connected_ = false;
            bad_rssi_active_ = false;
            backoff_ms_ = kMinBackoffMs;
            failed_connect_attempts_ = 0;
            last_connect_attempt_ms_ = now_ms;
            SPM_LOGW(&logger_, kTag, "Wi-Fi lost (status=%d); scheduling non-blocking reconnect",
                     static_cast<int>(WiFi.status()));
        }
        if (ap_active_) {
            state_ = ap_rescue_mode_ ? NetworkState::ApRescue : NetworkState::ApProvisioning;
        } else if (ssid_[0] != '\0') {
            state_ = NetworkState::Connecting;
        } else {
            state_ = NetworkState::Disconnected;
        }

        // Exponential backoff reconnect — never blocks and never reboots MCU.
        if (ssid_[0] != '\0' &&
            static_cast<uint32_t>(now_ms - last_connect_attempt_ms_) >= backoff_ms_) {
            if (failed_connect_attempts_ < 255) {
                ++failed_connect_attempts_;
            } else {
                failed_connect_attempts_ = 1;
            }
            const bool do_hard_reset = (failed_connect_attempts_ % kHardResetEveryAttempts) == 0;
            beginStaAttempt(now_ms, do_hard_reset, /*disconnect_first=*/true);
            backoff_ms_ = (backoff_ms_ * 2u <= kMaxBackoffMs) ? (backoff_ms_ * 2u) : kMaxBackoffMs;
        }
    }

    if (ap_active_) {
        dns_server_.processNextRequest();
    }
    if (server_started_) {
        server_.handleClient();
    }
    if (arduino_ota_active_ && connected) {
        ArduinoOTA.handle();
    }
    mqtt_.poll(now_ms, connected, http_busy_);
}

void Esp8266Network::configureMqtt(const MqttConfig& cfg, IMqttCommandHandler* handler) {
    mqtt_.configure(cfg, handler);
}

bool Esp8266Network::publishMqttState(const char* json_payload) {
    return mqtt_.publishState(json_payload);
}

bool Esp8266Network::isMqttConnected() const {
    return mqtt_.isConnected();
}

bool Esp8266Network::isConnected() const {
    return WiFi.status() == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0);
}

int8_t Esp8266Network::rssiDbm() const {
    if (!isConnected()) {
        return 0;
    }
    const int32_t r = WiFi.RSSI();
    if (r >= 0 || r < -127) {
        return 0;
    }
    return static_cast<int8_t>(r);
}

void Esp8266Network::getIpAddress(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return;
    const IPAddress ip = isConnected() ? WiFi.localIP() : WiFi.softAPIP();
    std::snprintf(out_buf, buf_len, "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
}

bool Esp8266Network::startFallbackAp(const char* ap_ssid, bool rescue_mode) {
    if (ap_ssid && ap_ssid[0] != '\0') {
        copyStr(ap_ssid_, sizeof(ap_ssid_), ap_ssid);
    }
    ap_rescue_mode_ = rescue_mode;
    WiFi.mode(ssid_[0] != '\0' ? WIFI_AP_STA : WIFI_AP);
    applyRadioTuning();

    char ap_pass[limits::kMaxPassLen] = {};
    if (ssid_[0] != '\0' &&
        storage_.readText("config", scratch::ioBuf(), scratch::kIoBufSize)) {
        auto& doc = scratch::jsonDoc();
        doc.clear();
        if (!deserializeJson(doc, scratch::ioBuf())) {
            if (const char* pw = doc["local_admin_password"].as<const char*>()) {
                const size_t pw_len = std::strlen(pw);
                if (pw_len >= 8u && pw_len <= 63u) {
                    copyStr(ap_pass, sizeof(ap_pass), pw);
                }
            }
        }
    }

    const bool ok = (ap_pass[0] != '\0') ? WiFi.softAP(ap_ssid_, ap_pass)
                                         : WiFi.softAP(ap_ssid_);
    if (ok) {
        ap_active_ = true;
        ap_started_ms_ = ::millis();
        dns_server_.setErrorReplyCode(DNSReplyCode::NoError);
        dns_server_.start(53, "*", WiFi.softAPIP());
        state_ = rescue_mode ? NetworkState::ApRescue : NetworkState::ApProvisioning;
        SPM_LOGW(&logger_, kTag, "Fallback AP started: SSID='%s' IP=192.168.4.1 (rescue=%d wpa2=%d)",
                 ap_ssid_, rescue_mode ? 1 : 0, (ap_pass[0] != '\0') ? 1 : 0);
    }
    return ok;
}

void Esp8266Network::stopFallbackAp() {
    if (!ap_active_) return;
    dns_server_.stop();
    WiFi.softAPdisconnect(true);
    ap_active_ = false;
    ap_rescue_mode_ = false;
    WiFi.mode(ssid_[0] != '\0' ? WIFI_STA : WIFI_OFF);
    if (ssid_[0] != '\0') {
        applyRadioTuning();
    }
    SPM_LOGI(&logger_, kTag, "Fallback AP stopped");
}

bool Esp8266Network::checkAuthHeader() const {
    if (handler_ == nullptr) {
        return false;
    }
    const String auth = server_.header("Authorization");
    const String pw = server_.header("X-Local-Password");
    return handler_->checkLocalAuth(auth.length() ? auth.c_str() : nullptr,
                                    pw.length() ? pw.c_str() : nullptr);
}

bool Esp8266Network::checkLocalPostGuard(bool allow_multipart) const {
    const String origin = server_.header("Origin");
    const String host = server_.header("Host");
    if (origin.length() > 0) {
        const char* orig_c = origin.c_str();
        const char* orig_hp = nullptr;
        if (std::strncmp(orig_c, "http://", 7) == 0) {
            orig_hp = orig_c + 7;
        } else if (std::strncmp(orig_c, "https://", 8) == 0) {
            orig_hp = orig_c + 8;
        } else {
            return false;
        }
        const char* slash = std::strchr(orig_hp, '/');
        const size_t orig_len = slash ? static_cast<size_t>(slash - orig_hp) : std::strlen(orig_hp);
        if (host.length() == 0 || orig_len != static_cast<size_t>(host.length())) {
            return false;
        }
        const char* host_c = host.c_str();
        for (size_t i = 0; i < orig_len; ++i) {
            if (std::tolower(static_cast<unsigned char>(orig_hp[i])) !=
                std::tolower(static_cast<unsigned char>(host_c[i]))) {
                return false;
            }
        }
    }

    if (!allow_multipart) {
        const String ct = server_.header("Content-Type");
        if (ct.length() > 0) {
            const char* cts = ct.c_str();
            if (eqCaseInsensitivePrefix(cts, "application/x-www-form-urlencoded") ||
                eqCaseInsensitivePrefix(cts, "multipart/form-data") ||
                eqCaseInsensitivePrefix(cts, "text/plain")) {
                return false;
            }
        }
    }
    return true;
}

void Esp8266Network::sendJson(int code, const char* json) {
    noteLocalHttpActivity();
    server_.sendHeader("Cache-Control", "no-store");
    server_.send(code, "application/json; charset=utf-8", json ? json : "{}");
}

bool Esp8266Network::startLocalServer(ILocalHttpHandler* handler, IOta* ota, bool safe_mode_only) {
    handler_ = handler;
    ota_ = ota;
    safe_mode_only_ = safe_mode_only;

    if (server_started_) {
        server_.stop();
    }

    // ESP8266WebServer Core 3.x automatically collects Authorization and ETag headers;
    // collect browser Origin/Host/Content-Type/Content-Length and custom local auth/MD5 headers.
    server_.collectHeaders("Origin", "Host", "Content-Type", "Content-Length", "X-Local-Password", "X-MD5");
    registerServerRoutes(safe_mode_only);
    server_.begin();
    server_started_ = true;
    SPM_LOGI(&logger_, kTag, "Local HTTP server started (port=80, safe_mode=%d)",
             safe_mode_only ? 1 : 0);
    return true;
}

void Esp8266Network::registerServerRoutes(bool safe_mode_only) {
    // Root dashboard or Safe Mode rescue UI (gzipped PROGMEM, zero RAM copy)
    server_.on("/", HTTP_GET, [this, safe_mode_only]() {
        noteLocalHttpActivity();
        server_.sendHeader("Content-Encoding", "gzip");
        server_.sendHeader("Cache-Control", "no-store");
        if (safe_mode_only) {
            server_.send_P(200, "text/html; charset=utf-8",
                           reinterpret_cast<const char*>(webui::kRescueHtmlGz),
                           webui::kRescueHtmlGzLen);
        } else {
            server_.send_P(200, "text/html; charset=utf-8",
                           reinterpret_cast<const char*>(webui::kDashboardHtmlGz),
                           webui::kDashboardHtmlGzLen);
        }
    });

    // Captive portal probe redirects when Fallback AP is active
    auto captiveRedirect = [this]() {
        server_.sendHeader("Location", "http://192.168.4.1/", true);
        server_.send(302, "text/plain", "");
    };
    server_.on("/generate_204", HTTP_GET, captiveRedirect);
    server_.on("/hotspot-detect.html", HTTP_GET, captiveRedirect);
    server_.on("/fwlink", HTTP_GET, captiveRedirect);
    server_.on("/connecttest.txt", HTTP_GET, captiveRedirect);

    // Status & diagnostics (available in both normal and Safe Mode)
    server_.on("/api/status", HTTP_GET, [this]() {
        if (!handler_) {
            sendJson(500, "{\"error\":\"no handler\"}");
            return;
        }
        resp_buf_[0] = '\0';
        handler_->handleGetStatus(resp_buf_, sizeof(resp_buf_));
        sendJson(200, resp_buf_);
    });

    server_.on("/api/logs", HTTP_GET, [this]() {
        noteLocalHttpActivity();
        if (!checkAuthHeader()) {
            sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
            return;
        }
        if (!handler_) {
            server_.send(500, "text/plain", "no handler");
            return;
        }
        resp_buf_[0] = '\0';
        handler_->handleGetLogs(resp_buf_, sizeof(resp_buf_));
        server_.sendHeader("Cache-Control", "no-store");
        server_.send(200, "text/plain; charset=utf-8", resp_buf_);
    });

    server_.on("/api/config", HTTP_GET, [this]() {
        if (!checkAuthHeader()) {
            sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
            return;
        }
        resp_buf_[0] = '\0';
        handler_->handleGetConfig(resp_buf_, sizeof(resp_buf_));
        sendJson(200, resp_buf_);
    });

    server_.on("/api/config", HTTP_POST, [this]() {
        if (!checkLocalPostGuard(false)) {
            sendJson(403, "{\"ok\":false,\"error\":\"Cross-origin POST rejected\"}");
            return;
        }
        if (!checkAuthHeader()) {
            sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
            return;
        }
        const String& body = server_.arg("plain");
        resp_buf_[0] = '\0';
        const bool ok = handler_->handlePostConfig(body.c_str(), body.length(),
                                                   resp_buf_, sizeof(resp_buf_));
        sendJson(ok ? 200 : 400, resp_buf_);
    });

    server_.on("/api/reboot", HTTP_POST, [this]() {
        if (!checkLocalPostGuard(false)) {
            sendJson(403, "{\"ok\":false,\"error\":\"Cross-origin POST rejected\"}");
            return;
        }
        if (!checkAuthHeader()) {
            sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
            return;
        }
        resp_buf_[0] = '\0';
        const bool ok = handler_->handlePostReboot(resp_buf_, sizeof(resp_buf_));
        sendJson(ok ? 200 : 500, resp_buf_);
    });

    // Normal-mode-only operational routes (disabled during Safe Mode)
    if (!safe_mode_only) {
        server_.on("/api/pair", HTTP_POST, [this]() {
            if (!checkLocalPostGuard(false)) {
                sendJson(403, "{\"ok\":false,\"error\":\"Cross-origin POST rejected\"}");
                return;
            }
            if (!checkAuthHeader()) {
                sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
                return;
            }
            const String& body = server_.arg("plain");
            resp_buf_[0] = '\0';
            const bool ok = handler_->handlePostPair(body.c_str(), body.length(),
                                                     resp_buf_, sizeof(resp_buf_));
            sendJson(ok ? 200 : 400, resp_buf_);
        });

        server_.on("/api/relay", HTTP_POST, [this]() {
            if (!checkLocalPostGuard(false)) {
                sendJson(403, "{\"ok\":false,\"error\":\"Cross-origin POST rejected\"}");
                return;
            }
            if (!checkAuthHeader()) {
                sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
                return;
            }
            const String& body = server_.arg("plain");
            resp_buf_[0] = '\0';
            const bool ok = handler_->handlePostRelay(body.c_str(), body.length(),
                                                      resp_buf_, sizeof(resp_buf_));
            sendJson(ok ? 200 : 400, resp_buf_);
        });

        server_.on("/api/sessions", HTTP_GET, [this]() {
            if (!handler_) {
                sendJson(500, "[]");
                return;
            }
            resp_buf_[0] = '\0';
            handler_->handleGetSessions(resp_buf_, sizeof(resp_buf_));
            sendJson(200, resp_buf_);
        });

        server_.on("/api/energy", HTTP_GET, [this]() {
            noteLocalHttpActivity();
            if (!handler_) {
                sendJson(500, "{\"error\":\"no handler\"}");
                return;
            }
            server_.sendHeader("Cache-Control", "no-store");
            server_.setContentLength(CONTENT_LENGTH_UNKNOWN);
            server_.send(200, "application/json; charset=utf-8", "");
            handler_->handleGetEnergyHistory(
                [](const char* data, size_t len, void* raw) {
                    if (!data || len == 0) return;
                    auto* srv = static_cast<ESP8266WebServer*>(raw);
                    srv->sendContent(data, len);
                },
                &server_);
            server_.sendContent("");
        });
    }

    // Authenticated Push OTA endpoint (available in BOTH normal and Safe Mode!)
    server_.on(
        "/update",
        HTTP_POST,
        [this]() {
            const bool authed = push_ota_authed_;
            push_ota_authed_ = false;
            if (!checkLocalPostGuard(true)) {
                sendJson(403, "{\"ok\":false,\"error\":\"Cross-origin POST rejected\"}");
                return;
            }
            if (!authed) {
                sendJson(401, "{\"ok\":false,\"error\":\"Unauthorized\"}");
                return;
            }
            if (push_ota_failed_) {
                std::snprintf(resp_buf_, sizeof(resp_buf_),
                              "{\"ok\":false,\"error\":\"%s\"}", push_ota_err_);
                sendJson(500, resp_buf_);
                return;
            }
            if (ota_ == nullptr || ota_->state() != OtaState::Succeeded) {
                sendJson(400, "{\"ok\":false,\"error\":\"No verified firmware uploaded\"}");
                return;
            }
            sendJson(200, "{\"ok\":true,\"message\":\"OTA verified; rebooting\"}");
        },
        [this]() {
            HTTPUpload& upload = server_.upload();
            if (upload.status == UPLOAD_FILE_START) {
                push_ota_authed_ = checkLocalPostGuard(true) && checkAuthHeader();
                push_ota_failed_ = false;
                push_ota_err_[0] = '\0';
                if (!push_ota_authed_ || ota_ == nullptr) {
                    push_ota_failed_ = true;
                    copyStr(push_ota_err_, sizeof(push_ota_err_), "Unauthorized or OTA unavailable");
                    return;
                }
                const String cl_hdr = server_.header("Content-Length");
                const size_t max_sketch = (ESP.getFreeSketchSpace() - 0x1000u) & 0xFFFFF000u;
                if (cl_hdr.length() > 0) {
                    const unsigned long cl = std::strtoul(cl_hdr.c_str(), nullptr, 10);
                    if (cl == 0 || cl > max_sketch + 4096u) {
                        push_ota_failed_ = true;
                        copyStr(push_ota_err_, sizeof(push_ota_err_), "OTA upload size invalid or too large");
                        return;
                    }
                }
                const String md5_hdr = server_.header("X-MD5");
                if (!ota_->beginPush(upload.totalSize, md5_hdr.length() == 32 ? md5_hdr.c_str() : nullptr)) {
                    push_ota_failed_ = true;
                    copyStr(push_ota_err_, sizeof(push_ota_err_), "OTA begin failed");
                }
            } else if (upload.status == UPLOAD_FILE_WRITE) {
                if (!push_ota_authed_ || push_ota_failed_ || ota_ == nullptr) {
                    return;
                }
                if (upload.currentSize > 0 && !ota_->writePushChunk(upload.buf, upload.currentSize)) {
                    push_ota_failed_ = true;
                    copyStr(push_ota_err_, sizeof(push_ota_err_), "Invalid firmware header or flash write error");
                    ota_->abortPush();
                }
            } else if (upload.status == UPLOAD_FILE_END) {
                if (!push_ota_authed_ || push_ota_failed_ || ota_ == nullptr) {
                    return;
                }
                const OtaResult res = ota_->endPush();
                if (!res.ok) {
                    push_ota_failed_ = true;
                    copyStr(push_ota_err_, sizeof(push_ota_err_), res.error_msg);
                }
            } else if (upload.status == UPLOAD_FILE_ABORTED) {
                push_ota_authed_ = false;
                if (ota_ != nullptr) {
                    ota_->abortPush();
                }
                push_ota_failed_ = true;
                copyStr(push_ota_err_, sizeof(push_ota_err_), "Upload aborted");
            }
        });

    server_.onNotFound([this]() {
        if (ap_active_) {
            server_.sendHeader("Location", "http://192.168.4.1/", true);
            server_.send(302, "text/plain", "");
            return;
        }
        sendJson(404, "{\"ok\":false,\"error\":\"Not found\"}");
    });
}

void Esp8266Network::enableArduinoOta(bool enabled, const char* hostname, const char* password) {
    if (!enabled) {
        arduino_ota_active_ = false;
        return;
    }
    if (hostname && hostname[0] != '\0') {
        ArduinoOTA.setHostname(hostname);
    }
    if (password && password[0] != '\0') {
        ArduinoOTA.setPassword(password);
    }
    ArduinoOTA.onStart([this]() { SPM_LOGI(&logger_, kTag, "ArduinoOTA update started"); });
    ArduinoOTA.onEnd([this]() { SPM_LOGI(&logger_, kTag, "ArduinoOTA update complete"); });
    ArduinoOTA.onError([this](ota_error_t err) {
        SPM_LOGE(&logger_, kTag, "ArduinoOTA error=%u", static_cast<unsigned>(err));
    });
    ArduinoOTA.begin();
    arduino_ota_active_ = true;
    SPM_LOGI(&logger_, kTag, "LAN ArduinoOTA enabled");
}

bool Esp8266Network::httpRequest(const HttpRequest& req, HttpResponse& resp) {
    resp.status_code = 0;
    resp.body_len = 0;
    resp.transport_ok = false;
    if (resp.body_buf && resp.body_buf_capacity > 0) {
        resp.body_buf[0] = '\0';
    }

    if (http_busy_ || !isConnected() || req.url == nullptr || req.url[0] == '\0') {
        return false;
    }

    http_busy_ = true;
    const bool is_https = (std::strncmp(req.url, "https://", 8) == 0);

    // Keep BearSSL::WiFiClientSecure and CA PEM buffer off the stack for plain HTTP calls.
    auto executeWithClient = [&](WiFiClient& client) -> bool {
        HTTPClient http;
        http.useHTTP10(true);
        http.setReuse(false);
        http.setTimeout(req.timeout_ms);

        ESP.wdtFeed();
        ::yield();
        if (!http.begin(client, String(req.url))) {
            return false;
        }

        if (req.content_type && req.content_type[0] != '\0') {
            http.addHeader("Content-Type", req.content_type);
        }
        if (req.bearer_token && req.bearer_token[0] != '\0') {
            char auth_hdr[limits::kMaxTokenLen + 16];
            std::snprintf(auth_hdr, sizeof(auth_hdr), "Bearer %s", req.bearer_token);
            http.addHeader("Authorization", auth_hdr);
        }
        http.addHeader("X-Firmware-Version", defaults::kFirmwareVersion);

        ESP.wdtFeed();
        ::yield();
        int code = 0;
        if (req.method && std::strcmp(req.method, "GET") == 0) {
            code = http.GET();
        } else {
            const uint8_t* payload = reinterpret_cast<const uint8_t*>(req.body ? req.body : "");
            code = http.sendRequest(req.method ? req.method : "POST",
                                    const_cast<uint8_t*>(payload),
                                    req.body ? req.body_len : 0);
        }
        ESP.wdtFeed();
        ::yield();

        resp.status_code = static_cast<int16_t>(code);
        resp.transport_ok = (code > 0);

        if (code > 0 && resp.body_buf != nullptr && resp.body_buf_capacity > 1) {
            WiFiClient* stream = http.getStreamPtr();
            int remaining = http.getSize();
            size_t pos = 0;
            const size_t max_copy = resp.body_buf_capacity - 1;
            const uint32_t start_ms = ::millis();

            while (pos < max_copy &&
                   (remaining > 0 || remaining == -1) &&
                   (stream->connected() || stream->available() > 0)) {
                ESP.wdtFeed();
                const int avail = stream->available();
                if (avail > 0) {
                    const size_t want = (static_cast<size_t>(avail) < (max_copy - pos))
                                            ? static_cast<size_t>(avail)
                                            : (max_copy - pos);
                    const size_t got = stream->readBytes(resp.body_buf + pos, want);
                    pos += got;
                    if (remaining > 0) {
                        remaining -= static_cast<int>(got);
                    }
                } else {
                    if (static_cast<uint32_t>(::millis() - start_ms) > req.timeout_ms) {
                        break;
                    }
                    ::delay(1);
                }
                ::yield();
            }
            resp.body_buf[pos] = '\0';
            resp.body_len = pos;
        }

        ESP.wdtFeed();
        ::yield();
        http.end();
        return resp.transport_ok;
    };

    bool ok = false;
    bool attempted_transport = false;
    if (is_https) {
        BearSSL::WiFiClientSecure tls_client;
        BearSSL::X509List ca_list;
        // Prefer MFLN 1024/512; fall back to 16384 RX when server lacks MFLN and heap permits.
        bool use_small_buf = true;
        if (ESP.getMaxFreeBlockSize() >= 22000u) {
            char host[limits::kMaxHostLen] = {};
            uint16_t port = 443;
            if (parseUrlHostPort(req.url, host, sizeof(host), port)) {
                if (!mfln_probed_ || mfln_port_ != port || std::strcmp(mfln_host_, host) != 0) {
                    tls_client.setTimeout(2500);
                    ESP.wdtFeed();
                    ::yield();
                    mfln_supported_ = tls_client.probeMaxFragmentLength(host, port, 1024);
                    ESP.wdtFeed();
                    ::yield();
                    copyStr(mfln_host_, sizeof(mfln_host_), host);
                    mfln_port_ = port;
                    mfln_probed_ = true;
                }
                if (!mfln_supported_) {
                    use_small_buf = false;
                }
            }
        }
        tls_client.setBufferSizes(use_small_buf ? 1024 : 16384, 512);
        tls_client.setTimeout(req.timeout_ms > 5000u ? 5000u : req.timeout_ms);
        bool tls_ready = true;
        if (req.tls_mode == TlsMode::HttpsFingerprint) {
            if (!req.tls_ca_or_pin || req.tls_ca_or_pin[0] == '\0' ||
                !tls_client.setFingerprint(req.tls_ca_or_pin)) {
                tls_ready = false;
            }
        } else if (req.tls_mode == TlsMode::HttpsCaCert) {
            if (req.tls_ca_or_pin && std::strncmp(req.tls_ca_or_pin, "-----BEGIN", 10) == 0) {
                ca_list.append(req.tls_ca_or_pin);
                tls_client.setTrustAnchors(&ca_list);
            } else {
                char* ca_buf = new (std::nothrow) char[2048];
                if (ca_buf && storage_.readText("ca_cert", ca_buf, 2048)) {
                    ca_list.append(ca_buf);
                    tls_client.setTrustAnchors(&ca_list);
                } else {
                    tls_ready = false;
                }
                delete[] ca_buf;
            }
        } else {
            tls_client.setInsecure();
        }
        if (tls_ready) {
            attempted_transport = true;
            ok = executeWithClient(tls_client);
        }
    } else {
        WiFiClient plain_client;
        attempted_transport = true;
        ok = executeWithClient(plain_client);
    }

    if (attempted_transport) {
        if (resp.transport_ok) {
            consecutive_http_failures_ = 0;
            http_fail_active_ = false;
        } else {
            if (!http_fail_active_) {
                http_fail_active_ = true;
                first_http_fail_ms_ = ::millis();
            }
            if (consecutive_http_failures_ < 255) {
                ++consecutive_http_failures_;
            }
        }
    }

    http_busy_ = false;
    return ok;
}

}  // namespace spm::esp8266
