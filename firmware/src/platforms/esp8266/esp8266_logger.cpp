#include "esp8266_logger.h"

#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <cstdio>
#include <cstring>
#include <ctime>

namespace spm::esp8266 {

char Esp8266Logger::levelChar(LogLevel level) {
    switch (level) {
        case LogLevel::Error: return 'E';
        case LogLevel::Warn:  return 'W';
        case LogLevel::Info:  return 'I';
        case LogLevel::Debug: return 'D';
        default:              return '?';
    }
}

void Esp8266Logger::configureUdp(const char* host, uint16_t port) {
    copyStr(udp_host_, sizeof(udp_host_), host);
    udp_port_ = port;
}

void Esp8266Logger::log(LogLevel level, const char* tag, const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vlog(level, tag, fmt, args);
    va_end(args);
}

void Esp8266Logger::vlog(LogLevel level, const char* tag, const char* fmt, va_list args) {
    if (static_cast<uint8_t>(level) > static_cast<uint8_t>(min_level_)) {
        return;
    }

    char line[216];
    int prefix_len = 0;
    const time_t now_epoch = ::time(nullptr);
    if (now_epoch >= 1700000000L) {
        struct tm ltm {};
        ::localtime_r(&now_epoch, &ltm);
        prefix_len = std::snprintf(line,
                                   sizeof(line),
                                   "[%04d-%02d-%02d %02d:%02d:%02d][%c][%s] ",
                                   ltm.tm_year + 1900,
                                   ltm.tm_mon + 1,
                                   ltm.tm_mday,
                                   ltm.tm_hour,
                                   ltm.tm_min,
                                   ltm.tm_sec,
                                   levelChar(level),
                                   tag ? tag : "SYS");
    } else {
        const unsigned long ms = static_cast<unsigned long>(::millis());
        prefix_len = std::snprintf(line,
                                   sizeof(line),
                                   "[+%04lu.%lus][%c][%s] ",
                                   ms / 1000ul,
                                   (ms % 1000ul) / 100ul,
                                   levelChar(level),
                                   tag ? tag : "SYS");
    }
    if (prefix_len < 0) {
        return;
    }
    size_t pos = static_cast<size_t>(prefix_len);
    if (pos >= sizeof(line) - 2) {
        pos = sizeof(line) - 2;
    }

    int msg_len = std::vsnprintf(line + pos, sizeof(line) - pos - 1, fmt ? fmt : "", args);
    if (msg_len > 0) {
        size_t avail = sizeof(line) - pos - 2;
        pos += (static_cast<size_t>(msg_len) < avail) ? static_cast<size_t>(msg_len) : avail;
    }
    line[pos++] = '\n';
    line[pos] = '\0';

    appendBytes(line, pos);

    // Optional non-blocking UDP diagnostic log mirror (only when STA connected).
    if (udp_host_[0] != '\0' && udp_port_ > 0 && WiFi.status() == WL_CONNECTED) {
        if (udp_.beginPacket(udp_host_, udp_port_) == 1) {
            udp_.write(reinterpret_cast<const uint8_t*>(line), pos);
            udp_.endPacket();
        }
    }
}

void Esp8266Logger::appendBytes(const char* data, size_t len) {
    constexpr size_t cap = sizeof(ring_);
    for (size_t i = 0; i < len; ++i) {
        ring_[head_] = data[i];
        head_ = (head_ + 1) % cap;
        if (count_ < cap) {
            ++count_;
        }
    }
}

size_t Esp8266Logger::readRingBuffer(char* out_buf, size_t buf_len) const {
    if (out_buf == nullptr || buf_len == 0) {
        return 0;
    }
    constexpr size_t cap = sizeof(ring_);
    const size_t to_copy = (count_ < (buf_len - 1)) ? count_ : (buf_len - 1);
    if (to_copy == 0) {
        out_buf[0] = '\0';
        return 0;
    }

    // Start from the oldest byte that fits in out_buf.
    const size_t start = (head_ + cap - to_copy) % cap;
    const size_t first_chunk = (start + to_copy <= cap) ? to_copy : (cap - start);
    std::memcpy(out_buf, ring_ + start, first_chunk);
    if (first_chunk < to_copy) {
        std::memcpy(out_buf + first_chunk, ring_, to_copy - first_chunk);
    }
    out_buf[to_copy] = '\0';
    return to_copy;
}

void Esp8266Logger::clearRingBuffer() {
    head_ = 0;
    count_ = 0;
}

}  // namespace spm::esp8266
