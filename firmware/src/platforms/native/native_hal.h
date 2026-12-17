#pragma once

// Deterministic Fake/Mock HAL Implementations for Native Host Unit Testing (`pio test -e native`)
// Compiles on Linux/macOS/Windows with ZERO Arduino/ESP SDK dependencies.

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <deque>
#include <map>
#include <string>
#include <vector>

#include "../../boards/board_factory.h"
#include "../../drivers/meter_cse7766.h"
#include "../../drivers/meter_stub.h"

namespace spm::native {

class MockCse7766Transport final : public ICse7766Transport {
public:
    bool begin(uint32_t baud_rate) override {
        last_baud = baud_rate;
        began_ = true;
        return true;
    }
    int available() override { return static_cast<int>(rx_.size()); }
    int readByte() override {
        if (rx_.empty()) return -1;
        uint8_t b = rx_.front();
        rx_.pop_front();
        return b;
    }

    void pushBytes(const uint8_t* data, size_t len) {
        for (size_t i = 0; i < len; ++i) rx_.push_back(data[i]);
    }
    void pushByte(uint8_t b) { rx_.push_back(b); }
    bool began() const { return began_; }

    uint32_t last_baud = 0;

private:
    bool began_ = false;
    std::deque<uint8_t> rx_;
};

class NativeLogger final : public ILogger {
public:
    void log(LogLevel level, const char* tag, const char* fmt, ...) override;
    void vlog(LogLevel level, const char* tag, const char* fmt, va_list args) override;
    void setMinLevel(LogLevel level) override { min_level_ = level; }
    void configureUdp(const char* host, uint16_t port) override {
        udp_host_ = host ? host : "";
        udp_port_ = port;
    }
    size_t readRingBuffer(char* out_buf, size_t buf_len) const override;
    void clearRingBuffer() override { buffer_.clear(); }

    const std::string& logs() const { return buffer_; }

private:
    LogLevel min_level_ = LogLevel::Debug;
    std::string udp_host_;
    uint16_t udp_port_ = 0;
    std::string buffer_;
};

class NativePlatform final : public IPlatform {
public:
    uint32_t millis() const override { return static_cast<uint32_t>(now_ms_); }
    uint64_t micros() const override { return now_ms_ * 1000ULL; }
    uint64_t monotonicMs() const override { return now_ms_; }

    bool isTimeSynced() const override { return utc_epoch_ >= 1700000000ULL; }
    uint64_t utcEpochSec() const override { return utc_epoch_; }
    void configureSntp(const char* tz_posix, const char* /*s1*/, const char* /*s2*/) override {
        tz_ = tz_posix ? tz_posix : "";
    }
    void triggerSntpSync() override { ++sntp_sync_calls_; }
    void setUtcEpochFallback(uint64_t server_epoch_sec) override {
        if (utc_epoch_ == 0 && server_epoch_sec >= 1700000000ULL) {
            utc_epoch_ = server_epoch_sec;
        }
    }
    bool getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const override {
        if (!date_keys_valid_) return false;
        out_yyyymmdd = date_yyyymmdd_;
        out_yyyymm = date_yyyymm_;
        return true;
    }
    uint32_t getLocalWeekKey() const override { return week_key_; }
    bool formatLocalTime(char* out_buf, size_t buf_len) const override {
        if (!out_buf || buf_len == 0) return false;
        if (!isTimeSynced()) {
            out_buf[0] = '\0';
            return false;
        }
        copyStr(out_buf, buf_len, local_time_str_.empty() ? "2026-11-26 21:00:00" : local_time_str_.c_str());
        return true;
    }
    bool getLocalTimeParts(uint8_t& hour,
                           uint8_t& minute,
                           uint8_t& wday,
                           uint32_t& yyyymmdd) const override {
        if (!time_parts_valid_) return false;
        hour = local_hour_;
        minute = local_minute_;
        wday = local_wday_;
        yyyymmdd = date_yyyymmdd_;
        return true;
    }

    void watchdogInit(uint32_t timeout_ms) override { wdt_timeout_ms_ = timeout_ms; }
    void watchdogFeed() override { ++wdt_feeds_; }

