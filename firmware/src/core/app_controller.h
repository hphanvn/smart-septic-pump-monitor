#pragma once

// 100% Portable C++17 Top-Level Cooperative AppController
// Wires HAL interfaces (via BoardContext) to EnergyMeter, PumpController, SessionLogger,
// TelemetrySync, and SafeModeManager without any Arduino/ESP headers.

#include <cstddef>
#include <cstdint>

#include "../boards/board_factory.h"
#include "energy_meter.h"
#include "pump_controller.h"
#include "safe_mode.h"
#include "session_logger.h"
#include "telemetry_sync.h"
#include "types.h"

namespace spm {

class AppController final : public ILocalHttpHandler,
                            public IPumpEventListener,
                            public ICommandHandler,
                            public IMqttCommandHandler {
public:
    explicit AppController(board::BoardContext& board);

    // Boot sequence: mounts storage, loads config/energy/sessions, evaluates Safe Mode, wires HALs.
    void begin();

    // Non-blocking cooperative scheduler tick (called continuously from main loop).
    void tick();

    // ILocalHttpHandler implementation (local fallback web UI & /api/*)
    void handleGetStatus(char* out_json, size_t cap) override;
    void handleGetConfig(char* out_json, size_t cap) override;
    bool handlePostConfig(const char* body, size_t len, char* out_json, size_t cap) override;
    bool handlePostPair(const char* body, size_t len, char* out_json, size_t cap) override;
    bool handlePostRelay(const char* body, size_t len, char* out_json, size_t cap) override;
    void handleGetSessions(char* out_json, size_t cap) override;
    void handleGetEnergyHistory(HttpChunkWriter writer, void* ctx) override;
    void handleGetLogs(char* out_buf, size_t cap) override;
    bool handlePostReboot(char* out_json, size_t cap) override;
    bool checkLocalAuth(const char* auth_header, const char* password_header) const override;

    // IPumpEventListener implementation
    void onPumpStateChanged(PumpState old_state, PumpState new_state) override;
    void onSessionCompleted(const SessionRecord& record) override;
    void onAlertRaised(const AlertEvent& alert) override;

    // ICommandHandler implementation (remote commands delivered via TelemetrySync)
    CommandStatus executeCommand(const RemoteCommand& cmd,
                                 char* out_msg,
                                 size_t out_cap) override;

    // IMqttCommandHandler implementation (Home Assistant / MQTT relay control)
    void onMqttRelayCommand(const char* payload) override;

    const DeviceConfig& config() const { return config_; }
    bool isSafeMode() const { return safe_mode_.isSafeMode(); }
    PumpState pumpState() const {
        return safe_mode_.isSafeMode() ? PumpState::SafeMode : pump_.state();
    }
    const EnergyTotals& energyTotals() const { return energy_.totals(); }
    uint16_t queuedSessionCount() const { return sessions_.queuedCount(); }

private:
    bool loadConfig();
    bool saveConfig();
    bool computeInitialRelayState() const;
    void markRelayStateForRestore(bool relay_on, uint32_t now_ms);
    void persistLockoutState(PumpState state);
    PumpState loadPersistedLockout() const;
    uint32_t loadAndBumpBootCount();
    void startApWithPrefix(const char* prefix, bool rescue_mode);
    void scheduleCleanReboot(uint32_t delay_ms);
    void updateIndicator(uint32_t now_ms);
    void handleButtonEvent(ButtonEvent ev, uint32_t now_ms);
    void applyRuntimeConfigSideEffects(bool wifi_changed);
    void configureMqttClient();
    void checkLocalSchedules(uint32_t now_ms);
    void publishMqttIfDue(uint32_t now_ms);
    void processPendingPairClaim();
    TelemetrySnapshot buildTelemetrySnapshot(uint32_t now_ms) const;

    enum class PairState : uint8_t { Idle = 0, Claiming, Paired, Error };

    board::BoardContext& board_;
    SafeModeManager safe_mode_;
    EnergyMeter energy_;
    PumpController pump_;
    SessionLogger sessions_;
    TelemetrySync telemetry_;

    DeviceConfig config_{};
    PowerSample latest_sample_{};

    bool wifi_was_connected_ = false;
    bool safe_mode_alert_sent_ = false;
    uint32_t boot_ms_ = 0;
    uint32_t last_sntp_sync_ms_ = 0;
    bool reboot_scheduled_ = false;
    uint32_t reboot_at_ms_ = 0;

    // Local one-shot relay countdown timer
    bool timer_active_ = false;
    bool timer_target_on_ = false;
    uint32_t timer_fire_at_ms_ = 0;

    // Local daily schedule deduplication key
    uint32_t last_schedule_min_key_ = 0;

    // MQTT periodic state publishing
    bool mqtt_dirty_ = true;
    uint32_t last_mqtt_pub_ms_ = 0;

    // Debounced RESTORE_LAST flash persistence
    bool relay_state_dirty_ = false;
    uint32_t relay_state_dirty_at_ms_ = 0;

    // Non-blocking 6-digit pairing code claim state (runs in tick() off HTTP stack)
    PairState pair_state_ = PairState::Idle;
    char pending_pair_code_[10] = {};
    char pending_pair_url_[limits::kMaxUrlLen] = {};
    char pair_error_[32] = {};
};

}  // namespace spm
