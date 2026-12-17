#include "safe_mode.h"

#include <cstddef>

namespace spm {

namespace {
constexpr const char* kTag = "SAFE";
}  // namespace

SafeModeManager::SafeModeManager(IPlatform& platform, ILogger& logger)
    : platform_(platform), logger_(logger) {}

uint32_t SafeModeManager::computeCrc32(const RtcBootState& state) {
    // CRC-32 (IEEE 802.3) over all bytes before the trailing crc32 field.
    const uint8_t* data = reinterpret_cast<const uint8_t*>(&state);
    const size_t len = offsetof(RtcBootState, crc32);
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; ++bit) {
            if ((crc & 1u) != 0) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return ~crc;
}

void SafeModeManager::saveRtcState() {
    rtc_state_.magic = RtcBootState::kMagic;
    rtc_state_.crc32 = computeCrc32(rtc_state_);
    platform_.writeRtcState(rtc_state_);
}

bool SafeModeManager::evaluateAtBoot() {
    reset_reason_ = platform_.resetReason();
    RtcBootState stored{};
    const bool rtc_ok = platform_.readRtcState(stored) &&
                        stored.magic == RtcBootState::kMagic &&
                        stored.crc32 == computeCrc32(stored);

    if (!rtc_ok || reset_reason_ == ResetReason::PowerOn) {
        rtc_state_ = RtcBootState{};
        rtc_state_.consecutive_abnormal_boots = 0;
        rtc_state_.last_boot_uptime_sec = 0;
        rtc_state_.safe_mode_forced = 0;
        in_safe_mode_ = false;
        saveRtcState();
        SPM_LOGI(&logger_, kTag, "Cold boot (%s), crash counter reset", toString(reset_reason_));
        return false;
    }

    rtc_state_ = stored;

    // Determine whether previous boot failed abnormally or died inside the 30s stability window.
    const bool abnormal_reason = isAbnormalReset(reset_reason_);
    const bool rapid_reset = (rtc_state_.last_boot_uptime_sec < defaults::kSafeModeWindowSec) &&
                             (reset_reason_ != ResetReason::SoftwareRestart);

    if (abnormal_reason || rapid_reset) {
        ++rtc_state_.consecutive_abnormal_boots;
        SPM_LOGW(&logger_, kTag, "Abnormal/rapid reset (%s), count=%lu/%lu",
                 toString(reset_reason_),
                 static_cast<unsigned long>(rtc_state_.consecutive_abnormal_boots),
                 static_cast<unsigned long>(defaults::kSafeModeCrashThreshold));
    } else {
        // Intentional clean software restart after stable uptime.
        rtc_state_.consecutive_abnormal_boots = 0;
    }

    if (rtc_state_.safe_mode_forced != 0 ||
        rtc_state_.consecutive_abnormal_boots >= defaults::kSafeModeCrashThreshold) {
        in_safe_mode_ = true;
        rtc_state_.safe_mode_forced = 1;
        SPM_LOGE(&logger_, kTag, "ENTERING SAFE MODE (crashes=%lu, reason=%s)",
                 static_cast<unsigned long>(rtc_state_.consecutive_abnormal_boots),
                 toString(reset_reason_));
    } else {
        in_safe_mode_ = false;
    }

    // Mark current boot uptime as 0 until it survives 30s.
    rtc_state_.last_boot_uptime_sec = 0;
    saveRtcState();
    return in_safe_mode_;
}

void SafeModeManager::tick(uint32_t now_ms) {
    if (in_safe_mode_ || stability_marked_) {
        return;
    }
    if (now_ms >= defaults::kSafeModeWindowSec * 1000u) {
        stability_marked_ = true;
        rtc_state_.consecutive_abnormal_boots = 0;
        rtc_state_.last_boot_uptime_sec = defaults::kSafeModeWindowSec;
        rtc_state_.safe_mode_forced = 0;
        saveRtcState();
        SPM_LOGI(&logger_, kTag, "Boot stable (>=%lus); crash counter cleared",
                 static_cast<unsigned long>(defaults::kSafeModeWindowSec));
    }
}

void SafeModeManager::prepareCleanReboot() {
    rtc_state_.consecutive_abnormal_boots = 0;
    rtc_state_.last_boot_uptime_sec = defaults::kSafeModeWindowSec;
    rtc_state_.safe_mode_forced = 0;
    saveRtcState();
}

void SafeModeManager::clearSafeMode() {
    in_safe_mode_ = false;
    stability_marked_ = false;
    prepareCleanReboot();
}

}  // namespace spm
