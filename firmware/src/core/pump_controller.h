#pragma once

// 100% Portable C++17 Deterministic Pump State Machine & Auto-Shutoff Controller
// States: IDLE -> STARTING_DEBOUNCE -> RUNNING -> STOPPING_DEBOUNCE -> IDLE
//         + LOCKOUT_AUTO_SHUTOFF, LOCKOUT_OVERCURRENT
// Protection runs strictly locally — never interrupted by Wi-Fi loss or NTP jumps.

#include <cstdint>

#include "../hal/i_actuator.h"
#include "../hal/i_logger.h"
#include "../hal/i_platform.h"
#include "types.h"

namespace spm {

class IPumpEventListener {
public:
    virtual ~IPumpEventListener() = default;
    virtual void onPumpStateChanged(PumpState old_state, PumpState new_state) = 0;
    virtual void onSessionCompleted(const SessionRecord& record) = 0;
    virtual void onAlertRaised(const AlertEvent& alert) = 0;
};

class PumpController {
public:
    PumpController(IPlatform& platform,
                   IActuator& actuator,
                   ILogger& logger,
                   IPumpEventListener* listener = nullptr);

    void setListener(IPumpEventListener* listener) { listener_ = listener; }

    // Process a new metering sample and advance debounce, auto-shutoff, overcurrent, and cooldown timers.
    void update(const PowerSample& sample, const DeviceConfig& cfg, uint32_t now_ms);

    // Periodic time-only update (ensures max-runtime auto-shutoff and auto-cooldown fire promptly
    // even if a meter packet is delayed).
    void tick(const DeviceConfig& cfg, uint32_t now_ms);

    // Manual or remote relay control.
    // Returns false if trying to energize relay while in a lockout state.
    bool requestRelay(bool on, const DeviceConfig& cfg, uint32_t now_ms);

    // Clear LOCKOUT_AUTO_SHUTOFF or LOCKOUT_OVERCURRENT and optionally re-energize relay.
    bool resetLockout(bool reenergize_relay, const DeviceConfig& cfg, uint32_t now_ms);

    // Restore persisted safety lockout across reboot / power blink (forces relay OFF).
    void restoreLockout(PumpState state, uint32_t now_ms);

    // Persistent boot counter used to prevent unsynced-clock event_id collisions across reboots.
    void setBootCounter(uint32_t boot_count) { boot_count_ = boot_count; }

    PumpState state() const { return state_; }
    bool isRunning() const {
        return state_ == PumpState::Running || state_ == PumpState::StoppingDebounce;
    }
    bool isLockedOut() const {
        return state_ == PumpState::LockoutAutoShutoff ||
               state_ == PumpState::LockoutOvercurrent;
    }

    // Current continuous run duration in seconds (monotonic clock, immune to NTP jumps).
    float currentRunSec(uint32_t now_ms) const;

    // Remaining cooldown seconds when in LOCKOUT_AUTO_SHUTOFF + AUTO_COOLDOWN mode.
    float cooldownRemainingSec(const DeviceConfig& cfg, uint32_t now_ms) const;

private:
    void transitionTo(PumpState next);
    void startRun(const PowerSample& sample, uint32_t now_ms);
    void accumulateSample(const PowerSample& sample);
    void finalizeSession(StopReason reason, const DeviceConfig& cfg, uint32_t now_ms);
    void emitAlert(AlertType type, AlertSeverity sev, const char* msg);
    void checkMaxRuntime(const DeviceConfig& cfg, uint32_t now_ms);
    void checkCooldown(const DeviceConfig& cfg, uint32_t now_ms);

    IPlatform& platform_;
    IActuator& actuator_;
    ILogger& logger_;
    IPumpEventListener* listener_;

    PumpState state_ = PumpState::Idle;

    uint32_t debounce_start_ms_ = 0;
    uint32_t run_start_ms_ = 0;
    uint64_t run_start_epoch_ = 0;
    uint64_t run_energy_uwh_ = 0;
    double sum_watts_ = 0.0;
    double sum_voltage_ = 0.0;
    uint32_t run_sample_count_ = 0;
    float peak_watts_ = 0.0f;
    float peak_amps_ = 0.0f;

    uint32_t overcurrent_start_ms_ = 0;
    uint32_t dry_run_start_ms_ = 0;
    bool dry_run_alerted_ = false;
    uint32_t lockout_start_ms_ = 0;

    uint32_t boot_count_ = 0;
    uint32_t session_seq_ = 0;
};

}  // namespace spm