    ResetReason resetReason() const override { return reset_reason_; }
    void getMacSuffix(char* out_buf, size_t buf_len) const override {
        copyStr(out_buf, buf_len, "BEEF");
    }
    void getDefaultDeviceId(char* out_buf, size_t buf_len) const override {
        copyStr(out_buf, buf_len, "native-test-01");
    }
    const char* boardName() const override { return "native_mock"; }

    bool readRtcState(RtcBootState& out_state) const override {
        if (!rtc_has_data_) return false;
        out_state = rtc_state_;
        return true;
    }
    bool writeRtcState(const RtcBootState& state) override {
        rtc_state_ = state;
        rtc_has_data_ = true;
        return true;
    }

    void reboot() override { ++reboot_count_; }
    void yield() override {}
    uint32_t freeHeapBytes() const override { return 32768; }
    uint32_t maxAllocHeapBytes() const override { return 28672; }
    uint8_t heapFragmentationPct() const override { return 5; }

    // Test controls
    void setMillis(uint64_t ms) { now_ms_ = ms; }
    void advanceMs(uint64_t delta_ms) {
        now_ms_ += delta_ms;
        if (utc_epoch_ > 0) {
            utc_epoch_ += delta_ms / 1000ULL;
        }
    }
    void setUtcEpoch(uint64_t epoch) { utc_epoch_ = epoch; }
    void setLocalDateKeys(uint32_t yyyymmdd, uint32_t yyyymm, bool valid = true) {
        date_yyyymmdd_ = yyyymmdd;
        date_yyyymm_ = yyyymm;
        date_keys_valid_ = valid;
    }
    void setLocalDate(uint32_t yyyymmdd, uint32_t yyyymm, uint32_t week_key = 0) {
        setLocalDateKeys(yyyymmdd, yyyymm, true);
        week_key_ = week_key;
    }
    void setLocalTimeStr(const char* s) { local_time_str_ = s ? s : ""; }
    void setLocalTimeParts(uint8_t hour, uint8_t minute, uint8_t wday, uint32_t yyyymmdd) {
        local_hour_ = hour;
        local_minute_ = minute;
        local_wday_ = wday;
        date_yyyymmdd_ = yyyymmdd;
        date_yyyymm_ = yyyymmdd / 100u;
        date_keys_valid_ = true;
        time_parts_valid_ = true;
    }
    void setResetReason(ResetReason r) { reset_reason_ = r; }
    void clearRtc() { rtc_has_data_ = false; }
    uint32_t rebootCount() const { return reboot_count_; }
    uint32_t wdtFeeds() const { return wdt_feeds_; }

private:
    uint64_t now_ms_ = 1000;
    uint64_t utc_epoch_ = 0;
    uint32_t date_yyyymmdd_ = 0;
    uint32_t date_yyyymm_ = 0;
    uint32_t week_key_ = 0;
    bool date_keys_valid_ = false;
    bool time_parts_valid_ = false;
    uint8_t local_hour_ = 0;
    uint8_t local_minute_ = 0;
    uint8_t local_wday_ = 0;
    std::string local_time_str_;
    std::string tz_;
    uint32_t sntp_sync_calls_ = 0;
    uint32_t wdt_timeout_ms_ = 0;
    uint32_t wdt_feeds_ = 0;
    ResetReason reset_reason_ = ResetReason::PowerOn;
    RtcBootState rtc_state_{};
    bool rtc_has_data_ = false;
    uint32_t reboot_count_ = 0;
};

class NativeActuator final : public IActuator {
public:
    bool begin(bool initial_state) override {
        state_ = usb_safe_mode_ ? false : initial_state;
        return true;
    }
    void setState(bool on) override {
        state_ = on;
        ++toggle_count_;
    }
    bool getState() const override { return state_; }
    bool isInitialUsbSafeMode() const override { return usb_safe_mode_; }

    void setUsbSafeMode(bool v) { usb_safe_mode_ = v; }
    uint32_t toggleCount() const { return toggle_count_; }

private:
    bool state_ = false;
    bool usb_safe_mode_ = false;
    uint32_t toggle_count_ = 0;
};

class NativeInput final : public IInput {
public:
    bool begin() override { return true; }
    ButtonEvent poll(uint32_t /*now_ms*/) override {
        ButtonEvent ev = pending_;
        pending_ = ButtonEvent::None;
        return ev;
    }
    bool isPressed() const override { return pressed_; }

