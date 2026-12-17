#include "telemetry_sync.h"

#include <cstdio>
#include <cstring>

#include "scratch_buffers.h"

namespace spm {

namespace {
constexpr const char* kTag = "SYNC";
}  // namespace

TelemetrySync::TelemetrySync(IPlatform& platform,
                             INetwork& network,
                             SessionLogger& sessions,
                             ILogger& logger,
                             ICommandHandler& cmd_handler)
    : platform_(platform),
      network_(network),
      sessions_(sessions),
      logger_(logger),
      cmd_handler_(cmd_handler) {}

void TelemetrySync::enqueueAlert(const AlertEvent& alert) {
    const size_t idx = (alert_head_ + alert_count_) % kAlertQueueCap;
    if (alert_count_ == kAlertQueueCap) {
        // Evict oldest alert if buffer full.
        alert_head_ = (alert_head_ + 1) % kAlertQueueCap;
    } else {
        ++alert_count_;
    }
    alert_ring_[idx] = alert;
    alert_next_retry_ms_ = 0;
}

void TelemetrySync::buildEndpointUrl(const char* backend_url,
                                     const char* device_id,
                                     const char* suffix,
                                     char* out_url,
                                     size_t out_cap) {
    if (!backend_url || !out_url || out_cap == 0) return;

    char base[limits::kMaxUrlLen];
    copyStr(base, sizeof(base), backend_url);
    size_t len = std::strlen(base);
    while (len > 0 && base[len - 1] == '/') {
        base[--len] = '\0';
    }

    // Avoid doubling /api/v1 if user entered e.g. https://host/api/v1
    const bool has_api_v1 = (len >= 7 && std::strcmp(base + len - 7, "/api/v1") == 0);
    std::snprintf(out_url,
                  out_cap,
                  "%s%s/devices/%s/%s",
                  base,
                  has_api_v1 ? "" : "/api/v1",
                  (device_id && device_id[0]) ? device_id : "node",
                  suffix ? suffix : "");
}

void TelemetrySync::tickAlertsOnly(const DeviceConfig& cfg, uint32_t now_ms) {
    if (!network_.isConnected() || network_.isHttpBusy()) {
        return;
    }
    if (alert_count_ > 0 &&
        (cfg.hasBackendConfigured() || cfg.hasDirectAlertConfigured()) &&
        static_cast<int32_t>(now_ms - alert_next_retry_ms_) >= 0) {
        sendNextAlert(cfg, now_ms);
    }
}

void TelemetrySync::tick(const DeviceConfig& cfg,
                         const TelemetrySnapshot& snapshot,
                         uint32_t now_ms) {
    if (!network_.isConnected() || network_.isHttpBusy()) {
        return;
    }

    // Priority 1: High-priority alerts (works for Web App backend AND/OR standalone Direct Push Alerts!)
    if (alert_count_ > 0 &&
        (cfg.hasBackendConfigured() || cfg.hasDirectAlertConfigured()) &&
        static_cast<int32_t>(now_ms - alert_next_retry_ms_) >= 0) {
        sendNextAlert(cfg, now_ms);
        return;
    }

    if (!cfg.hasBackendConfigured()) {
        return;
    }

    // Priority 2: Scheduled or state-transition telemetry (also fetches inline commands)
    const uint32_t cadence_sec = (snapshot.pump_state == PumpState::Running ||
                                  snapshot.pump_state == PumpState::StoppingDebounce)
                                     ? cfg.telemetry_running_sec
                                     : cfg.telemetry_idle_sec;
    const uint32_t cadence_ms = static_cast<uint32_t>(cadence_sec) * 1000u;

    if (immediate_telemetry_ ||
        last_telemetry_ms_ == 0 ||
        static_cast<uint32_t>(now_ms - last_telemetry_ms_) >= cadence_ms) {
        sendTelemetry(cfg, snapshot, now_ms);
        return;
    }

    // Priority 3: Drain offline session ring-buffer queue chronologically
    if (sessions_.queuedCount() > 0) {
        flushOneSession(cfg, now_ms);
    }
}

bool TelemetrySync::sendNextAlert(const DeviceConfig& cfg, uint32_t now_ms) {
    const AlertEvent& ev = alert_ring_[alert_head_];
    bool delivered = false;

    if (cfg.hasBackendConfigured()) {
        auto& doc = scratch::jsonDoc();
        doc["type"] = toString(ev.type);
        doc["severity"] = toString(ev.severity);
        doc["ts_epoch"] = (ev.ts_epoch > 0) ? ev.ts_epoch : platform_.utcEpochSec();
        doc["message"] = ev.message;

        const size_t body_len = serializeJson(doc, req_buf_, sizeof(req_buf_));
        buildEndpointUrl(cfg.backend_url, cfg.device_id, "alerts", url_buf_, sizeof(url_buf_));

        HttpRequest req{};
        req.method = "POST";
        req.url = url_buf_;
        req.bearer_token = cfg.api_key;
        req.body = req_buf_;
        req.body_len = body_len;
        req.tls_mode = cfg.tls_mode;
        req.tls_ca_or_pin = cfg.tls_pin;

        HttpResponse resp{};
        resp.body_buf = scratch::ioBuf();
        resp.body_buf_capacity = scratch::kIoBufSize;

        if (network_.httpRequest(req, resp) && resp.status_code >= 200 && resp.status_code < 300) {
            delivered = true;
            SPM_LOGI(&logger_, kTag, "Alert '%s' delivered to backend (HTTP %d)",
                     toString(ev.type), static_cast<int>(resp.status_code));
        } else {
            SPM_LOGW(&logger_, kTag, "Backend alert POST failed (HTTP %d)",
                     static_cast<int>(resp.status_code));
        }
    }

    // Standalone direct push alert (e.g. ntfy.sh topic URL — works even with zero backend server)
    if (cfg.hasDirectAlertConfigured()) {
        char local_ts[24] = {};
        platform_.formatLocalTime(local_ts, sizeof(local_ts));
        const int body_n = std::snprintf(
            req_buf_, sizeof(req_buf_),
            "[%s] %s (%s) - %s: %s%s%s",
            toString(ev.severity),
            cfg.device_name,
            cfg.device_id,
            toString(ev.type),
            ev.message,
            local_ts[0] ? " @ " : "",
            local_ts);

        HttpRequest req{};
        req.method = "POST";
        req.url = cfg.direct_alert_url;
        req.content_type = "text/plain; charset=utf-8";
        req.body = req_buf_;
        req.body_len = (body_n > 0)
                           ? ((static_cast<size_t>(body_n) < sizeof(req_buf_))
                                  ? static_cast<size_t>(body_n)
                                  : (sizeof(req_buf_) - 1u))
                           : 0u;
        req.timeout_ms = 6000;
        req.tls_mode = (std::strncmp(cfg.direct_alert_url, "https://", 8) == 0)
                           ? TlsMode::HttpsInsecure
                           : TlsMode::PlainHttp;

        HttpResponse resp{};
        resp.body_buf = scratch::ioBuf();
        resp.body_buf_capacity = scratch::kIoBufSize;

        if (network_.httpRequest(req, resp) && resp.status_code >= 200 && resp.status_code < 300) {
            delivered = true;
            SPM_LOGI(&logger_, kTag, "Direct alert '%s' pushed (HTTP %d)",
                     toString(ev.type), static_cast<int>(resp.status_code));
        } else {
            SPM_LOGW(&logger_, kTag, "Direct alert push failed (HTTP %d)",
                     static_cast<int>(resp.status_code));
        }
    }

    if (delivered) {
        alert_head_ = (alert_head_ + 1) % kAlertQueueCap;
        --alert_count_;
        ++alerts_sent_;
        return true;
    }

    alert_next_retry_ms_ = now_ms + 10000u;
    return false;
}

bool TelemetrySync::sendTelemetry(const DeviceConfig& cfg,
                                  const TelemetrySnapshot& snapshot,
                                  uint32_t now_ms) {
    last_telemetry_ms_ = now_ms;
    immediate_telemetry_ = false;

    size_t body_len = 0;
    {
        auto& doc = scratch::jsonDoc();
        doc["ts_epoch"] = snapshot.ts_epoch;
        doc["uptime_sec"] = snapshot.uptime_sec;
        doc["board"] = snapshot.board;
        doc["firmware_version"] = snapshot.firmware_version;
        doc["pump_state"] = toString(snapshot.pump_state);
        doc["relay_on"] = snapshot.relay_on;
        doc["voltage_v"] = snapshot.voltage_v;
        doc["current_a"] = snapshot.current_a;
        doc["power_w"] = snapshot.power_w;
        doc["apparent_va"] = snapshot.apparent_va;
        doc["power_factor"] = snapshot.power_factor;
        doc["current_run_sec"] = snapshot.current_run_sec;
        doc["lifetime_kwh"] = snapshot.lifetime_kwh;
        doc["daily_kwh"] = snapshot.daily_kwh;
        doc["daily_cycles"] = snapshot.daily_cycles;
        doc["daily_runtime_sec"] = snapshot.daily_runtime_sec;
        doc["total_cycles"] = snapshot.total_cycles;
        doc["rssi_dbm"] = snapshot.rssi_dbm;
        doc["free_heap_bytes"] = snapshot.free_heap_bytes;
        doc["queued_sessions"] = snapshot.queued_sessions;
        body_len = serializeJson(doc, req_buf_, sizeof(req_buf_));
    }

    // Snapshot issuing backend credentials before inline commands mutate cfg (e.g. migration/unpair)
    copyStr(ack_url_, sizeof(ack_url_), cfg.backend_url);
    copyStr(ack_dev_, sizeof(ack_dev_), cfg.device_id);
    copyStr(ack_key_, sizeof(ack_key_), cfg.api_key);
    copyStr(ack_pin_, sizeof(ack_pin_), cfg.tls_pin);
    const TlsMode ack_tls = cfg.tls_mode;

    buildEndpointUrl(ack_url_, ack_dev_, "telemetry", url_buf_, sizeof(url_buf_));

    HttpRequest req{};
    req.method = "POST";
    req.url = url_buf_;
    req.bearer_token = ack_key_;
    req.body = req_buf_;
    req.body_len = body_len;
    req.tls_mode = ack_tls;
    req.tls_ca_or_pin = ack_pin_;

    HttpResponse resp{};
    resp.body_buf = scratch::ioBuf();
    resp.body_buf_capacity = scratch::kIoBufSize;

    if (!network_.httpRequest(req, resp) || resp.status_code < 200 || resp.status_code >= 300) {
        SPM_LOGW(&logger_, kTag, "Telemetry POST failed (HTTP %d)", static_cast<int>(resp.status_code));
        return false;
    }

    ++telemetry_sent_;

    // Parse inline response: server_epoch + commands[]
    if (resp.body_len == 0) {
        return true;
    }

    // Static command staging array keeps ESP8266 4 KB stack completely clean.
    static RemoteCommand cmds[kMaxInlineCommands];
    size_t cmd_count = 0;

    {
        auto& rdoc = scratch::jsonDoc();
        if (deserializeJson(rdoc, resp.body_buf, resp.body_len)) {
            SPM_LOGW(&logger_, kTag, "Telemetry response JSON parse failed");
            return true;
        }

        const uint64_t server_epoch = rdoc["server_epoch"] | 0ULL;
        if (server_epoch > 0) {
            platform_.setUtcEpochFallback(server_epoch);
        }

        if (!rdoc.containsKey("commands") || !rdoc["commands"].is<JsonArrayConst>()) {
            return true;
        }

        JsonArrayConst arr = rdoc["commands"].as<JsonArrayConst>();
        for (JsonObjectConst item : arr) {
            if (cmd_count >= kMaxInlineCommands) {
                break;
            }
            const char* id = item["id"].as<const char*>();
            const char* type_str = item["type"].as<const char*>();
            if (!id || !id[0] || !type_str) {
                continue;
            }
            RemoteCommand& c = cmds[cmd_count++];
            c = RemoteCommand{};
            copyStr(c.id, sizeof(c.id), id);
            c.type = parseCommandType(type_str);
            if (item.containsKey("payload")) {
                serializeJson(item["payload"], c.payload_json, sizeof(c.payload_json));
            } else {
                copyStr(c.payload_json, sizeof(c.payload_json), "{}");
            }
        }
    }

    for (size_t i = 0; i < cmd_count; ++i) {
        char result_msg[limits::kMaxMsgLen] = {};
        const CommandStatus status =
            cmd_handler_.executeCommand(cmds[i], result_msg, sizeof(result_msg));
        ++commands_processed_;
        sendCommandAck(ack_url_, ack_dev_, ack_key_, ack_tls, ack_pin_,
                       cmds[i].id, status, result_msg);
    }

    return true;
}

void TelemetrySync::sendCommandAck(const char* backend_url,
                                   const char* device_id,
                                   const char* api_key,
                                   TlsMode tls_mode,
                                   const char* tls_pin,
                                   const char* cmd_id,
                                   CommandStatus status,
                                   const char* message) {
    if (!cmd_id || !cmd_id[0] || !backend_url || !backend_url[0]) {
        return;
    }
    auto& doc = scratch::jsonDoc();
    doc["status"] = toString(status);
    doc["message"] = (message && message[0]) ? message : toString(status);

    const size_t body_len = serializeJson(doc, req_buf_, sizeof(req_buf_));
    char suffix[limits::kMaxCmdIdLen + 20];
    std::snprintf(suffix, sizeof(suffix), "commands/%s/ack", cmd_id);

    buildEndpointUrl(backend_url, device_id, suffix, url_buf_, sizeof(url_buf_));

    HttpRequest req{};
    req.method = "POST";
    req.url = url_buf_;
    req.bearer_token = api_key;
    req.body = req_buf_;
    req.body_len = body_len;
    req.tls_mode = tls_mode;
    req.tls_ca_or_pin = tls_pin;

    HttpResponse resp{};
    resp.body_buf = scratch::ioBuf();
    resp.body_buf_capacity = scratch::kIoBufSize;

    network_.httpRequest(req, resp);
    SPM_LOGI(&logger_, kTag, "Command %s ACK=%s (HTTP %d)",
             cmd_id, toString(status), static_cast<int>(resp.status_code));
}

bool TelemetrySync::flushOneSession(const DeviceConfig& cfg, uint32_t now_ms) {
    size_t len = 0;
    if (!sessions_.peekNextUnsent(now_ms, req_buf_, sizeof(req_buf_), &len)) {
        if (sessions_.queuedCount() > 0 && !sessions_.isInBackoff(now_ms)) {
            SPM_LOGW(&logger_, kTag, "Corrupt session queue head detected; popping to unwedge");
            sessions_.markHeadDelivered();
        }
        return false;
    }

    buildEndpointUrl(cfg.backend_url, cfg.device_id, "sessions", url_buf_, sizeof(url_buf_));

    HttpRequest req{};
    req.method = "POST";
    req.url = url_buf_;
    req.bearer_token = cfg.api_key;
    req.body = req_buf_;
    req.body_len = len;
    req.tls_mode = cfg.tls_mode;
    req.tls_ca_or_pin = cfg.tls_pin;

    HttpResponse resp{};
    resp.body_buf = scratch::ioBuf();
    resp.body_buf_capacity = scratch::kIoBufSize;

    if (network_.httpRequest(req, resp) && resp.status_code >= 200 && resp.status_code < 300) {
        sessions_.markHeadDelivered();
        ++sessions_flushed_;
        SPM_LOGI(&logger_, kTag, "Session synced (HTTP %d, remaining=%u)",
                 static_cast<int>(resp.status_code),
                 static_cast<unsigned>(sessions_.queuedCount()));
        return true;
    }

    sessions_.markDeliveryFailed(now_ms);
    return false;
}

}  // namespace spm
