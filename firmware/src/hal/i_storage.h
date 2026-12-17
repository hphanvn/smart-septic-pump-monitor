#pragma once

// Pure Virtual HAL Interface: Persistent Atomic Config Store & Bounded FIFO/Ring Queue
// Abstracts LittleFS (ESP8266/ESP32), NVS, SPIFFS, Flash, or in-memory test storage.

#include <cstddef>
#include <cstdint>

#include "../core/types.h"

namespace spm {

class IStorage {
public:
    using QueueVisitor = void (*)(const char* record, size_t len, void* ctx);

    virtual ~IStorage() = default;

    // Mount filesystem / initialize storage backend.
    virtual bool begin() = 0;

    // --- Atomic Key-Value Document Store (e.g., "config", "energy") ---
    // Reads stored UTF-8 text into out_buf (NUL-terminated). Returns false if missing or too large.
    virtual bool readText(const char* key,
                          char* out_buf,
                          size_t buf_len,
                          size_t* out_read = nullptr) = 0;

    // Atomically persists text via write-temp + flush + rename (power-loss safe).
    virtual bool writeTextAtomic(const char* key, const char* data, size_t len) = 0;

    virtual bool removeKey(const char* key) = 0;
    virtual bool exists(const char* key) const = 0;

    // --- Bounded Persistent FIFO / Ring-Buffer Queue (e.g., 500 offline sessions) ---
    virtual bool queueInit(const char* queue_name, uint16_t max_items) = 0;

    // Append record to tail. If queue is at capacity, evicts the oldest head item first.
    virtual bool queuePush(const char* queue_name, const char* record, size_t len) = 0;

    // Inspect oldest head item without removing it. Returns false if empty.
    virtual bool queuePeek(const char* queue_name,
                           char* out_buf,
                           size_t buf_len,
                           size_t* out_len = nullptr) = 0;

    // Remove oldest head item after confirmed delivery.
    virtual bool queuePop(const char* queue_name) = 0;

    // Number of pending records in the queue.
    virtual uint16_t queueCount(const char* queue_name) const = 0;

    // Iterate up to max_items most recent records (newest-first or chronological per impl)
    // without allocating dynamic memory. Used for local UI /api/sessions.
    virtual bool queueReadRecent(const char* queue_name,
                                 uint16_t max_items,
                                 QueueVisitor visitor,
                                 void* ctx) = 0;

    // --- Storage Telemetry ---
    virtual uint32_t totalBytes() const = 0;
    virtual uint32_t usedBytes() const = 0;
};

}  // namespace spm
