#pragma once

// ESP8266 Networking Implementation (INetwork)
// - Non-blocking Wi-Fi STA with exponential backoff (never reboots on Wi-Fi loss)
// - Captive Fallback AP (Setup & Rescue) with DNS redirection
// - Local HTTP server serving gzipped PROGMEM UI, /api/* endpoints, and Push OTA /update
// - Optional toggleable LAN ArduinoOTA
// - Serialized outbound HTTP/HTTPS client with compact BearSSL buffers (1024/512)

#include <DNSServer.h>
#include <ESP8266WebServer.h>

#include "../../hal/i_logger.h"
#include "../../hal/i_network.h"
#include "../../hal/i_ota.h"
#include "../../hal/i_storage.h"
#include "esp8266_mqtt.h"

namespace spm::esp8266 {

class Esp8266Network final : public INetwork {
public:
    Esp8266Network(ILogger& logger, IStorage& storage);

    bool begin(const char* hostname, const char* ssid, const char* password) override;
    void setCredentials(const char* ssid, const char* password) override;
    void poll(uint32_t now_ms) override;

    NetworkState state() const override { return state_; }
    bool isConnected() const override;
    int8_t rssiDbm() const override;
    void getIpAddress(char* out_buf, size_t buf_len) const override;

    bool startFallbackAp(const char* ap_ssid, bool rescue_mode) override;
    void stopFallbackAp() override;
    bool isFallbackApActive() const override { return ap_active_; }

    bool startLocalServer(ILocalHttpHandler* handler, IOta* ota, bool safe_mode_only) override;
    void enableArduinoOta(bool enabled, const char* hostname, const char* password) override;

    bool httpRequest(const HttpRequest& req, HttpResponse& resp) override;
    bool isHttpBusy() const override { return http_busy_; }

    void configureMqtt(const MqttConfig& cfg, IMqttCommandHandler* handler) override;
    bool publishMqttState(const char* json_payload) override;
    bool isMqttConnected() const override;

private:
    void applyRadioTuning();
    void beginStaAttempt(uint32_t now_ms, bool hard_reset, bool disconnect_first);
    void forceStaRecovery(uint32_t now_ms, const char* reason);
    bool sendGatewayKeepalive();
    void noteLocalHttpActivity();
    bool checkAuthHeader() const;
    bool checkLocalPostGuard(bool allow_multipart) const;
    void sendJson(int code, const char* json);
    void registerServerRoutes(bool safe_mode_only);

    ILogger& logger_;
    IStorage& storage_;

    char hostname_[limits::kMaxDeviceIdLen] = "pump-node";
    char ssid_[limits::kMaxSsidLen] = {};
    char password_[limits::kMaxPassLen] = {};
    char ap_ssid_[limits::kMaxSsidLen] = {};

    NetworkState state_ = NetworkState::Disconnected;
    bool ap_active_ = false;
    bool ap_rescue_mode_ = false;
    bool server_started_ = false;
    bool safe_mode_only_ = false;
    bool arduino_ota_active_ = false;
    bool http_busy_ = false;

    uint32_t last_connect_attempt_ms_ = 0;
    uint32_t backoff_ms_ = 15000;
    uint8_t failed_connect_attempts_ = 0;
    bool was_connected_ = false;
    uint32_t connected_since_ms_ = 0;
    uint32_t ap_started_ms_ = 0;

    // Zombie-link detection & gateway ARP/idle keepalive state
    bool bad_rssi_active_ = false;
    uint32_t bad_rssi_since_ms_ = 0;
    uint32_t last_keepalive_ms_ = 0;
    uint8_t keepalive_failures_ = 0;
    bool http_fail_active_ = false;
    uint32_t first_http_fail_ms_ = 0;
    uint8_t consecutive_http_failures_ = 0;
    bool has_local_http_activity_ = false;
    uint32_t last_local_http_ms_ = 0;
    bool has_forced_recovery_ = false;
    uint32_t last_forced_recovery_ms_ = 0;

    char mfln_host_[limits::kMaxHostLen] = {};
    uint16_t mfln_port_ = 0;
    bool mfln_probed_ = false;
    bool mfln_supported_ = true;

    ILocalHttpHandler* handler_ = nullptr;
    IOta* ota_ = nullptr;
    bool push_ota_authed_ = false;
    bool push_ota_failed_ = false;
    char push_ota_err_[limits::kMaxMsgLen] = {};

    ESP8266WebServer server_{80};
    DNSServer dns_server_;
    Esp8266Mqtt mqtt_;

    // Shared static response buffer used sequentially inside HTTP handlers (zero String churn).
    char resp_buf_[2048] = {};
};

}  // namespace spm::esp8266
