#include "esp8266_storage.h"

#include <Arduino.h>
#include <LittleFS.h>
#include <cstdio>
#include <cstring>

namespace spm::esp8266 {

bool Esp8266Storage::begin() {
    if (mounted_) {
        return true;
    }
    if (!LittleFS.begin()) {
        // First boot on unformatted flash: format once and remount.
        LittleFS.format();
        if (!LittleFS.begin()) {
            return false;
        }
    }
    if (!LittleFS.exists("/kv")) {
        LittleFS.mkdir("/kv");
    }
    if (!LittleFS.exists("/q")) {
        LittleFS.mkdir("/q");
    }
    mounted_ = true;
    return true;
}

void Esp8266Storage::buildKvPath(const char* key, bool tmp, char* out, size_t cap) {
    std::snprintf(out, cap, "/kv/%s.%s", key ? key : "default", tmp ? "tmp" : "json");
}

void Esp8266Storage::buildQueueDir(const char* queue_name, char* out, size_t cap) {
    std::snprintf(out, cap, "/q/%s", queue_name ? queue_name : "default");
}

void Esp8266Storage::buildQueueMetaPath(const char* queue_name, bool tmp, char* out, size_t cap) {
    std::snprintf(out, cap, "/q/%s/meta.%s", queue_name ? queue_name : "default",
                  tmp ? "tmp" : "bin");
}

void Esp8266Storage::buildSegmentPath(const char* queue_name, uint32_t seg, char* out, size_t cap) {
    std::snprintf(out, cap, "/q/%s/s_%lu.log",
                  queue_name ? queue_name : "default",
                  static_cast<unsigned long>(seg));
}

bool Esp8266Storage::readText(const char* key, char* out_buf, size_t buf_len, size_t* out_read) {
    if (!mounted_ || key == nullptr || out_buf == nullptr || buf_len == 0) {
        return false;
    }
    char path[64];
    buildKvPath(key, false, path, sizeof(path));
    if (!LittleFS.exists(path)) {
        return false;
    }
    File f = LittleFS.open(path, "r");
    if (!f) {
        return false;
    }
    const size_t file_size = f.size();
    if (file_size >= buf_len) {
        f.close();
        return false;
    }
    const size_t n = f.readBytes(out_buf, file_size);
    f.close();
    out_buf[n] = '\0';
    if (out_read != nullptr) {
        *out_read = n;
    }
    return true;
}

bool Esp8266Storage::writeTextAtomic(const char* key, const char* data, size_t len) {
    if (!mounted_ || key == nullptr || data == nullptr) {
        return false;
    }
    char tmp_path[64];
    char final_path[64];
    buildKvPath(key, true, tmp_path, sizeof(tmp_path));
    buildKvPath(key, false, final_path, sizeof(final_path));

    ESP.wdtFeed();
    ::yield();
    File f = LittleFS.open(tmp_path, "w");
    if (!f) {
        return false;
    }
    const size_t written = f.write(reinterpret_cast<const uint8_t*>(data), len);
    f.flush();
    f.close();
    ESP.wdtFeed();
    ::yield();

    if (written != len) {
        LittleFS.remove(tmp_path);
        return false;
    }
    const bool ok = LittleFS.rename(tmp_path, final_path);
    ESP.wdtFeed();
    ::yield();
    return ok;
}

bool Esp8266Storage::removeKey(const char* key) {
    if (!mounted_ || key == nullptr) {
        return false;
    }
    char path[64];
    buildKvPath(key, false, path, sizeof(path));
    if (!LittleFS.exists(path)) {
        return true;
    }
    return LittleFS.remove(path);
}

bool Esp8266Storage::exists(const char* key) const {
    if (!mounted_ || key == nullptr) {
        return false;
    }
    char path[64];
    buildKvPath(key, false, path, sizeof(path));
    return LittleFS.exists(path);
}

Esp8266Storage::QueueSlot* Esp8266Storage::findQueue(const char* queue_name) {
    if (queue_name == nullptr) return nullptr;
    for (size_t i = 0; i < kMaxQueues; ++i) {
        if (queues_[i].active && std::strcmp(queues_[i].name, queue_name) == 0) {
            return &queues_[i];
        }
    }
    return nullptr;
}

const Esp8266Storage::QueueSlot* Esp8266Storage::findQueue(const char* queue_name) const {
    if (queue_name == nullptr) return nullptr;
    for (size_t i = 0; i < kMaxQueues; ++i) {
        if (queues_[i].active && std::strcmp(queues_[i].name, queue_name) == 0) {
            return &queues_[i];
        }
    }
    return nullptr;
}

bool Esp8266Storage::loadQueueMeta(const char* queue_name, QueueMeta& out) {
    char path[64];
    buildQueueMetaPath(queue_name, false, path, sizeof(path));
    if (!LittleFS.exists(path)) {
        return false;
    }
    File f = LittleFS.open(path, "r");
    if (!f || f.size() != sizeof(QueueMeta)) {
        if (f) f.close();
        return false;
    }
    const size_t n = f.read(reinterpret_cast<uint8_t*>(&out), sizeof(QueueMeta));
    f.close();
    return n == sizeof(QueueMeta) && out.magic == QueueMeta::kMagic;
}

bool Esp8266Storage::saveQueueMeta(const char* queue_name, const QueueMeta& meta) {
    char tmp_path[64];
    char final_path[64];
    buildQueueMetaPath(queue_name, true, tmp_path, sizeof(tmp_path));
    buildQueueMetaPath(queue_name, false, final_path, sizeof(final_path));

    ESP.wdtFeed();
    ::yield();
    File f = LittleFS.open(tmp_path, "w");
    if (!f) {
        return false;
    }
    const size_t n = f.write(reinterpret_cast<const uint8_t*>(&meta), sizeof(QueueMeta));
    f.flush();
    f.close();
    ESP.wdtFeed();
    ::yield();
    if (n != sizeof(QueueMeta)) {
        LittleFS.remove(tmp_path);
        return false;
    }
    const bool ok = LittleFS.rename(tmp_path, final_path);
    ESP.wdtFeed();
    ::yield();
    return ok;
}

bool Esp8266Storage::queueInit(const char* queue_name, uint16_t max_items) {
    if (!mounted_ || queue_name == nullptr || max_items == 0) {
        return false;
    }

    char dir[48];
    buildQueueDir(queue_name, dir, sizeof(dir));
    if (!LittleFS.exists(dir)) {
        LittleFS.mkdir(dir);
    }

    QueueSlot* slot = findQueue(queue_name);
    if (slot == nullptr) {
        for (size_t i = 0; i < kMaxQueues; ++i) {
            if (!queues_[i].active) {
                slot = &queues_[i];
                break;
            }
        }
    }
    if (slot == nullptr) {
        return false;
    }

    copyStr(slot->name, sizeof(slot->name), queue_name);
    slot->active = true;

    QueueMeta loaded{};
    if (loadQueueMeta(queue_name, loaded)) {
        const uint16_t orig_max = loaded.max_items;
        const uint32_t orig_total = loaded.total_count;
        // Reconcile missing head segment after an abrupt power cut.
        if (loaded.total_count > 0) {
            char seg_path[64];
            buildSegmentPath(queue_name, loaded.head_seg, seg_path, sizeof(seg_path));
            if (!LittleFS.exists(seg_path)) {
                loaded = QueueMeta{};
            }
        }
        loaded.max_items = max_items;
        slot->meta = loaded;

        // Clean up orphan s_*.log segments outside [head_seg, tail_seg] (or any when empty).
        Dir d = LittleFS.openDir(dir);
        while (d.next()) {
            ESP.wdtFeed();
            ::yield();
            const String fname = d.fileName();
            if (!fname.startsWith("s_") || !fname.endsWith(".log")) {
                continue;
            }
            const uint32_t seg_id = static_cast<uint32_t>(std::strtoul(fname.c_str() + 2, nullptr, 10));
            const bool orphan = (slot->meta.total_count == 0) ||
                                (seg_id < slot->meta.head_seg) ||
                                (seg_id > slot->meta.tail_seg);
            if (orphan) {
                char seg_path[72];
                std::snprintf(seg_path, sizeof(seg_path), "%s/%s", dir, fname.c_str());
                LittleFS.remove(seg_path);
            }
        }

        if (loaded.total_count == orig_total && orig_max == max_items) {
            return true;
        }
        return saveQueueMeta(queue_name, slot->meta);
    }

    slot->meta = QueueMeta{};
    slot->meta.max_items = max_items;
    return saveQueueMeta(queue_name, slot->meta);
}

bool Esp8266Storage::queuePush(const char* queue_name, const char* record, size_t len) {
    QueueSlot* slot = findQueue(queue_name);
    if (!mounted_ || slot == nullptr || record == nullptr || len == 0) {
        return false;
    }

    // Ring-buffer eviction when full: drop oldest item before appending newest.
    while (slot->meta.total_count >= slot->meta.max_items) {
        if (!queuePop(queue_name)) {
            break;
        }
    }

    if (slot->meta.total_count > 0 && slot->meta.tail_count >= kRecordsPerSegment) {
        ++slot->meta.tail_seg;
        slot->meta.tail_count = 0;
    }

    char stack_line[640];
    char* heap_line = nullptr;
    char* line = stack_line;
    if (len + 1u > sizeof(stack_line)) {
        heap_line = new (std::nothrow) char[len + 1u];
        if (!heap_line) {
            return false;
        }
        line = heap_line;
    }
    size_t pos = 0;
    for (size_t i = 0; i < len; ++i) {
        const char ch = record[i];
        if (ch != '\r' && ch != '\n') {
            line[pos++] = ch;
        }
    }
    line[pos++] = '\n';

    char seg_path[64];
    buildSegmentPath(queue_name, slot->meta.tail_seg, seg_path, sizeof(seg_path));
    File f = LittleFS.open(seg_path, "a");
    if (!f) {
        delete[] heap_line;
        return false;
    }

    const size_t written = f.write(reinterpret_cast<const uint8_t*>(line), pos);
    f.flush();
    f.close();
    delete[] heap_line;

    if (written != pos) {
        return false;
    }

    ++slot->meta.tail_count;
    ++slot->meta.total_count;
    return saveQueueMeta(queue_name, slot->meta);
}

bool Esp8266Storage::readLineAtIndex(const char* path,
                                     uint32_t target_idx,
                                     char* out_buf,
                                     size_t buf_len,
                                     size_t* out_len) {
    File f = LittleFS.open(path, "r");
    if (!f) {
        return false;
    }

    uint32_t line_idx = 0;
    while (line_idx < target_idx && f.available()) {
        if (f.read() == '\n') {
            ++line_idx;
        }
    }
    if (line_idx != target_idx || !f.available()) {
        f.close();
        return false;
    }

    size_t pos = 0;
    while (f.available()) {
        const int c = f.read();
        if (c < 0 || c == '\n') {
            break;
        }
        if (c == '\r') {
            continue;
        }
        if (pos + 1 < buf_len) {
            out_buf[pos++] = static_cast<char>(c);
        }
    }
    f.close();

    out_buf[pos] = '\0';
    if (out_len != nullptr) {
        *out_len = pos;
    }
    return pos > 0;
}

bool Esp8266Storage::queuePeek(const char* queue_name,
                               char* out_buf,
                               size_t buf_len,
                               size_t* out_len) {
    QueueSlot* slot = findQueue(queue_name);
    if (!mounted_ || slot == nullptr || slot->meta.total_count == 0 ||
        out_buf == nullptr || buf_len == 0) {
        return false;
    }

    char seg_path[64];
    buildSegmentPath(queue_name, slot->meta.head_seg, seg_path, sizeof(seg_path));
    return readLineAtIndex(seg_path, slot->meta.head_idx, out_buf, buf_len, out_len);
}

bool Esp8266Storage::queuePop(const char* queue_name) {
    QueueSlot* slot = findQueue(queue_name);
    if (!mounted_ || slot == nullptr || slot->meta.total_count == 0) {
        return false;
    }

    --slot->meta.total_count;
    ++slot->meta.head_idx;

    if (slot->meta.total_count == 0) {
        char seg_path[64];
        buildSegmentPath(queue_name, slot->meta.head_seg, seg_path, sizeof(seg_path));
        LittleFS.remove(seg_path);
        slot->meta.head_seg = 0;
        slot->meta.head_idx = 0;
        slot->meta.tail_seg = 0;
        slot->meta.tail_count = 0;
    } else if (slot->meta.head_seg < slot->meta.tail_seg &&
               slot->meta.head_idx >= kRecordsPerSegment) {
        char seg_path[64];
        buildSegmentPath(queue_name, slot->meta.head_seg, seg_path, sizeof(seg_path));
        LittleFS.remove(seg_path);
        ++slot->meta.head_seg;
        slot->meta.head_idx = 0;
    }

    return saveQueueMeta(queue_name, slot->meta);
}

uint16_t Esp8266Storage::queueCount(const char* queue_name) const {
    const QueueSlot* slot = findQueue(queue_name);
    if (slot == nullptr) {
        return 0;
    }
    return static_cast<uint16_t>(slot->meta.total_count);
}

bool Esp8266Storage::queueReadRecent(const char* queue_name,
                                     uint16_t max_items,
                                     QueueVisitor visitor,
                                     void* ctx) {
    QueueSlot* slot = findQueue(queue_name);
    if (!mounted_ || slot == nullptr || visitor == nullptr || max_items == 0) {
        return false;
    }
    if (slot->meta.total_count == 0) {
        return true;
    }

    uint16_t emitted = 0;
    char line_buf[320];

    for (int64_t seg = static_cast<int64_t>(slot->meta.tail_seg);
         seg >= static_cast<int64_t>(slot->meta.head_seg) && emitted < max_items;
         --seg) {
        char seg_path[64];
        buildSegmentPath(queue_name, static_cast<uint32_t>(seg), seg_path, sizeof(seg_path));
        File f = LittleFS.open(seg_path, "r");
        if (!f) {
            continue;
        }

        // Index start offsets of lines in this segment (<= kRecordsPerSegment).
        uint32_t offsets[kRecordsPerSegment + 1] = {};
        uint32_t count = 0;
        offsets[0] = 0;
        while (f.available() && count < kRecordsPerSegment) {
            ESP.wdtFeed();
            ::yield();
            if (f.read() == '\n') {
                ++count;
                offsets[count] = static_cast<uint32_t>(f.position());
            }
        }

        const uint32_t min_idx =
            (static_cast<uint32_t>(seg) == slot->meta.head_seg) ? slot->meta.head_idx : 0u;

        for (int32_t idx = static_cast<int32_t>(count) - 1;
             idx >= static_cast<int32_t>(min_idx) && emitted < max_items;
             --idx) {
            ESP.wdtFeed();
            ::yield();
            f.seek(offsets[idx], SeekSet);
            size_t pos = 0;
            while (f.available()) {
                const int c = f.read();
                if (c < 0 || c == '\n') break;
                if (c == '\r') continue;
                if (pos + 1 < sizeof(line_buf)) {
                    line_buf[pos++] = static_cast<char>(c);
                }
            }
            line_buf[pos] = '\0';
            if (pos > 0) {
                visitor(line_buf, pos, ctx);
                ++emitted;
            }
        }
        f.close();
    }
    return true;
}

uint32_t Esp8266Storage::totalBytes() const {
    if (!mounted_) return 0;
    FSInfo info{};
    LittleFS.info(info);
    return static_cast<uint32_t>(info.totalBytes);
}

uint32_t Esp8266Storage::usedBytes() const {
    if (!mounted_) return 0;
    FSInfo info{};
    LittleFS.info(info);
    return static_cast<uint32_t>(info.usedBytes);
}

}  // namespace spm::esp8266
