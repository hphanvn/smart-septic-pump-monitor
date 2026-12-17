#pragma once

// Pure Virtual HAL Interface: Diagnostic Log Sink
// CRITICAL FOR SONOFF S31: Never hardcode logs to Serial/UART0 (shared with CSE7766!).
// Implementations write to an in-RAM 4 KB circular ring buffer and optional UDP sink.

#include <cstdarg>
#include <cstddef>
#include <cstdint>

#include "../core/types.h"

namespace spm {

class ILogger {
public:
    virtual ~ILogger() = default;

    virtual void log(LogLevel level, const char* tag, const char* fmt, ...) = 0;
    virtual void vlog(LogLevel level, const char* tag, const char* fmt, va_list args) = 0;

    virtual void setMinLevel(LogLevel level) = 0;
    virtual void configureUdp(const char* host, uint16_t port) = 0;

    // Copies current ring-buffer contents chronologically into out_buf (NUL-terminated).
    // Returns number of bytes copied (excluding NUL).
    virtual size_t readRingBuffer(char* out_buf, size_t buf_len) const = 0;
    virtual void clearRingBuffer() = 0;
};

}  // namespace spm

#define SPM_LOGE(logger_ptr, tag, ...) \
    do { if ((logger_ptr) != nullptr) (logger_ptr)->log(::spm::LogLevel::Error, (tag), __VA_ARGS__); } while (0)

#define SPM_LOGW(logger_ptr, tag, ...) \
    do { if ((logger_ptr) != nullptr) (logger_ptr)->log(::spm::LogLevel::Warn, (tag), __VA_ARGS__); } while (0)

#define SPM_LOGI(logger_ptr, tag, ...) \
    do { if ((logger_ptr) != nullptr) (logger_ptr)->log(::spm::LogLevel::Info, (tag), __VA_ARGS__); } while (0)

#define SPM_LOGD(logger_ptr, tag, ...) \
    do { if ((logger_ptr) != nullptr) (logger_ptr)->log(::spm::LogLevel::Debug, (tag), __VA_ARGS__); } while (0)