    void injectEvent(ButtonEvent ev) { pending_ = ev; }

private:
    ButtonEvent pending_ = ButtonEvent::None;
    bool pressed_ = false;
};

class NativeIndicator final : public IIndicator {
public:
    bool begin() override { return true; }
    void setPattern(IndicatorPattern pattern) override { pattern_ = pattern; }
    IndicatorPattern getPattern() const override { return pattern_; }
    void update(uint32_t /*now_ms*/) override {}

private:
    IndicatorPattern pattern_ = IndicatorPattern::Off;
};

class NativeStorage final : public IStorage {
public:
    bool begin() override {
        mounted_ = true;
        return true;
    }
    bool readText(const char* key, char* out_buf, size_t buf_len, size_t* out_read = nullptr) override;
    bool writeTextAtomic(const char* key, const char* data, size_t len) override;
    bool removeKey(const char* key) override;
    bool exists(const char* key) const override;

    bool queueInit(const char* queue_name, uint16_t max_items) override;
    bool queuePush(const char* queue_name, const char* record, size_t len) override;
    bool queuePeek(const char* queue_name, char* out_buf, size_t buf_len, size_t* out_len = nullptr) override;
    bool queuePop(const char* queue_name) override;
    uint16_t queueCount(const char* queue_name) const override;
    bool queueReadRecent(const char* queue_name, uint16_t max_items, QueueVisitor visitor, void* ctx) override;

    uint32_t totalBytes() const override { return 1048576; }
    uint32_t usedBytes() const override { return 4096; }

    uint32_t kvWriteCount(const char* key) const;

private:
    struct QueueData {
        uint16_t max_items = 500;
        std::deque<std::string> items;
    };

    bool mounted_ = false;
    std::map<std::string, std::string> kv_;
    std::map<std::string, uint32_t> kv_writes_;
    std::map<std::string, QueueData> queues_;
};

struct RecordedHttpRequest {
    std::string method;
    std::string url;
    std::string bearer_token;
    std::string body;
};

struct QueuedHttpResponse {
    int16_t status_code = 200;
    std::string body = "{\"ok\":true}";
    bool transport_ok = true;
};

class NativeNetwork final : public INetwork {
public:
    using MockResponder = int16_t (*)(const HttpRequest& req, std::string& out_body, void* ctx);

    bool begin(const char* /*hostname*/, const char* /*ssid*/, const char* /*password*/) override {
        return true;
    }
    void setCredentials(const char* /*ssid*/, const char* /*password*/) override {}
    void poll(uint32_t /*now_ms*/) override {}

    NetworkState state() const override {
        if (ap_active_) return ap_rescue_ ? NetworkState::ApRescue : NetworkState::ApProvisioning;
        return connected_ ? NetworkState::Connected : NetworkState::Disconnected;
    }
    bool isConnected() const override { return connected_; }
    int8_t rssiDbm() const override { return connected_ ? -55 : 0; }
    void getIpAddress(char* out_buf, size_t buf_len) const override {
        copyStr(out_buf, buf_len, connected_ ? "192.168.1.99" : "192.168.4.1");
    }

    bool startFallbackAp(const char* ap_ssid, bool rescue_mode) override {
        ap_active_ = true;
        ap_rescue_ = rescue_mode;
        ap_ssid_ = ap_ssid ? ap_ssid : "";
        return true;
    }
    void stopFallbackAp() override { ap_active_ = false; }
    bool isFallbackApActive() const override { return ap_active_; }

    bool startLocalServer(ILocalHttpHandler* handler, IOta* /*ota*/, bool safe_mode_only) override {
        handler_ = handler;
        server_safe_mode_only_ = safe_mode_only;
        return true;
    }
    void enableArduinoOta(bool /*enabled*/, const char* /*hostname*/, const char* /*password*/) override {}

    bool httpRequest(const HttpRequest& req, HttpResponse& resp) override;
    bool isHttpBusy() const override { return false; }

