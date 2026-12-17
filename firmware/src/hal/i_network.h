#pragma once

// Pure Virtual HAL Interface: Networking, Captive Fallback AP, HTTP(S) Client & Local HTTP Server

#include <cstddef>
#include <cstdint>

#include "../core/types.h"

namespace spm {

class IOta;

struct HttpRequest {
    const char* method = "POST";
    const char* url = nullptr;
    const char* bearer_token = nullptr;
    const char* content_type = "application/json";
    const char* body = nullptr;
    size_t body_len = 0;
    uint32_t timeout_ms = 8000;
    TlsMode tls_mode = TlsMode::PlainHttp;
    const char* tls_ca_or_pin = nullptr;
};

struct HttpResponse {
    int16_t status_code = 0;          // HTTP status (e.g., 200, 201, 401), or <= 0 on transport error
    char* body_buf = nullptr;         // Caller-owned static/stack buffer
    size_t body_buf_capacity = 0;
    size_t body_len = 0;
    bool transport_ok = false;
};

using HttpChunkWriter = void (*)(const char* data, size_t len, void* ctx);

struct MqttConfig {
    bool enabled = false;
    const char* host = nullptr;
    uint16_t port = 1883;
    const char* username = nullptr;
    const char* password = nullptr;
    const char* topic_prefix = "smartpump";
    const char* device_id = nullptr;
    const char* device_name = nullptr;
    const char* board = nullptr;
    const char* firmware_version = nullptr;
    bool ha_discovery = true;
};

class IMqttCommandHandler {
public:
    virtual ~IMqttCommandHandler() = default;
    // Invoked when broker publishes to <prefix>/<device_id>/relay/set ("ON", "OFF", "TOGGLE", "RESET_LOCKOUT")
    virtual void onMqttRelayCommand(const char* payload) = 0;
};

// Pure virtual callback interface implemented by core/AppController (or SafeMode)
// so platform HTTP servers remain completely decoupled from business logic.
class ILocalHttpHandler {
public:
    virtual ~ILocalHttpHandler() = default;

    virtual void handleGetStatus(char* out_json, size_t cap) = 0;
    virtual void handleGetConfig(char* out_json, size_t cap) = 0;
    virtual bool handlePostConfig(const char* body, size_t len, char* out_json, size_t cap) = 0;
    virtual bool handlePostPair(const char* /*body*/, size_t /*len*/, char* out_json, size_t cap) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Pairing not supported\"}");
        return false;
    }
    virtual bool handlePostRelay(const char* body, size_t len, char* out_json, size_t cap) = 0;
    virtual void handleGetSessions(char* out_json, size_t cap) = 0;
    virtual void handleGetEnergyHistory(HttpChunkWriter writer, void* ctx) = 0;
    virtual void handleGetLogs(char* out_buf, size_t cap) = 0;
    virtual bool handlePostReboot(char* out_json, size_t cap) = 0;
    virtual bool checkLocalAuth(const char* auth_header, const char* password_header) const = 0;
};

class INetwork {
public:
    virtual ~INetwork() = default;

    // Initialize Wi-Fi / Ethernet stack (non-blocking).
    virtual bool begin(const char* hostname, const char* ssid, const char* password) = 0;

    // Update station credentials at runtime and initiate reconnect.
    virtual void setCredentials(const char* ssid, const char* password) = 0;

    // Non-blocking tick: drives exponential-backoff reconnect, captive DNS, local HTTP server,
    // and optional ArduinoOTA. Must never reboot the MCU on Wi-Fi loss.
    virtual void poll(uint32_t now_ms) = 0;

    virtual NetworkState state() const = 0;
    virtual bool isConnected() const = 0;
    virtual int8_t rssiDbm() const = 0;
    virtual void getIpAddress(char* out_buf, size_t buf_len) const = 0;

    // Captive fallback AP:
    // - rescue_mode=false => "PumpNode-Setup-<last4mac>" (provisioning + config + OTA)
    // - rescue_mode=true  => "PumpNode-Rescue-<last4mac>" (Safe Mode recovery OTA + diagnostics)
    virtual bool startFallbackAp(const char* ap_ssid, bool rescue_mode) = 0;
    virtual void stopFallbackAp() = 0;
    virtual bool isFallbackApActive() const = 0;

    // Start local HTTP server (port 80) wired to ILocalHttpHandler and Push OTA writer.
    // When safe_mode_only=true, only recovery OTA (/update) and diagnostics are exposed.
    virtual bool startLocalServer(ILocalHttpHandler* handler, IOta* ota, bool safe_mode_only) = 0;

    // Optional toggleable LAN ArduinoOTA service.
    virtual void enableArduinoOta(bool enabled, const char* hostname, const char* password) = 0;

    // Synchronous single-flight HTTP/HTTPS request (caller provides response buffer).
    // On ESP8266 BearSSL, MUST use compact buffers (1024 RX / 512 TX) and serialize requests.
    virtual bool httpRequest(const HttpRequest& req, HttpResponse& resp) = 0;

    // True while an outbound request or OTA download is in flight.
    virtual bool isHttpBusy() const = 0;

    // Optional lightweight MQTT + Home Assistant Auto-Discovery support (no-op if unused).
    virtual void configureMqtt(const MqttConfig& /*cfg*/, IMqttCommandHandler* /*handler*/) {}
    virtual bool publishMqttState(const char* /*json_payload*/) { return false; }
    virtual bool isMqttConnected() const { return false; }
};

}  // namespace spm
