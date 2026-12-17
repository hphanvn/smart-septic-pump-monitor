#include "pump_controller.h"

#include <cmath>
#include <cstdio>

namespace spm {

namespace {
constexpr const char* kTag = "PUMP";
}  // namespace

PumpController::PumpController(IPlatform& platform,
                               IActuator& actuator,
                               ILogger& logger,
                               IPumpEventListener* listener)
    : platform_(platform), actuator_(actuator), logger_(logger), listener_(listener) {}

void PumpController::transitionTo(PumpState next) {
    if (state_ == next) {
        return;
    }
    const PumpState prev = state_;
    state_ = next;
    SPM_LOGI(&logger_, kTag, "State: %s -> %s", toString(prev), toString(next));
    if (listener_ != nullptr) {
        listener_->onPumpStateChanged(prev, next);
    }
}

void PumpController::emitAlert(AlertType type, AlertSeverity sev, const char* msg) {
    AlertEvent ev{};
    ev.type = type;
    ev.severity = sev;
    ev.ts_epoch = platform_.utcEpochSec();
    copyStr(ev.message, sizeof(ev.message), msg);
    SPM_LOGW(&logger_, kTag, "ALERT [%s/%s] %s", toString(sev), toString(type), ev.message);
    if (listener_ != nullptr) {
        listener_->onAlertRaised(ev);
    }
}

float PumpController::currentRunSec(uint32_t now_ms) const {
    if (!isRunning()) {
        return 0.0f;
    }
    return static_cast<float>(static_cast<uint32_t>(now_ms - run_start_ms_)) / 1000.0f;
}

float PumpController::cooldownRemainingSec(const DeviceConfig& cfg, uint32_t now_ms) const {
    if (state_ != PumpState::LockoutAutoShutoff ||
        cfg.lockout_mode != LockoutMode::AutoCooldown) {
        return 0.0f;
    }
    const uint32_t total_ms = static_cast<uint32_t>(cfg.cooldown_minutes * 60000.0f);
    const uint32_t elapsed_ms = static_cast<uint32_t>(now_ms - lockout_start_ms_);
    if (elapsed_ms >= total_ms) {
        return 0.0f;
    }
    return static_cast<float>(total_ms - elapsed_ms) / 1000.0f;
}

void PumpController::startRun(const PowerSample& sample, uint32_t now_ms) {
    run_start_ms_ = now_ms;
    run_start_epoch_ = platform_.utcEpochSec();
    run_energy_uwh_ = 0;
    sum_watts_ = 0.0;
    sum_voltage_ = 0.0;
    run_sample_count_ = 0;
    peak_watts_ = sample.active_power_w;
    peak_amps_ = sample.current_a;
    dry_run_start_ms_ = 0;
    dry_run_alerted_ = false;
    accumulateSample(sample);
    transitionTo(PumpState::Running);
}

void PumpController::accumulateSample(const PowerSample& sample) {
    if (!sample.valid) {
        return;
    }
    run_energy_uwh_ += sample.delta_uwh;
    sum_watts_ += static_cast<double>(sample.active_power_w);
    sum_voltage_ += static_cast<double>(sample.voltage_v);
    ++run_sample_count_;
    if (sample.active_power_w > peak_watts_) {
        peak_watts_ = sample.active_power_w;
    }
    if (sample.current_a > peak_amps_) {
        peak_amps_ = sample.current_a;
    }
}

void PumpController::finalizeSession(StopReason reason,
                                     const DeviceConfig& cfg,
                                     uint32_t now_ms) {
    SessionRecord rec{};
    rec.duration_sec = static_cast<float>(static_cast<uint32_t>(now_ms - run_start_ms_)) / 1000.0f;
    rec.end_epoch = platform_.utcEpochSec();
    rec.start_epoch = run_start_epoch_;

    // Backfill start_epoch if SNTP synced while pump was running!
    if (rec.start_epoch == 0 && rec.end_epoch > 0) {
        const uint64_t dur_whole = static_cast<uint64_t>(std::llround(rec.duration_sec));
        rec.start_epoch = (rec.end_epoch >= dur_whole) ? (rec.end_epoch - dur_whole) : 0;
    }
    rec.time_synced = (rec.end_epoch > 0);

    rec.energy_wh = static_cast<double>(run_energy_uwh_) / 1.0e6;
    if (run_sample_count_ > 0) {
        rec.avg_watts = static_cast<float>(sum_watts_ / static_cast<double>(run_sample_count_));
        rec.avg_voltage = static_cast<float>(sum_voltage_ / static_cast<double>(run_sample_count_));
    } else if (rec.duration_sec > 0.0f && rec.energy_wh > 0.0) {
        rec.avg_watts = static_cast<float>((rec.energy_wh * 3600.0) / rec.duration_sec);
    }
    rec.peak_watts = peak_watts_;
    rec.peak_amps = peak_amps_;
    rec.stop_reason = reason;

    ++session_seq_;
    if (rec.end_epoch > 0) {
        std::snprintf(rec.event_id,
                      sizeof(rec.event_id),
                      "%s-%llu-%lu",
                      cfg.device_id[0] ? cfg.device_id : "node",
                      static_cast<unsigned long long>(rec.end_epoch),
                      static_cast<unsigned long>(session_seq_));
    } else {
        const uint64_t up_sec = platform_.monotonicMs() / 1000ULL;
        std::snprintf(rec.event_id,
                      sizeof(rec.event_id),
                      "%s-b%lu-%llu-%lu",
                      cfg.device_id[0] ? cfg.device_id : "node",
                      static_cast<unsigned long>(boot_count_),
                      static_cast<unsigned long long>(up_sec),
                      static_cast<unsigned long>(session_seq_));
    }

    SPM_LOGI(&logger_, kTag, "Session %s dur=%.1fs energy=%.2fWh peak=%.1fW reason=%s",
             rec.event_id,
             static_cast<double>(rec.duration_sec),
             rec.energy_wh,
             static_cast<double>(rec.peak_watts),
             toString(reason));

    if (listener_ != nullptr) {
        listener_->onSessionCompleted(rec);
    }
}

void PumpController::checkMaxRuntime(const DeviceConfig& cfg, uint32_t now_ms) {
    if (!isRunning() || cfg.max_run_minutes <= 0.0f) {
        return;
    }
    const uint32_t max_run_ms = static_cast<uint32_t>(cfg.max_run_minutes * 60000.0f);
    const uint32_t elapsed_ms = static_cast<uint32_t>(now_ms - run_start_ms_);
    if (elapsed_ms >= max_run_ms) {
        // Immediate fail-safe auto-shutoff!
        actuator_.setState(false);
        lockout_start_ms_ = now_ms;
        finalizeSession(StopReason::AutoShutoffMaxTime, cfg, now_ms);
        transitionTo(PumpState::LockoutAutoShutoff);

        char msg[limits::kMaxMsgLen];
        std::snprintf(msg, sizeof(msg),
                      "Pump exceeded max runtime (%.1f min). Relay forced OFF and locked out.",
                      static_cast<double>(cfg.max_run_minutes));
        emitAlert(AlertType::AutoShutoffMaxTime, AlertSeverity::Critical, msg);
    }
}

void PumpController::checkCooldown(const DeviceConfig& cfg, uint32_t now_ms) {
    // Only LOCKOUT_AUTO_SHUTOFF supports AUTO_COOLDOWN; OVERCURRENT always requires manual reset.
    if (state_ != PumpState::LockoutAutoShutoff ||
        cfg.lockout_mode != LockoutMode::AutoCooldown) {
        return;
    }
    const uint32_t cooldown_ms = static_cast<uint32_t>(cfg.cooldown_minutes * 60000.0f);
    if (static_cast<uint32_t>(now_ms - lockout_start_ms_) >= cooldown_ms) {
        SPM_LOGI(&logger_, kTag, "Auto-cooldown complete (%.1f min); clearing lockout & restoring relay",
                 static_cast<double>(cfg.cooldown_minutes));
        overcurrent_start_ms_ = 0;
        transitionTo(PumpState::Idle);
        actuator_.setState(true);
    }
}

void PumpController::tick(const DeviceConfig& cfg, uint32_t now_ms) {
    checkMaxRuntime(cfg, now_ms);
    checkCooldown(cfg, now_ms);
}

void PumpController::update(const PowerSample& sample, const DeviceConfig& cfg, uint32_t now_ms) {
    // Always enforce cooldown/max-runtime timers first.
    checkCooldown(cfg, now_ms);

    if (isLockedOut()) {
        // Ensure relay stays strictly OFF during any lockout state.
        if (actuator_.getState()) {
            actuator_.setState(false);
        }
        return;
    }

    // Overcurrent protection (active whenever valid reading exceeds max_amps continuously).
    if (sample.valid && cfg.max_amps > 0.0f && sample.current_a >= cfg.max_amps) {
        if (overcurrent_start_ms_ == 0) {
            overcurrent_start_ms_ = now_ms;
        } else if (static_cast<uint32_t>(now_ms - overcurrent_start_ms_) >= cfg.overcurrent_ms) {
            actuator_.setState(false);
            lockout_start_ms_ = now_ms;
            if (isRunning()) {
                accumulateSample(sample);
                finalizeSession(StopReason::Overcurrent, cfg, now_ms);
            }
            transitionTo(PumpState::LockoutOvercurrent);

            char msg[limits::kMaxMsgLen];
            std::snprintf(msg, sizeof(msg),
                          "Overcurrent detected (%.2f A >= %.2f A). Relay forced OFF and locked out.",
                          static_cast<double>(sample.current_a),
                          static_cast<double>(cfg.max_amps));
            emitAlert(AlertType::Overcurrent, AlertSeverity::Critical, msg);
            return;
        }
    } else if (sample.valid) {
        overcurrent_start_ms_ = 0;
    }

    if (!sample.valid) {
        checkMaxRuntime(cfg, now_ms);
        return;
    }

    switch (state_) {
        case PumpState::Idle:
            if (actuator_.getState() && sample.active_power_w >= cfg.start_threshold_w) {
                debounce_start_ms_ = now_ms;
                if (cfg.start_debounce_ms == 0) {
                    startRun(sample, now_ms);
                } else {
                    transitionTo(PumpState::StartingDebounce);
                }
            }
            break;

        case PumpState::StartingDebounce:
            if (!actuator_.getState() || sample.active_power_w < cfg.start_threshold_w) {
                transitionTo(PumpState::Idle);
            } else if (static_cast<uint32_t>(now_ms - debounce_start_ms_) >= cfg.start_debounce_ms) {
                startRun(sample, now_ms);
            }
            break;

        case PumpState::Running:
            accumulateSample(sample);

            // Check auto-shutoff max runtime BEFORE normal stop debounce.
            checkMaxRuntime(cfg, now_ms);
            if (state_ != PumpState::Running) {
                break;
            }

            // Optional dry-run low-wattage alert while running.
            if (cfg.dry_run_min_watts > 0.0f &&
                sample.active_power_w > cfg.stop_threshold_w &&
                sample.active_power_w < cfg.dry_run_min_watts) {
                if (dry_run_start_ms_ == 0) {
                    dry_run_start_ms_ = now_ms;
                } else if (!dry_run_alerted_ &&
                           static_cast<uint32_t>(now_ms - dry_run_start_ms_) >= cfg.dry_run_ms) {
                    dry_run_alerted_ = true;
                    char msg[limits::kMaxMsgLen];
                    std::snprintf(msg, sizeof(msg),
                                  "Possible dry-run: running power %.1f W below %.1f W threshold.",
                                  static_cast<double>(sample.active_power_w),
                                  static_cast<double>(cfg.dry_run_min_watts));
                    emitAlert(AlertType::DryRun, AlertSeverity::Warning, msg);
                }
            } else {
                dry_run_start_ms_ = 0;
            }

            // Hysteresis stop detection.
            if (sample.active_power_w <= cfg.stop_threshold_w) {
                debounce_start_ms_ = now_ms;
                if (cfg.stop_debounce_ms == 0) {
                    finalizeSession(StopReason::Normal, cfg, now_ms);
                    transitionTo(PumpState::Idle);
                } else {
                    transitionTo(PumpState::StoppingDebounce);
                }
            }
            break;

        case PumpState::StoppingDebounce:
            accumulateSample(sample);
            checkMaxRuntime(cfg, now_ms);
            if (state_ != PumpState::StoppingDebounce) {
                break;
            }

            if (sample.active_power_w > cfg.stop_threshold_w) {
                transitionTo(PumpState::Running);
            } else if (static_cast<uint32_t>(now_ms - debounce_start_ms_) >= cfg.stop_debounce_ms) {
                finalizeSession(StopReason::Normal, cfg, now_ms);
                transitionTo(PumpState::Idle);
            }
            break;

        case PumpState::LockoutAutoShutoff:
        case PumpState::LockoutOvercurrent:
        case PumpState::SafeMode:
            break;
    }
}

bool PumpController::requestRelay(bool on, const DeviceConfig& cfg, uint32_t now_ms) {
    if (on && isLockedOut()) {
        SPM_LOGW(&logger_, kTag, "Rejected RELAY_ON while in %s", toString(state_));
        return false;
    }

    actuator_.setState(on);
    if (!on) {
        if (isRunning()) {
            finalizeSession(StopReason::ManualOff, cfg, now_ms);
            transitionTo(PumpState::Idle);
        } else if (state_ == PumpState::StartingDebounce) {
            transitionTo(PumpState::Idle);
        }
        overcurrent_start_ms_ = 0;
    }
    return true;
}

bool PumpController::resetLockout(bool reenergize_relay,
                                  const DeviceConfig& /*cfg*/,
                                  uint32_t /*now_ms*/) {
    if (!isLockedOut()) {
        if (reenergize_relay && !actuator_.getState()) {
            actuator_.setState(true);
        }
        return true;
    }
    SPM_LOGI(&logger_, kTag, "Clearing %s (relay=%s)",
             toString(state_), reenergize_relay ? "ON" : "OFF");
    overcurrent_start_ms_ = 0;
    dry_run_start_ms_ = 0;
    transitionTo(PumpState::Idle);
    actuator_.setState(reenergize_relay);
    return true;
}

void PumpController::restoreLockout(PumpState state, uint32_t now_ms) {
    if (state != PumpState::LockoutAutoShutoff && state != PumpState::LockoutOvercurrent) {
        return;
    }
    actuator_.setState(false);
    lockout_start_ms_ = now_ms;
    overcurrent_start_ms_ = 0;
    dry_run_start_ms_ = 0;
    state_ = state;
    SPM_LOGW(&logger_, kTag, "Restored %s across reboot (relay held OFF)", toString(state));
}

}  // namespace spm
