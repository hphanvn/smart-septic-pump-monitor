#if defined(PLATFORM_ESP32)

#include "esp32_hal.h"

#include <Arduino.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include <Update.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <esp_timer.h>

namespace spm::esp32 {

// RTC_NOINIT_ATTR retains crash-loop boot counter across ESP32 WDT/panic resets.
RTC_NOINIT_ATTR static RtcBootState g_esp32_rtc_state;

void Esp32Logger::configureUdp(const char* host, uint16_t port) {
    copyStr(udp_host_, sizeof(udp_host_), host);
    udp_port_ = port;
}

void Esp32Logger::log(LogLevel level, const char* tag, const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vlog(level, tag, fmt, args);
    va_end(args);
}

void Esp32Logger::vlog(LogLevel level, const char* tag, const char* fmt, va_list args) {
    if (static_cast<uint8_t>(level) > static_cast<uint8_t>(min_level_)) return;
    char line[216];
    int n = 0;
    const time_t now_ep = ::time(nullptr);
    if (now_ep >= 1700000000L) {
        struct tm ltm {};
        ::localtime_r(&now_ep, &ltm);
        n = std::snprintf(line, sizeof(line), "[%04d-%02d-%02d %02d:%02d:%02d][%s] ",
                          ltm.tm_year + 1900, ltm.tm_mon + 1, ltm.tm_mday,
                          ltm.tm_hour, ltm.tm_min, ltm.tm_sec, tag ? tag : "SYS");
    } else {
        const unsigned long ms = static_cast<unsigned long>(::millis());
        n = std::snprintf(line, sizeof(line), "[+%04lu.%lus][%s] ",
                          ms / 1000ul, (ms % 1000ul) / 100ul, tag ? tag : "SYS");
    }
    if (n < 0) return;
    size_t pos = static_cast<size_t>(n);
    int m = std::vsnprintf(line + pos, sizeof(line) - pos - 2, fmt ? fmt : "", args);
    if (m > 0) {
        size_t avail = sizeof(line) - pos - 2;
        pos += (static_cast<size_t>(m) < avail) ? static_cast<size_t>(m) : avail;
    }
    line[pos++] = '\n';
    for (size_t i = 0; i < pos; ++i) {
        ring_[head_] = line[i];
        head_ = (head_ + 1) % sizeof(ring_);
        if (count_ < sizeof(ring_)) ++count_;
    }
}

size_t Esp32Logger::readRingBuffer(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return 0;
    const size_t n = (count_ < buf_len - 1) ? count_ : (buf_len - 1);
    const size_t start = (head_ + sizeof(ring_) - n) % sizeof(ring_);
    const size_t first = (start + n <= sizeof(ring_)) ? n : (sizeof(ring_) - start);
    std::memcpy(out_buf, ring_ + start, first);
    if (first < n) std::memcpy(out_buf + first, ring_, n - first);
    out_buf[n] = '\0';
    return n;
}

Esp32Platform::Esp32Platform(const char* board_name)
    : board_name_(board_name ? board_name : "esp32") {
    copyStr(tz_, sizeof(tz_), defaults::kTimezonePosix);
    copyStr(sntp1_, sizeof(sntp1_), defaults::kSntpServer1);
    copyStr(sntp2_, sizeof(sntp2_), defaults::kSntpServer2);
}

uint32_t Esp32Platform::millis() const { return ::millis(); }
uint64_t Esp32Platform::micros() const { return static_cast<uint64_t>(::esp_timer_get_time()); }
uint64_t Esp32Platform::monotonicMs() const { return micros() / 1000ULL; }

bool Esp32Platform::isTimeSynced() const {
    return ::time(nullptr) >= 1700000000L || fallback_epoch_ >= 1700000000ULL;
}

uint64_t Esp32Platform::utcEpochSec() const {
    const time_t now = ::time(nullptr);
    if (now >= 1700000000L) return static_cast<uint64_t>(now);
    if (fallback_epoch_ >= 1700000000ULL) {
        return fallback_epoch_ + (monotonicMs() - fallback_mono_ms_) / 1000ULL;
    }
    return 0;
}

void Esp32Platform::configureSntp(const char* tz_posix, const char* server1, const char* server2) {
    if (tz_posix) copyStr(tz_, sizeof(tz_), tz_posix);
    if (server1) copyStr(sntp1_, sizeof(sntp1_), server1);
    if (server2) copyStr(sntp2_, sizeof(sntp2_), server2);
    ::configTzTime(tz_, sntp1_, sntp2_);
}

void Esp32Platform::triggerSntpSync() { ::configTzTime(tz_, sntp1_, sntp2_); }

void Esp32Platform::setUtcEpochFallback(uint64_t server_epoch_sec) {
    if (server_epoch_sec >= 1700000000ULL) {
        fallback_epoch_ = server_epoch_sec;
        fallback_mono_ms_ = monotonicMs();
    }
}

bool Esp32Platform::getLocalDateKeys(uint32_t& out_yyyymmdd, uint32_t& out_yyyymm) const {
    const uint64_t ep = utcEpochSec();
    if (ep < 1700000000ULL) return false;
    const time_t t = static_cast<time_t>(ep);
    struct tm tm_buf {};
    ::localtime_r(&t, &tm_buf);
    out_yyyymm = static_cast<uint32_t>((tm_buf.tm_year + 1900) * 100 + (tm_buf.tm_mon + 1));
    out_yyyymmdd = out_yyyymm * 100u + static_cast<uint32_t>(tm_buf.tm_mday);
    return true;
}

uint32_t Esp32Platform::getLocalWeekKey() const {
    const uint64_t ep = utcEpochSec();
    if (ep < 1700000000ULL) return 0;
    const time_t t = static_cast<time_t>(ep);
    struct tm tm_buf {};
    ::localtime_r(&t, &tm_buf);
    tm_buf.tm_mday -= (tm_buf.tm_wday + 6) % 7;
    tm_buf.tm_hour = 12;
    tm_buf.tm_min = 0;
    tm_buf.tm_sec = 0;
    ::mktime(&tm_buf);
    return static_cast<uint32_t>((tm_buf.tm_year + 1900) * 10000 +
                                 (tm_buf.tm_mon + 1) * 100 + tm_buf.tm_mday);
}

bool Esp32Platform::formatLocalTime(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return false;
    const uint64_t ep = utcEpochSec();
    if (ep < 1700000000ULL) {
        out_buf[0] = '\0';
        return false;
    }
    const time_t t = static_cast<time_t>(ep);
    struct tm tm_buf {};
    ::localtime_r(&t, &tm_buf);
    std::snprintf(out_buf, buf_len, "%04d-%02d-%02d %02d:%02d:%02d",
                  tm_buf.tm_year + 1900, tm_buf.tm_mon + 1, tm_buf.tm_mday,
                  tm_buf.tm_hour, tm_buf.tm_min, tm_buf.tm_sec);
    return true;
}

void Esp32Platform::watchdogInit(uint32_t timeout_ms) {
    esp_task_wdt_init((timeout_ms + 999u) / 1000u, true);
    esp_task_wdt_add(nullptr);
}

void Esp32Platform::watchdogFeed() { esp_task_wdt_reset(); }

ResetReason Esp32Platform::resetReason() const {
    switch (esp_reset_reason()) {
        case ESP_RST_POWERON:  return ResetReason::PowerOn;
        case ESP_RST_PANIC:    return ResetReason::Exception;
        case ESP_RST_INT_WDT:
        case ESP_RST_TASK_WDT:
        case ESP_RST_WDT:      return ResetReason::HardwareWatchdog;
        case ESP_RST_SW:       return ResetReason::SoftwareRestart;
        case ESP_RST_DEEPSLEEP:return ResetReason::DeepSleepWake;
        case ESP_RST_BROWNOUT: return ResetReason::Brownout;
        case ESP_RST_EXT:      return ResetReason::ExternalReset;
        default:               return ResetReason::Unknown;
    }
}

void Esp32Platform::getMacSuffix(char* out_buf, size_t buf_len) const {
    uint8_t mac[6] = {};
    WiFi.macAddress(mac);
    std::snprintf(out_buf, buf_len, "%02X%02X", mac[4], mac[5]);
}

void Esp32Platform::getDefaultDeviceId(char* out_buf, size_t buf_len) const {
    uint8_t mac[6] = {};
    WiFi.macAddress(mac);
    std::snprintf(out_buf, buf_len, "esp32-%02x%02x%02x", mac[3], mac[4], mac[5]);
}

bool Esp32Platform::readRtcState(RtcBootState& out_state) const {
    out_state = g_esp32_rtc_state;
    return true;
}

bool Esp32Platform::writeRtcState(const RtcBootState& state) {
    g_esp32_rtc_state = state;
    return true;
}

void Esp32Platform::reboot() { ESP.restart(); }
void Esp32Platform::yield() { ::yield(); }
uint32_t Esp32Platform::freeHeapBytes() const { return ESP.getFreeHeap(); }
uint32_t Esp32Platform::maxAllocHeapBytes() const { return ESP.getMaxAllocHeap(); }
uint8_t Esp32Platform::heapFragmentationPct() const {
    const uint32_t free_b = ESP.getFreeHeap();
    const uint32_t max_b = ESP.getMaxAllocHeap();
    if (free_b == 0 || max_b >= free_b) return 0;
    return static_cast<uint8_t>(100u - (max_b * 100u / free_b));
}

bool Esp32Actuator::begin(bool initial_state) {
    pinMode(pin_, OUTPUT);
    setState(initial_state);
    return true;
}

void Esp32Actuator::setState(bool on) {
    state_ = on;
    digitalWrite(pin_, (on == active_high_) ? HIGH : LOW);
}

bool Esp32Input::begin() {
    pinMode(pin_, active_low_ ? INPUT_PULLUP : INPUT);
    return true;
}

ButtonEvent Esp32Input::poll(uint32_t now_ms) {
    const bool pressed = active_low_ ? (digitalRead(pin_) == LOW) : (digitalRead(pin_) == HIGH);
    if (pressed && !stable_) {
        stable_ = true;
        press_start_ms_ = now_ms;
        hold3_ = hold10_ = false;
    } else if (!pressed && stable_) {
        stable_ = false;
        if (!hold3_ && !hold10_) return ButtonEvent::ShortPress;
    } else if (stable_) {
        const uint32_t held = static_cast<uint32_t>(now_ms - press_start_ms_);
        if (!hold10_ && held >= 10000u) { hold10_ = hold3_ = true; return ButtonEvent::Hold10s; }
        if (!hold3_ && held >= 3000u) { hold3_ = true; return ButtonEvent::Hold3s; }
    }
    return ButtonEvent::None;
}

bool Esp32Indicator::begin() {
    pinMode(pin_, OUTPUT);
    return true;
}

void Esp32Indicator::update(uint32_t now_ms) {
    const bool on = (pattern_ == IndicatorPattern::Running) ||
                    (pattern_ != IndicatorPattern::Off && ((now_ms / 500u) % 2u == 0));
    digitalWrite(pin_, (on != active_low_) ? HIGH : LOW);
}

bool Esp32Storage::begin() {
    mounted_ = LittleFS.begin(true);
    return mounted_;
}

bool Esp32Storage::readText(const char* key, char* out_buf, size_t buf_len, size_t* out_read) {
    if (!mounted_ || !key || !out_buf || buf_len == 0) return false;
    char path[64];
    std::snprintf(path, sizeof(path), "/%s.json", key);
    File f = LittleFS.open(path, FILE_READ);
    if (!f || f.size() >= buf_len) { if (f) f.close(); return false; }
    const size_t n = f.readBytes(out_buf, f.size());
    f.close();
    out_buf[n] = '\0';
    if (out_read) *out_read = n;
    return true;
}

bool Esp32Storage::writeTextAtomic(const char* key, const char* data, size_t len) {
    if (!mounted_ || !key || !data) return false;
    char tmp[64], fin[64];
    std::snprintf(tmp, sizeof(tmp), "/%s.tmp", key);
    std::snprintf(fin, sizeof(fin), "/%s.json", key);
    File f = LittleFS.open(tmp, FILE_WRITE);
    if (!f) return false;
    const size_t n = f.write(reinterpret_cast<const uint8_t*>(data), len);
    f.flush();
    f.close();
    return (n == len) && LittleFS.rename(tmp, fin);
}

bool Esp32Storage::removeKey(const char* key) {
    char path[64];
    std::snprintf(path, sizeof(path), "/%s.json", key ? key : "");
    return LittleFS.remove(path);
}

bool Esp32Storage::exists(const char* key) const {
    char path[64];
    std::snprintf(path, sizeof(path), "/%s.json", key ? key : "");
    return LittleFS.exists(path);
}

bool Esp32Storage::queueInit(const char*, uint16_t) { return mounted_; }
bool Esp32Storage::queuePush(const char*, const char*, size_t) { ++count_; return mounted_; }
bool Esp32Storage::queuePeek(const char*, char*, size_t, size_t*) { return false; }
bool Esp32Storage::queuePop(const char*) { if (count_ > 0) --count_; return true; }
bool Esp32Storage::queueReadRecent(const char*, uint16_t, QueueVisitor, void*) { return true; }
uint32_t Esp32Storage::totalBytes() const { return mounted_ ? LittleFS.totalBytes() : 0; }
uint32_t Esp32Storage::usedBytes() const { return mounted_ ? LittleFS.usedBytes() : 0; }

bool Esp32Ota::beginPush(size_t expected_size, const char* expected_md5) {
    if (!Update.begin(expected_size > 0 ? expected_size : UPDATE_SIZE_UNKNOWN)) {
        state_ = OtaState::Failed;
        return false;
    }
    if (expected_md5 && std::strlen(expected_md5) == 32) Update.setMD5(expected_md5);
    state_ = OtaState::Flashing;
    return true;
}

bool Esp32Ota::writePushChunk(const uint8_t* data, size_t len) {
    return Update.write(const_cast<uint8_t*>(data), len) == len;
}

OtaResult Esp32Ota::endPush() {
    const bool ok = Update.end(true);
    state_ = ok ? OtaState::Succeeded : OtaState::Failed;
    reboot_pending_ = ok;
    return OtaResult{ok, 0, ok ? "OK" : "Update.end failed"};
}

void Esp32Ota::abortPush() { Update.abort(); state_ = OtaState::Idle; }

OtaResult Esp32Ota::pullFromUrl(const OtaRequest& req, const char*, TlsMode, const char*) {
    // Template placeholder: mirror Esp8266Ota::pullFromUrl using HTTPClient + mbedTLS SHA-256 + Update.
    return OtaResult{false, 0, req.url[0] ? "ESP32 Pull OTA template stub" : "Empty URL"};
}

bool Esp32Network::begin(const char* hostname, const char* ssid, const char* password) {
    WiFi.setHostname(hostname ? hostname : "pump-esp32");
    if (ssid && ssid[0]) {
        WiFi.mode(WIFI_STA);
        WiFi.begin(ssid, password ? password : "");
    }
    return true;
}

void Esp32Network::setCredentials(const char* ssid, const char* password) {
    if (ssid && ssid[0]) WiFi.begin(ssid, password ? password : "");
}

void Esp32Network::poll(uint32_t) {}

NetworkState Esp32Network::state() const {
    if (ap_active_) return ap_rescue_ ? NetworkState::ApRescue : NetworkState::ApProvisioning;
    return isConnected() ? NetworkState::Connected : NetworkState::Connecting;
}

bool Esp32Network::isConnected() const { return WiFi.status() == WL_CONNECTED; }
int8_t Esp32Network::rssiDbm() const { return isConnected() ? static_cast<int8_t>(WiFi.RSSI()) : 0; }

void Esp32Network::getIpAddress(char* out_buf, size_t buf_len) const {
    const IPAddress ip = isConnected() ? WiFi.localIP() : WiFi.softAPIP();
    std::snprintf(out_buf, buf_len, "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
}

bool Esp32Network::startFallbackAp(const char* ap_ssid, bool rescue_mode) {
    ap_rescue_ = rescue_mode;
    ap_active_ = WiFi.softAP(ap_ssid ? ap_ssid : "PumpNode-ESP32");
    return ap_active_;
}

void Esp32Network::stopFallbackAp() { WiFi.softAPdisconnect(true); ap_active_ = false; }
bool Esp32Network::startLocalServer(ILocalHttpHandler*, IOta*, bool) { return true; }
void Esp32Network::enableArduinoOta(bool, const char*, const char*) {}

bool Esp32Network::httpRequest(const HttpRequest& req, HttpResponse& resp) {
    if (!isConnected() || !req.url || http_busy_) return false;
    http_busy_ = true;
    HTTPClient http;
    http.setTimeout(req.timeout_ms);
    if (!http.begin(String(req.url))) { http_busy_ = false; return false; }
    if (req.content_type) http.addHeader("Content-Type", req.content_type);
    if (req.bearer_token && req.bearer_token[0]) {
        char auth[limits::kMaxTokenLen + 16];
        std::snprintf(auth, sizeof(auth), "Bearer %s", req.bearer_token);
        http.addHeader("Authorization", auth);
    }
    const int code = http.POST(reinterpret_cast<uint8_t*>(const_cast<char*>(req.body ? req.body : "")),
                               req.body_len);
    resp.status_code = static_cast<int16_t>(code);
    resp.transport_ok = (code > 0);
    http.end();
    http_busy_ = false;
    return resp.transport_ok;
}

}  // namespace spm::esp32

#endif  // PLATFORM_ESP32