    void configureMqtt(const MqttConfig& cfg, IMqttCommandHandler* handler) override {
        mqtt_enabled_ = cfg.enabled;
        mqtt_handler_ = handler;
    }
    bool publishMqttState(const char* json_payload) override {
        if (!mqtt_enabled_ || !connected_ || !json_payload) return false;
        mqtt_publishes.emplace_back(json_payload);
        return true;
    }
    bool isMqttConnected() const override { return mqtt_enabled_ && connected_; }
    void injectMqttCommand(const char* payload) {
        if (mqtt_handler_ && payload) mqtt_handler_->onMqttRelayCommand(payload);
    }

    // Test controls
    void setConnected(bool c) { connected_ = c; }
    void setResponder(MockResponder fn, void* ctx = nullptr) {
        responder_ = fn;
        responder_ctx_ = ctx;
    }
    const std::vector<RecordedHttpRequest>& recordedRequests() const { return requests; }
    void clearRecordedRequests() { requests.clear(); }
    const std::string& apSsid() const { return ap_ssid_; }
    bool serverSafeModeOnly() const { return server_safe_mode_only_; }

    std::deque<QueuedHttpResponse> next_responses;
    std::vector<RecordedHttpRequest> requests;
    std::vector<std::string> mqtt_publishes;

private:
    bool connected_ = true;
    bool mqtt_enabled_ = false;
    IMqttCommandHandler* mqtt_handler_ = nullptr;
    bool ap_active_ = false;
    bool ap_rescue_ = false;
    std::string ap_ssid_;
    ILocalHttpHandler* handler_ = nullptr;
    bool server_safe_mode_only_ = false;
    MockResponder responder_ = nullptr;
    void* responder_ctx_ = nullptr;
};

class NativeOta final : public IOta {
public:
    bool beginPush(size_t /*expected_size*/, const char* /*expected_md5*/) override {
        state_ = OtaState::Flashing;
        return true;
    }
    bool writePushChunk(const uint8_t* /*data*/, size_t len) override {
        bytes_ += len;
        return true;
    }
    OtaResult endPush() override {
        state_ = OtaState::Succeeded;
        reboot_pending_ = true;
        return OtaResult{true, static_cast<uint32_t>(bytes_), "OK"};
    }
    void abortPush() override { state_ = OtaState::Idle; }

    OtaResult pullFromUrl(const OtaRequest& req,
                          const char* /*bearer_token*/,
                          TlsMode /*tls_mode*/,
                          const char* /*tls_ca_or_pin*/) override {
        last_pull_req_ = req;
        ++pull_calls_;
        if (pull_succeeds_) {
            state_ = OtaState::Succeeded;
            reboot_pending_ = true;
            return OtaResult{true, 512000, "Mock OTA verified"};
        }
        state_ = OtaState::Failed;
        return OtaResult{false, 0, "Mock OTA failure"};
    }

    OtaState state() const override { return state_; }
    uint8_t progressPct() const override { return state_ == OtaState::Succeeded ? 100 : 0; }
    bool shouldRebootAfterOta() const override { return reboot_pending_; }
    void clearRebootFlag() override { reboot_pending_ = false; }

    void setPullSucceeds(bool ok) { pull_succeeds_ = ok; }
    uint32_t pullCalls() const { return pull_calls_; }
    const OtaRequest& lastPullRequest() const { return last_pull_req_; }

private:
    OtaState state_ = OtaState::Idle;
    size_t bytes_ = 0;
    bool reboot_pending_ = false;
    bool pull_succeeds_ = true;
    uint32_t pull_calls_ = 0;
    OtaRequest last_pull_req_{};
};

// Convenience test harness bundling all 9 fake HALs into a BoardContext.
struct NativeTestHarness {
    NativePlatform platform;
    MeterStub meter;
    NativeActuator actuator;
    NativeInput input;
    NativeIndicator indicator;
    NativeStorage storage;
    NativeNetwork network;
    NativeOta ota;
    NativeLogger logger;
    board::BoardContext ctx{
        platform,
        meter,
        actuator,
        input,
        indicator,
        storage,
        network,
        ota,
        logger,
    };

    NativeTestHarness() { storage.begin(); }
};

}  // namespace spm::native
