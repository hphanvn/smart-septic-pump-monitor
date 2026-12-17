#pragma once

// ESP8266 Diagnostic Log Sink implementing ILogger.
// NEVER prints to Serial / UART0 (reserved exclusively for CSE7766 on SONOFF S31).
// Stores logs in a 4 KB circular RAM ring buffer + optional non-blocking UDP streaming.

#include <WiFiUdp.h>

#include "../../hal/i_logger.h"

namespace spm::esp8266 {

class Esp8266Logger final : public ILogger {
public:
    void log(LogLevel level, const char* tag, const char* fmt, ...) override;
    void vlog(LogLevel level, const char* tag, const char* fmt, va_list args) override;

    void setMinLevel(LogLevel level) override { min_level_ = level; }
    void configureUdp(const char* host, uint16_t port) override;

    size_t readRingBuffer(char* out_buf, size_t buf_len) const override;
    void clearRingBuffer() override;

private:
    void appendBytes(const char* data, size_t len);
    static char levelChar(LogLevel level);

    char ring_[limits::kLogRingBufferBytes] = {};
    size_t head_ = 0;   // Next write position
    size_t count_ = 0;  // Valid bytes currently stored (<= kLogRingBufferBytes)
    LogLevel min_level_ = LogLevel::Info;

    char udp_host_[limits::kMaxHostLen] = {};
    uint16_t udp_port_ = 0;
    WiFiUDP udp_;
};

}  // namespace spm::esp8266
