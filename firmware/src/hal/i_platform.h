#pragma once

// Pure Virtual HAL Interface: Platform / MCU Core Services
// ZERO Arduino / ESP / Vendor SDK headers allowed here.

#include <cstddef>
#include <cstdint>

#include "../core/types.h"

namespace spm {

class IPlatform {
public:
    virtual ~IPlatform() = default;

    // --- Monotonic Time ---
    // 32-bit monotonic milliseconds (wraps ~49.7 days; use unsigned delta arithmetic).
    virtual uint32_t millis() const = 0;
    // 64-bit monotonic microseconds.
    virtual uint64_t micros() const = 0;
    // 64-bit wrap-safe monotonic milliseconds.
    virtual uint64_t monotonicMs() const = 0;

    // --- Wall-Clock UTC Epoch & SNTP ---
    virtual bool isTimeSynced() const = 0;
    // Current UTC Unix timestamp in seconds, or 0 if not yet synced.
    virtual uint64_t utcEpochSec() const = 0;
    // Configure timezone (POSIX TZ string) and up to two SNTP servers.
    virtual void configureSntp(const char* tz_posix,
                               const char* server1,
                               const char* server2) = 0;
    // Request an asynchronous SNTP refresh (non-blocking).
    virtual void triggerSntpSync() = 0;
    // Optional fallback clock seed from backend server_epoch when UDP NTP is blocked.
    virtual void setUtcEpochFallback(uint64_t server_epoch_sec) = 0;
    // Local calendar keys (YYYYMMDD and YYYYMM) in configured timezone for daily/monthly rollups.
    // Returns false if wall-clock time is not yet synced.
    virtual bool getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const = 0;
    // Monday date key (YYYYMMDD) of the current local week for weekly rollups (0 if unsynced).
    virtual uint32_t getLocalWeekKey() const { return 0; }
    // Format local wall-clock time as "YYYY-MM-DD HH:MM:SS" in configured timezone.
    virtual bool formatLocalTime(char* out_buf, size_t buf_len) const {
        if (out_buf && buf_len > 0) out_buf[0] = '\0';
        return false;
    }
    // Local time components (hour 0..23, minute 0..59, wday 0=Sun..6=Sat, yyyymmdd) for schedules.
    virtual bool getLocalTimeParts(uint8_t& /*hour*/,
                                   uint8_t& /*minute*/,
                                   uint8_t& /*wday*/,
                                   uint32_t& /*yyyymmdd*/) const {
        return false;
    }

    // --- Watchdog ---
    virtual void watchdogInit(uint32_t timeout_ms) = 0;
    virtual void watchdogFeed() = 0;

    // --- Hardware Identity & Reset Diagnostics ---
    virtual ResetReason resetReason() const = 0;
    // Writes 4 uppercase hex chars from MAC (e.g., "A1B2") into out_buf.
    virtual void getMacSuffix(char* out_buf, size_t buf_len) const = 0;
    // Writes a stable default device ID (e.g., "s31-a1b2c3") into out_buf.
    virtual void getDefaultDeviceId(char* out_buf, size_t buf_len) const = 0;
    // Board identifier string (e.g., "sonoff_s31", "esp32_template").
    virtual const char* boardName() const = 0;

    // --- RTC Retention Memory (survives watchdog/crash/soft-reboot) ---
    virtual bool readRtcState(RtcBootState& out_state) const = 0;
    virtual bool writeRtcState(const RtcBootState& state) = 0;

    // --- Lifecycle & Memory Telemetry ---
    virtual void reboot() = 0;
    virtual void yield() = 0;
    virtual uint32_t freeHeapBytes() const = 0;
    virtual uint32_t maxAllocHeapBytes() const = 0;
    virtual uint8_t heapFragmentationPct() const = 0;
};

}  // namespace spm
