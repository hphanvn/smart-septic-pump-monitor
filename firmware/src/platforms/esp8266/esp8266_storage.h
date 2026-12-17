#pragma once

// ESP8266 LittleFS Implementation of IStorage
// - Atomic key-value store via write-temp + flush + LittleFS.rename()
// - Flash-wear-friendly segmented append-only NDJSON ring queue (capacity up to 500 sessions)

#include <cstddef>
#include <cstdint>

#include "../../hal/i_storage.h"

namespace spm::esp8266 {

class Esp8266Storage final : public IStorage {
public:
    static constexpr uint32_t kRecordsPerSegment = 25;
    static constexpr size_t kMaxQueues = 2;

    bool begin() override;

    bool readText(const char* key,
                  char* out_buf,
                  size_t buf_len,
                  size_t* out_read = nullptr) override;
    bool writeTextAtomic(const char* key, const char* data, size_t len) override;
    bool removeKey(const char* key) override;
    bool exists(const char* key) const override;

    bool queueInit(const char* queue_name, uint16_t max_items) override;
    bool queuePush(const char* queue_name, const char* record, size_t len) override;
    bool queuePeek(const char* queue_name,
                   char* out_buf,
                   size_t buf_len,
                   size_t* out_len = nullptr) override;
    bool queuePop(const char* queue_name) override;
    uint16_t queueCount(const char* queue_name) const override;
    bool queueReadRecent(const char* queue_name,
                         uint16_t max_items,
                         QueueVisitor visitor,
                         void* ctx) override;

    uint32_t totalBytes() const override;
    uint32_t usedBytes() const override;

private:
    struct QueueMeta {
        static constexpr uint32_t kMagic = 0x53504D51u;  // "SPMQ"
        uint32_t magic = kMagic;
        uint32_t head_seg = 0;
        uint32_t head_idx = 0;
        uint32_t tail_seg = 0;
        uint32_t tail_count = 0;
        uint32_t total_count = 0;
        uint16_t max_items = limits::kSessionQueueCapacity;
        uint16_t reserved = 0;
    };

    struct QueueSlot {
        char name[24] = {};
        QueueMeta meta{};
        bool active = false;
    };

    static void buildKvPath(const char* key, bool tmp, char* out, size_t cap);
    static void buildQueueDir(const char* queue_name, char* out, size_t cap);
    static void buildQueueMetaPath(const char* queue_name, bool tmp, char* out, size_t cap);
    static void buildSegmentPath(const char* queue_name, uint32_t seg, char* out, size_t cap);

    QueueSlot* findQueue(const char* queue_name);
    const QueueSlot* findQueue(const char* queue_name) const;
    bool loadQueueMeta(const char* queue_name, QueueMeta& out);
    bool saveQueueMeta(const char* queue_name, const QueueMeta& meta);
    bool readLineAtIndex(const char* path,
                         uint32_t target_idx,
                         char* out_buf,
                         size_t buf_len,
                         size_t* out_len);

    bool mounted_ = false;
    QueueSlot queues_[kMaxQueues] = {};
};

}  // namespace spm::esp8266
