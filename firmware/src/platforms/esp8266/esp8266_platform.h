#pragma once

// ESP8266 Implementation of IPlatform (Monotonic Time, SNTP, Watchdog, RTC RAM, Heap Stats)

#include "../../hal/i_platform.h"

namespace spm::esp8266 {

class Esp8266Platform final : public IPlatform {
public:
    explicit Esp8266Platform(const char* board_name);

    uint32_t millis() const override;
    uint64_t micros() const override;
    uint64_t monotonicMs() const override;

    bool isTimeSynced() const override;
    uint64_t utcEpochSec() const override;
    void configureSntp(const char* tz_posix,
                       const char* server1,
                       const char* server2) override;
    void triggerSntpSync() override;
    void setUtcEpochFallback(uint64_t server_epoch_sec) override;
    bool getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const override;
    uint32_t getLocalWeekKey() const override;
    bool formatLocalTime(char* out_buf, size_t buf_len) const override;
    bool getLocalTimeParts(uint8_t& hour,
                           uint8_t& minute,
                           uint8_t& wday,
                           uint32_t& yyyymmdd) const override;

    void watchdogInit(uint32_t timeout_ms) override;
    void watchdogFeed() override;

    ResetReason resetReason() const override;
    void getMacSuffix(char* out_buf, size_t buf_len) const override;
    void getDefaultDeviceId(char* out_buf, size_t buf_len) const override;
    const char* boardName() const override { return board_name_; }

    bool readRtcState(RtcBootState& out_state) const override;
    bool writeRtcState(const RtcBootState& state) override;

    void reboot() override;
    void yield() override;
    uint32_t freeHeapBytes() const override;
    uint32_t maxAllocHeapBytes() const override;
    uint8_t heapFragmentationPct() const override;

private:
    static constexpr uint64_t kMinValidEpoch = 1700000000ULL;

    const char* board_name_;
    // Persistent storage for lwIP SNTP pointers (configTime retains raw pointers on ESP8266).
    char tz_buf_[limits::kMaxTzLen] = {};
    char sntp1_buf_[64] = {};
    char sntp2_buf_[64] = {};

    mutable uint32_t last_millis_ = 0;
    mutable uint32_t millis_wraps_ = 0;

    uint64_t fallback_epoch_base_ = 0;
    uint64_t fallback_mono_ms_ = 0;
};

}  // namespace spm::esp8266
