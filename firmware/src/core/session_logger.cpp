#include "session_logger.h"

#include <cstring>

#include "scratch_buffers.h"

namespace spm {

namespace {
constexpr const char* kTag = "SESS";
}  // namespace

SessionLogger::SessionLogger(IStorage& storage, ILogger& logger)
    : storage_(storage), logger_(logger) {}

bool SessionLogger::begin() {
    const bool ok = storage_.queueInit(kQueueName, limits::kSessionQueueCapacity);
    storage_.queueInit(kHistoryQueueName, static_cast<uint16_t>(kRecentHistoryCap));
    if (!ok) {
        SPM_LOGE(&logger_, kTag, "Failed to initialize persistent session queue");
        return false;
    }

    // Seed local recent history ring from persistent history ring first (survives queue drains
    // across reboots), falling back to unsent queue only if history ring is empty.
    recent_head_ = 0;
    recent_count_ = 0;
    const char* seed_queue =
        (storage_.queueCount(kHistoryQueueName) > 0) ? kHistoryQueueName : kQueueName;
    storage_.queueReadRecent(
        seed_queue,
        static_cast<uint16_t>(kRecentHistoryCap),
        [](const char* rec, size_t len, void* raw) {
            auto* self = static_cast<SessionLogger*>(raw);
            self->pushRecentFromJson(rec, len);
        },
        this);

    for (size_t i = 0; i < recent_count_ / 2u; ++i) {
        SessionRecord tmp = recent_[i];
        recent_[i] = recent_[recent_count_ - 1u - i];
        recent_[recent_count_ - 1u - i] = tmp;
    }
    recent_head_ = recent_count_ % kRecentHistoryCap;

    SPM_LOGI(&logger_, kTag, "Session queue ready (unsent=%u, recent=%u, cap=%u)",
             static_cast<unsigned>(queuedCount()),
             static_cast<unsigned>(recent_count_),
             static_cast<unsigned>(limits::kSessionQueueCapacity));
    return true;
}

size_t SessionLogger::serializeSessionJson(const SessionRecord& rec, char* out_buf, size_t cap) {
    if (!out_buf || cap == 0) {
        return 0;
    }
    auto& doc = scratch::jsonDoc();
    doc["event_id"] = rec.event_id;
    doc["start_epoch"] = rec.start_epoch;
    doc["end_epoch"] = rec.end_epoch;
    doc["duration_sec"] = rec.duration_sec;
    doc["energy_wh"] = rec.energy_wh;
    doc["avg_watts"] = rec.avg_watts;
    doc["peak_watts"] = rec.peak_watts;
    doc["peak_amps"] = rec.peak_amps;
    doc["avg_voltage"] = rec.avg_voltage;
    doc["stop_reason"] = toString(rec.stop_reason);
    return serializeJson(doc, out_buf, cap);
}

void SessionLogger::pushRecentHistory(const SessionRecord& rec) {
    recent_[recent_head_] = rec;
    recent_head_ = (recent_head_ + 1) % kRecentHistoryCap;
    if (recent_count_ < kRecentHistoryCap) {
        ++recent_count_;
    }
}

void SessionLogger::pushRecentFromJson(const char* json, size_t len) {
    if (!json || len == 0) return;
    auto& doc = scratch::jsonDoc();
    if (deserializeJson(doc, json, len)) return;
    SessionRecord rec{};
    copyStr(rec.event_id, sizeof(rec.event_id), doc["event_id"].as<const char*>());
    rec.start_epoch = doc["start_epoch"] | 0ULL;
    rec.end_epoch = doc["end_epoch"] | 0ULL;
    rec.duration_sec = doc["duration_sec"] | 0.0f;
    rec.energy_wh = doc["energy_wh"] | 0.0;
    rec.avg_watts = doc["avg_watts"] | 0.0f;
    rec.peak_watts = doc["peak_watts"] | 0.0f;
    rec.peak_amps = doc["peak_amps"] | 0.0f;
    rec.avg_voltage = doc["avg_voltage"] | 0.0f;
    const char* sr = doc["stop_reason"].as<const char*>();
    if (sr) {
        if (std::strcmp(sr, "AUTO_SHUTOFF_MAX_TIME") == 0) rec.stop_reason = StopReason::AutoShutoffMaxTime;
        else if (std::strcmp(sr, "MANUAL_OFF") == 0) rec.stop_reason = StopReason::ManualOff;
        else if (std::strcmp(sr, "OVERCURRENT") == 0) rec.stop_reason = StopReason::Overcurrent;
        else if (std::strcmp(sr, "POWER_LOSS") == 0) rec.stop_reason = StopReason::PowerLoss;
        else rec.stop_reason = StopReason::Normal;
    }
    pushRecentHistory(rec);
}

bool SessionLogger::recordSession(const SessionRecord& rec) {
    char json[320];
    const size_t len = serializeSessionJson(rec, json, sizeof(json));
    if (len == 0) {
        return false;
    }
    pushRecentHistory(rec);
    storage_.queuePush(kHistoryQueueName, json, len);

    const bool ok = storage_.queuePush(kQueueName, json, len);
    if (!ok) {
        SPM_LOGE(&logger_, kTag, "Failed to persist session %s", rec.event_id);
        return false;
    }
    // Attempt immediate delivery on next telemetry sync tick.
    in_backoff_ = false;
    current_backoff_ms_ = kInitialBackoffMs;
    return true;
}

size_t SessionLogger::requeueRecentHistory() {
    if (recent_count_ == 0) {
        return 0;
    }
    struct ScanCtx {
        const SessionLogger* self;
        bool already_queued[kRecentHistoryCap];
    } scan{this, {}};

    // Check recent unsent items in queue so we never push duplicate event_ids.
    storage_.queueReadRecent(
        kQueueName,
        64,
        [](const char* rec, size_t /*len*/, void* raw) {
            auto* s = static_cast<ScanCtx*>(raw);
            if (!rec) return;
            for (size_t i = 0; i < s->self->recent_count_; ++i) {
                if (s->already_queued[i]) continue;
                const size_t idx = (s->self->recent_head_ + kRecentHistoryCap -
                                    s->self->recent_count_ + i) %
                                   kRecentHistoryCap;
                const char* eid = s->self->recent_[idx].event_id;
                if (!eid || eid[0] == '\0') continue;
                char needle[limits::kMaxEventIdLen + 4];
                std::snprintf(needle, sizeof(needle), "\"%s\"", eid);
                if (std::strstr(rec, needle) != nullptr) {
                    s->already_queued[i] = true;
                }
            }
        },
        &scan);

    size_t added = 0;
    char json[320];
    for (size_t i = 0; i < recent_count_; ++i) {
        if (scan.already_queued[i]) continue;
        const size_t idx = (recent_head_ + kRecentHistoryCap - recent_count_ + i) %
                           kRecentHistoryCap;
        if (recent_[idx].event_id[0] == '\0') continue;
        const size_t len = serializeSessionJson(recent_[idx], json, sizeof(json));
        if (len > 0 && storage_.queuePush(kQueueName, json, len)) {
            ++added;
        }
    }
    if (added > 0) {
        in_backoff_ = false;
        current_backoff_ms_ = kInitialBackoffMs;
        SPM_LOGI(&logger_, kTag, "Re-queued %u recent sessions for backend sync",
                 static_cast<unsigned>(added));
    }
    return added;
}

bool SessionLogger::peekNextUnsent(uint32_t now_ms, char* out_json, size_t cap, size_t* out_len) {
    if (queuedCount() == 0) {
        return false;
    }
    if (in_backoff_ && static_cast<int32_t>(now_ms - next_retry_ms_) < 0) {
        return false;
    }
    return storage_.queuePeek(kQueueName, out_json, cap, out_len);
}

void SessionLogger::markHeadDelivered() {
    storage_.queuePop(kQueueName);
    in_backoff_ = false;
    current_backoff_ms_ = kInitialBackoffMs;
}

void SessionLogger::markDeliveryFailed(uint32_t now_ms) {
    in_backoff_ = true;
    next_retry_ms_ = now_ms + current_backoff_ms_;
    SPM_LOGW(&logger_, kTag, "Session sync deferred %lus (queued=%u)",
             static_cast<unsigned long>(current_backoff_ms_ / 1000u),
             static_cast<unsigned>(queuedCount()));
    const uint32_t doubled = current_backoff_ms_ * 2u;
    current_backoff_ms_ = (doubled <= kMaxBackoffMs) ? doubled : kMaxBackoffMs;
}

uint16_t SessionLogger::queuedCount() const {
    return storage_.queueCount(kQueueName);
}

void SessionLogger::serializeRecentJsonArray(char* out_json, size_t cap) {
    if (!out_json || cap < 3) {
        return;
    }
    size_t pos = 0;
    out_json[pos++] = '[';
    bool first = true;
    char item_buf[320];

    // Emit newest-first for intuitive local UI display.
    for (size_t i = 0; i < recent_count_; ++i) {
        const size_t idx = (recent_head_ + kRecentHistoryCap - 1 - i) % kRecentHistoryCap;
        const size_t len = serializeSessionJson(recent_[idx], item_buf, sizeof(item_buf));
        if (len == 0) continue;
        if (pos + len + (first ? 0u : 1u) + 2u >= cap) {
            break;
        }
        if (!first) {
            out_json[pos++] = ',';
        }
        std::memcpy(out_json + pos, item_buf, len);
        pos += len;
        first = false;
    }

    out_json[pos++] = ']';
    out_json[pos] = '\0';
}

}  // namespace spm
