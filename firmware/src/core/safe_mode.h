#pragma once

// 100% Portable C++17 Crash-Loop Detection & Safe Mode Orchestration
// ZERO Arduino / ESP headers.

#include <cstdint>

#include "../hal/i_logger.h"
#include "../hal/i_platform.h"
#include "types.h"

namespace spm {

class SafeModeManager {
public:
    SafeModeManager(IPlatform& platform, ILogger& logger);

    // Evaluates RTC retention boot history + MCU reset reason at early boot.
    // Returns true if device MUST stay in Safe Mode (>= 3 abnormal/rapid resets within 30s).
    bool evaluateAtBoot();

    // Call from main loop during normal mode. Once uptime >= 30s, clears crash counter in RTC RAM.
    void tick(uint32_t now_ms);

    // Call right before intentional clean reboots (OTA completion, user reboot) so they
    // never increment the crash-loop counter.
    void prepareCleanReboot();

    // Explicitly clears safe mode flag and resets crash counter.
    void clearSafeMode();

    bool isSafeMode() const { return in_safe_mode_; }
    uint32_t crashCount() const { return rtc_state_.consecutive_abnormal_boots; }
    ResetReason bootResetReason() const { return reset_reason_; }

    static uint32_t computeCrc32(const RtcBootState& state);

private:
    void saveRtcState();

    IPlatform& platform_;
    ILogger& logger_;
    RtcBootState rtc_state_{};
    ResetReason reset_reason_ = ResetReason::Unknown;
    bool in_safe_mode_ = false;
    bool stability_marked_ = false;
};

}  // namespace spm
