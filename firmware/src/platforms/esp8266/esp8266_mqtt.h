#pragma once

// Lightweight, Zero-Dependency MQTT 3.1.1 QoS-0 Client with Home Assistant Auto-Discovery
// - Lazy-allocated State & WiFiClient: consumes ~16 bytes RAM when MQTT is disabled
// - Supports variable-length MQTT packets (>256B HA Discovery payloads without truncation)
// - Non-blocking reconnect backoff (15s), LWT availability, 30s PINGREQ keepalive
// - Subscribes to <prefix>/<device_id>/relay/set ("ON" | "OFF" | "TOGGLE" | "RESET_LOCKOUT")

#include <WiFiClient.h>
#include <cstddef>
#include <cstdint>

#include "../../hal/i_logger.h"
#include "../../hal/i_network.h"

namespace spm::esp8266 {

class Esp8266Mqtt {
public:
    explicit Esp8266Mqtt(ILogger& logger);
    ~Esp8266Mqtt();

    void configure(const MqttConfig& cfg, IMqttCommandHandler* handler);
    void poll(uint32_t now_ms, bool wifi_connected, bool http_busy);
    bool publishState(const char* json_payload);
    bool isConnected() const;

private:
    struct State {
        WiFiClient client;
        bool ha_discovery = true;
        bool connected = false;
        bool discovery_sent = false;
        char host[limits::kMaxHostLen] = {};
        uint16_t port = 1883;
        char user[limits::kMaxMqttUserLen] = {};
        char pass[limits::kMaxMqttPassLen] = {};
        char prefix[limits::kMaxMqttPrefixLen] = "smartpump";
        char device_id[limits::kMaxDeviceIdLen] = "pump-node";
        char device_name[limits::kMaxDeviceNameLen] = "Smart Pump";
        char board[limits::kMaxBoardNameLen] = "sonoff_s31";
        char fw_ver[limits::kMaxVersionLen] = {};
        uint32_t last_connect_attempt_ms = 0;
        uint32_t last_ping_ms = 0;
        uint16_t next_pkt_id = 1;
    };

    bool connectBroker(uint32_t now_ms);
    void disconnectBroker();
    bool sendPacket(uint8_t header, const uint8_t* body, size_t body_len);
    bool publishRaw(const char* topic, const char* payload, bool retain);
    bool subscribeRaw(const char* topic);
    bool publishHaDiscovery();
    void processIncoming(uint32_t now_ms);

    static size_t encodeRemLen(uint32_t len, uint8_t out[4]);

    ILogger& logger_;
    IMqttCommandHandler* handler_ = nullptr;
    State* st_ = nullptr;  // Allocated strictly when MQTT is enabled (0 B heap when disabled)
};

}  // namespace spm::esp8266
