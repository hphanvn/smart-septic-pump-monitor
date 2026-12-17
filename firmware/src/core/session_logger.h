#pragma once

// 100% Portable C++17 Session Logger & Bounded Offline Queue Manager
// - Persists unsent pump run records into IStorage ring-buffer queue (capacity: 500)
// - Maintains recent 20 completed sessions for the local fallback UI (even after queue drains)
// - Tracks chronological flush backoff until Web App confirms HTTP 2xx

#include <cstddef>
#include <cstdint>

#include "../hal/i_logger.h"
#include "../hal/i_storage.h"
#include "types.h"

namespace spm {

class SessionLogger {
public:
    static constexpr const char* kQueueName = "sessions";
    static constexpr const char* kHistoryQueueName = "sessions_hist";
    static constexpr size_t kRecentHistoryCap = 12;
    static constexpr uint32_t kInitialBackoffMs = 5000;
    static constexpr uint32_t kMaxBackoffMs = 300000;  // 5 minutes

    SessionLogger(IStorage& storage, ILogger& logger);

    bool begin();

    // Serialize SessionRecord to canonical JSON and enqueue into persistent offline queue
    // + update local recent history ring.
    bool recordSession(const SessionRecord& rec);

    // Inspect oldest unsent JSON session (returns false if empty or in retry backoff).
    bool peekNextUnsent(uint32_t now_ms, char* out_json, size_t cap, size_t* out_len = nullptr);

    // Call upon HTTP 2xx confirmation: pops head of persistent queue & resets backoff.
    void markHeadDelivered();

    // Call upon failed HTTP attempt: applies exponential backoff (5s -> 10s -> ... -> 300s).
    void markDeliveryFailed(uint32_t now_ms);

    uint16_t queuedCount() const;
    bool isInBackoff(uint32_t now_ms) const {
        return in_backoff_ && static_cast<int32_t>(now_ms - next_retry_ms_) < 0;
    }

    // Re-enqueue local recent history into unsent queue (e.g. after pairing to a new backend).
    size_t requeueRecentHistory();

    // Serialize up to 12 most recent sessions as a JSON array for local GET /api/sessions.
    void serializeRecentJsonArray(char* out_json, size_t cap);

    static size_t serializeSessionJson(const SessionRecord& rec, char* out_buf, size_t cap);

private:
    void pushRecentHistory(const SessionRecord& rec);
    void pushRecentFromJson(const char* json, size_t len);

    IStorage& storage_;
    ILogger& logger_;

    uint32_t next_retry_ms_ = 0;
    uint32_t current_backoff_ms_ = kInitialBackoffMs;
    bool in_backoff_ = false;

    // Compact binary ring buffer of recent sessions (saves ~3.6 KB DRAM on ESP8266 vs raw JSON).
    SessionRecord recent_[kRecentHistoryCap] = {};
    size_t recent_head_ = 0;
    size_t recent_count_ = 0;
};

}  // namespace spm
