#pragma once

// 100% Portable C++17 Telemetry, Alert, Session Flush & Inline Command Dispatcher
// Strictly serializes outbound HTTP(S) calls one at a time for ESP8266 BearSSL RAM safety.

#include <cstddef>
#include <cstdint>

#include "../hal/i_logger.h"
#include "../hal/i_network.h"
#include "../hal/i_platform.h"
#include "session_logger.h"
#include "types.h"

namespace spm {

class ICommandHandler {
public:
    virtual ~ICommandHandler() = default;
    // Executes a remote command received inline in a telemetry response.
    // Returns CommandStatus::Success or CommandStatus::Failed and writes a concise result message.
    virtual CommandStatus executeCommand(const RemoteCommand& cmd,
                                         char* out_msg,
                                         size_t out_cap) = 0;
};

class TelemetrySync {
public:
    static constexpr size_t kAlertQueueCap = 4;
    static constexpr size_t kMaxInlineCommands = 2;

    TelemetrySync(IPlatform& platform,
                  INetwork& network,
                  SessionLogger& sessions,
                  ILogger& logger,
                  ICommandHandler& cmd_handler);

    // Queue a high-priority alert for immediate outbound POST /alerts.
    void enqueueAlert(const AlertEvent& alert);

    // Hint to send telemetry immediately on next tick (e.g., pump state transition).
    void requestImmediateTelemetry() { immediate_telemetry_ = true; }

    // Cooperative tick: executes at most one outbound HTTP(S) transaction per call.
    void tick(const DeviceConfig& cfg,
              const TelemetrySnapshot& snapshot,
              uint32_t now_ms);

    // Safe Mode tick: strictly delivers queued safety alerts, NEVER sends telemetry or fetches commands.
    void tickAlertsOnly(const DeviceConfig& cfg, uint32_t now_ms);

    uint32_t telemetrySentCount() const { return telemetry_sent_; }
    uint32_t sessionsFlushedCount() const { return sessions_flushed_; }
    uint32_t alertsSentCount() const { return alerts_sent_; }
    uint32_t commandsProcessedCount() const { return commands_processed_; }

    // Exposed helper for URL normalization tests.
    static void buildEndpointUrl(const char* backend_url,
                                 const char* device_id,
                                 const char* suffix,
                                 char* out_url,
                                 size_t out_cap);

private:
    bool sendNextAlert(const DeviceConfig& cfg, uint32_t now_ms);
    bool sendTelemetry(const DeviceConfig& cfg,
                       const TelemetrySnapshot& snapshot,
                       uint32_t now_ms);
    bool flushOneSession(const DeviceConfig& cfg, uint32_t now_ms);
    void sendCommandAck(const char* backend_url,
                        const char* device_id,
                        const char* api_key,
                        TlsMode tls_mode,
                        const char* tls_pin,
                        const char* cmd_id,
                        CommandStatus status,
                        const char* message);

    IPlatform& platform_;
    INetwork& network_;
    SessionLogger& sessions_;
    ILogger& logger_;
    ICommandHandler& cmd_handler_;

    // Fixed ring buffer for high-priority outbound alerts.
    AlertEvent alert_ring_[kAlertQueueCap] = {};
    size_t alert_head_ = 0;
    size_t alert_count_ = 0;
    uint32_t alert_next_retry_ms_ = 0;

    bool immediate_telemetry_ = true;
    uint32_t last_telemetry_ms_ = 0;

    // Compact static request buffer; response reuses shared scratch::ioBuf() (saves 1.5 KB DRAM).
    char req_buf_[512] = {};
    char url_buf_[limits::kMaxUrlLen + 96] = {};
    char ack_url_[limits::kMaxUrlLen] = {};
    char ack_dev_[limits::kMaxDeviceIdLen] = {};
    char ack_key_[limits::kMaxTokenLen] = {};
    char ack_pin_[limits::kMaxTlsPinLen] = {};

    uint32_t telemetry_sent_ = 0;
    uint32_t sessions_flushed_ = 0;
    uint32_t alerts_sent_ = 0;
    uint32_t commands_processed_ = 0;
};

}  // namespace spm
