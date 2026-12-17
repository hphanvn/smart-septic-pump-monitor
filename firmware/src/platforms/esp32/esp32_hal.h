#pragma once

// Compilable ESP32 / ESP32-C3 / ESP32-S3 Reference HAL Template
// Implements the EXACT same 9 pure virtual interfaces as platforms/esp8266/,
// demonstrating zero core business logic changes when porting to ESP32-family MCUs.

#if defined(PLATFORM_ESP32)

#include "../../hal/i_actuator.h"
#include "../../hal/i_indicator.h"
#include "../../hal/i_input.h"
#include "../../hal/i_logger.h"
#include "../../hal/i_network.h"
#include "../../hal/i_ota.h"
#include "../../hal/i_platform.h"
#include "../../hal/i_storage.h"

namespace spm::esp32 {

class Esp32Logger final : public ILogger {
public:
    void log(LogLevel level, const char* tag, const char* fmt, ...) override;
    void vlog(LogLevel level, const char* tag, const char* fmt, va_list args) override;
    void setMinLevel(LogLevel level) override { min_level_ = level; }
    void configureUdp(const char* host, uint16_t port) override;
    size_t readRingBuffer(char* out_buf, size_t buf_len) const override;
    void clearRingBuffer() override { head_ = count_ = 0; }

private:
    char ring_[limits::kLogRingBufferBytes] = {};
    size_t head_ = 0;
    size_t count_ = 0;
    LogLevel min_level_ = LogLevel::Info;
    char udp_host_[limits::kMaxHostLen] = {};
    uint16_t udp_port_ = 0;
};

class Esp32Platform final : public IPlatform {
public:
    explicit Esp32Platform(const char* board_name);

    uint32_t millis() const override;
    uint64_t micros() const override;
    uint64_t monotonicMs() const override;
    bool isTimeSynced() const override;
    uint64_t utcEpochSec() const override;
    void configureSntp(const char* tz_posix, const char* server1, const char* server2) override;
    void triggerSntpSync() override;
    void setUtcEpochFallback(uint64_t server_epoch_sec) override;
    bool getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const override;
    uint32_t getLocalWeekKey() const override;
    bool formatLocalTime(char* out_buf, size_t buf_len) const override;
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
    const char* board_name_;
    char tz_[limits::kMaxTzLen] = {};
    char sntp1_[64] = {};
    char sntp2_[64] = {};
    uint64_t fallback_epoch_ = 0;
    uint64_t fallback_mono_ms_ = 0;
};

class Esp32Actuator final : public IActuator {
public:
    Esp32Actuator(uint8_t pin, bool active_high) : pin_(pin), active_high_(active_high) {}
    bool begin(bool initial_state) override;
    void setState(bool on) override;
    bool getState() const override { return state_; }
    bool isInitialUsbSafeMode() const override { return false; }

private:
    uint8_t pin_;
    bool active_high_;
    bool state_ = false;
};

class Esp32Input final : public IInput {
public:
    Esp32Input(uint8_t pin, bool active_low) : pin_(pin), active_low_(active_low) {}
    bool begin() override;
    ButtonEvent poll(uint32_t now_ms) override;
    bool isPressed() const override { return stable_; }

private:
    uint8_t pin_;
    bool active_low_;
    bool stable_ = false;
    uint32_t press_start_ms_ = 0;
    bool hold3_ = false;
    bool hold10_ = false;
};

class Esp32Indicator final : public IIndicator {
public:
    Esp32Indicator(uint8_t pin, bool active_low) : pin_(pin), active_low_(active_low) {}
    bool begin() override;
    void setPattern(IndicatorPattern pattern) override { pattern_ = pattern; }
    IndicatorPattern getPattern() const override { return pattern_; }
    void update(uint32_t now_ms) override;

private:
    uint8_t pin_;
    bool active_low_;
    IndicatorPattern pattern_ = IndicatorPattern::Boot;
};

class Esp32Storage final : public IStorage {
public:
    bool begin() override;
    bool readText(const char* key, char* out_buf, size_t buf_len, size_t* out_read = nullptr) override;
    bool writeTextAtomic(const char* key, const char* data, size_t len) override;
    bool removeKey(const char* key) override;
    bool exists(const char* key) const override;
    bool queueInit(const char* queue_name, uint16_t max_items) override;
    bool queuePush(const char* queue_name, const char* record, size_t len) override;
    bool queuePeek(const char* queue_name, char* out_buf, size_t buf_len, size_t* out_len = nullptr) override;
    bool queuePop(const char* queue_name) override;
    uint16_t queueCount(const char* queue_name) const override { return count_; }
    bool queueReadRecent(const char* queue_name, uint16_t max_items, QueueVisitor visitor, void* ctx) override;
    uint32_t totalBytes() const override;
    uint32_t usedBytes() const override;

private:
    bool mounted_ = false;
    uint16_t count_ = 0;
};

class Esp32Ota final : public IOta {
public:
    bool beginPush(size_t expected_size, const char* expected_md5) override;
    bool writePushChunk(const uint8_t* data, size_t len) override;
    OtaResult endPush() override;
    void abortPush() override;
    OtaResult pullFromUrl(const OtaRequest& req,
                          const char* bearer_token,
                          TlsMode tls_mode,
                          const char* tls_ca_or_pin) override;
    OtaState state() const override { return state_; }
    uint8_t progressPct() const override { return progress_; }
    bool shouldRebootAfterOta() const override { return reboot_pending_; }
    void clearRebootFlag() override { reboot_pending_ = false; }

private:
    OtaState state_ = OtaState::Idle;
    uint8_t progress_ = 0;
    bool reboot_pending_ = false;
};

class Esp32Network final : public INetwork {
public:
    bool begin(const char* hostname, const char* ssid, const char* password) override;
    void setCredentials(const char* ssid, const char* password) override;
    void poll(uint32_t now_ms) override;
    NetworkState state() const override;
    bool isConnected() const override;
    int8_t rssiDbm() const override;
    void getIpAddress(char* out_buf, size_t buf_len) const override;
    bool startFallbackAp(const char* ap_ssid, bool rescue_mode) override;
    void stopFallbackAp() override;
    bool isFallbackApActive() const override { return ap_active_; }
    bool startLocalServer(ILocalHttpHandler* handler, IOta* ota, bool safe_mode_only) override;
    void enableArduinoOta(bool enabled, const char* hostname, const char* password) override;
    bool httpRequest(const HttpRequest& req, HttpResponse& resp) override;
    bool isHttpBusy() const override { return http_busy_; }

private:
    bool ap_active_ = false;
    bool ap_rescue_ = false;
    bool http_busy_ = false;
};

}  // namespace spm::esp32

#endif  // PLATFORM_ESP32
