#include "esp8266_platform.h"

#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <sys/time.h>
#include <cstdio>
#include <cstdlib>
#include <ctime>

extern "C" {
#include <user_interface.h>
}

namespace spm::esp8266 {

// CRITICAL ESP8266 eboot rule: words 0..31 (first 128 bytes) of RTC user memory
// are reserved by Updater/eboot for struct eboot_command during OTA swap!
// Store RtcBootState starting at word offset 32 (byte 128) so SafeMode never clobbers OTA.
static constexpr uint32_t kRtcStateWordOffset = 32;

static_assert(sizeof(RtcBootState) % 4 == 0,
              "RtcBootState must be 4-byte aligned for ESP8266 RTC user memory");
static_assert(kRtcStateWordOffset * 4 >= 128,
              "RtcBootState must start after eboot_command (first 128 bytes)");
static_assert(kRtcStateWordOffset * 4 + sizeof(RtcBootState) <= 512,
              "RtcBootState must fit within ESP8266 512-byte RTC user memory");

Esp8266Platform::Esp8266Platform(const char* board_name)
    : board_name_(board_name ? board_name : "esp8266") {
    copyStr(tz_buf_, sizeof(tz_buf_), defaults::kTimezonePosix);
    copyStr(sntp1_buf_, sizeof(sntp1_buf_), defaults::kSntpServer1);
    copyStr(sntp2_buf_, sizeof(sntp2_buf_), defaults::kSntpServer2);
}

uint32_t Esp8266Platform::millis() const {
    return ::millis();
}

uint64_t Esp8266Platform::micros() const {
    return static_cast<uint64_t>(::micros64());
}

uint64_t Esp8266Platform::monotonicMs() const {
    const uint32_t now = ::millis();
    if (now < last_millis_) {
        ++millis_wraps_;
    }
    last_millis_ = now;
    return (static_cast<uint64_t>(millis_wraps_) << 32) | static_cast<uint64_t>(now);
}

bool Esp8266Platform::isTimeSynced() const {
    const time_t now = ::time(nullptr);
    if (now >= static_cast<time_t>(kMinValidEpoch)) {
        return true;
    }
    return fallback_epoch_base_ >= kMinValidEpoch;
}

uint64_t Esp8266Platform::utcEpochSec() const {
    const time_t now = ::time(nullptr);
    if (now >= static_cast<time_t>(kMinValidEpoch)) {
        return static_cast<uint64_t>(now);
    }
    if (fallback_epoch_base_ >= kMinValidEpoch) {
        const uint64_t elapsed_sec = (monotonicMs() - fallback_mono_ms_) / 1000ULL;
        return fallback_epoch_base_ + elapsed_sec;
    }
    return 0;
}

void Esp8266Platform::configureSntp(const char* tz_posix,
                                    const char* server1,
                                    const char* server2) {
    if (tz_posix && tz_posix[0] != '\0') {
        copyStr(tz_buf_, sizeof(tz_buf_), tz_posix);
    }
    if (server1 && server1[0] != '\0') {
        copyStr(sntp1_buf_, sizeof(sntp1_buf_), server1);
    }
    if (server2 && server2[0] != '\0') {
        copyStr(sntp2_buf_, sizeof(sntp2_buf_), server2);
    }
    ::setenv("TZ", tz_buf_, 1);
    ::tzset();
    ::configTime(tz_buf_, sntp1_buf_, sntp2_buf_, "time.nist.gov");
}

void Esp8266Platform::triggerSntpSync() {
    ::setenv("TZ", tz_buf_, 1);
    ::tzset();
    ::configTime(tz_buf_, sntp1_buf_, sntp2_buf_, "time.nist.gov");
}

void Esp8266Platform::setUtcEpochFallback(uint64_t server_epoch_sec) {
    if (server_epoch_sec >= kMinValidEpoch) {
        fallback_epoch_base_ = server_epoch_sec;
        fallback_mono_ms_ = monotonicMs();
        // Seed OS wall clock if SNTP hasn't synced yet so localtime_r / logs show local time immediately.
        if (::time(nullptr) < static_cast<time_t>(kMinValidEpoch)) {
            struct timeval tv {};
            tv.tv_sec = static_cast<time_t>(server_epoch_sec);
            tv.tv_usec = 0;
            ::settimeofday(&tv, nullptr);
        }
    }
}

bool Esp8266Platform::getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const {
    const uint64_t epoch = utcEpochSec();
    if (epoch < kMinValidEpoch) {
        return false;
    }
    const time_t t = static_cast<time_t>(epoch);
    struct tm local_tm {};
    ::localtime_r(&t, &local_tm);
    const uint32_t year = static_cast<uint32_t>(local_tm.tm_year + 1900);
    const uint32_t month = static_cast<uint32_t>(local_tm.tm_mon + 1);
    const uint32_t day = static_cast<uint32_t>(local_tm.tm_mday);
    out_yyyymm = year * 100u + month;
    out_yyyymmdd = out_yyyymm * 100u + day;
    return true;
}

uint32_t Esp8266Platform::getLocalWeekKey() const {
    const uint64_t epoch = utcEpochSec();
    if (epoch < kMinValidEpoch) {
        return 0;
    }
    const time_t t = static_cast<time_t>(epoch);
    struct tm local_tm {};
    ::localtime_r(&t, &local_tm);
    // Monday-anchored week key (YYYYMMDD of local Monday); noon avoids DST midnight edge cases.
    const int days_since_monday = (local_tm.tm_wday + 6) % 7;
    local_tm.tm_mday -= days_since_monday;
    local_tm.tm_hour = 12;
    local_tm.tm_min = 0;
    local_tm.tm_sec = 0;
    ::mktime(&local_tm);
    const uint32_t year = static_cast<uint32_t>(local_tm.tm_year + 1900);
    const uint32_t month = static_cast<uint32_t>(local_tm.tm_mon + 1);
    const uint32_t day = static_cast<uint32_t>(local_tm.tm_mday);
    return year * 10000u + month * 100u + day;
}

bool Esp8266Platform::formatLocalTime(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return false;
    const uint64_t epoch = utcEpochSec();
    if (epoch < kMinValidEpoch) {
        out_buf[0] = '\0';
        return false;
    }
    const time_t t = static_cast<time_t>(epoch);
    struct tm local_tm {};
    ::localtime_r(&t, &local_tm);
    std::snprintf(out_buf, buf_len, "%04d-%02d-%02d %02d:%02d:%02d",
                  local_tm.tm_year + 1900,
                  local_tm.tm_mon + 1,
                  local_tm.tm_mday,
                  local_tm.tm_hour,
                  local_tm.tm_min,
                  local_tm.tm_sec);
    return true;
}

bool Esp8266Platform::getLocalTimeParts(uint8_t& hour,
                                        uint8_t& minute,
                                        uint8_t& wday,
                                        uint32_t& yyyymmdd) const {
    const uint64_t epoch = utcEpochSec();
    if (epoch < kMinValidEpoch) {
        return false;
    }
    const time_t t = static_cast<time_t>(epoch);
    struct tm local_tm {};
    ::localtime_r(&t, &local_tm);
    hour = static_cast<uint8_t>(local_tm.tm_hour);
    minute = static_cast<uint8_t>(local_tm.tm_min);
    wday = static_cast<uint8_t>(local_tm.tm_wday);
    const uint32_t year = static_cast<uint32_t>(local_tm.tm_year + 1900);
    const uint32_t month = static_cast<uint32_t>(local_tm.tm_mon + 1);
    const uint32_t day = static_cast<uint32_t>(local_tm.tm_mday);
    yyyymmdd = year * 10000u + month * 100u + day;
    return true;
}

void Esp8266Platform::watchdogInit(uint32_t timeout_ms) {
    ESP.wdtEnable(timeout_ms);
}

void Esp8266Platform::watchdogFeed() {
    ESP.wdtFeed();
    ::yield();
}

ResetReason Esp8266Platform::resetReason() const {
    const rst_info* info = ESP.getResetInfoPtr();
    if (info == nullptr) {
        return ResetReason::Unknown;
    }
    switch (info->reason) {
        case REASON_DEFAULT_RST:      return ResetReason::PowerOn;
        case REASON_WDT_RST:          return ResetReason::HardwareWatchdog;
        case REASON_EXCEPTION_RST:    return ResetReason::Exception;
        case REASON_SOFT_WDT_RST:     return ResetReason::SoftwareWatchdog;
        case REASON_SOFT_RESTART:     return ResetReason::SoftwareRestart;
        case REASON_DEEP_SLEEP_AWAKE: return ResetReason::DeepSleepWake;
        case REASON_EXT_SYS_RST:      return ResetReason::ExternalReset;
        default:                      return ResetReason::Unknown;
    }
}

void Esp8266Platform::getMacSuffix(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return;
    uint8_t mac[6] = {};
    WiFi.macAddress(mac);
    std::snprintf(out_buf, buf_len, "%02X%02X", mac[4], mac[5]);
}

void Esp8266Platform::getDefaultDeviceId(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return;
    uint8_t mac[6] = {};
    WiFi.macAddress(mac);
    std::snprintf(out_buf, buf_len, "s31-%02x%02x%02x", mac[3], mac[4], mac[5]);
}

bool Esp8266Platform::readRtcState(RtcBootState& out_state) const {
    return ESP.rtcUserMemoryRead(kRtcStateWordOffset,
                                 reinterpret_cast<uint32_t*>(&out_state),
                                 sizeof(RtcBootState));
}

bool Esp8266Platform::writeRtcState(const RtcBootState& state) {
    RtcBootState copy = state;
    return ESP.rtcUserMemoryWrite(kRtcStateWordOffset,
                                  reinterpret_cast<uint32_t*>(&copy),
                                  sizeof(RtcBootState));
}

void Esp8266Platform::reboot() {
    ::delay(150);
    ESP.restart();
}

void Esp8266Platform::yield() {
    ::yield();
}

uint32_t Esp8266Platform::freeHeapBytes() const {
    return ESP.getFreeHeap();
}

uint32_t Esp8266Platform::maxAllocHeapBytes() const {
    return ESP.getMaxFreeBlockSize();
}

uint8_t Esp8266Platform::heapFragmentationPct() const {
    return ESP.getHeapFragmentation();
}

}  // namespace spm::esp8266
