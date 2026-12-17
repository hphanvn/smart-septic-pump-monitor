#include "native_hal.h"

#include <cstdio>

namespace spm::native {

void NativeLogger::log(LogLevel level, const char* tag, const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vlog(level, tag, fmt, args);
    va_end(args);
}

void NativeLogger::vlog(LogLevel level, const char* tag, const char* fmt, va_list args) {
    if (static_cast<uint8_t>(level) > static_cast<uint8_t>(min_level_)) {
        return;
    }
    char line[256];
    int n = std::snprintf(line, sizeof(line), "[%s] ", tag ? tag : "SYS");
    if (n < 0) return;
    size_t pos = static_cast<size_t>(n);
    int m = std::vsnprintf(line + pos, sizeof(line) - pos - 2, fmt ? fmt : "", args);
    if (m > 0) {
        size_t avail = sizeof(line) - pos - 2;
        pos += (static_cast<size_t>(m) < avail) ? static_cast<size_t>(m) : avail;
    }
    line[pos++] = '\n';
    line[pos] = '\0';
    buffer_.append(line, pos);
    if (buffer_.size() > limits::kLogRingBufferBytes) {
        buffer_.erase(0, buffer_.size() - limits::kLogRingBufferBytes);
    }
}

size_t NativeLogger::readRingBuffer(char* out_buf, size_t buf_len) const {
    if (!out_buf || buf_len == 0) return 0;
    const size_t n = (buffer_.size() < buf_len - 1) ? buffer_.size() : (buf_len - 1);
    std::memcpy(out_buf, buffer_.data(), n);
    out_buf[n] = '\0';
    return n;
}

bool NativeStorage::readText(const char* key, char* out_buf, size_t buf_len, size_t* out_read) {
    if (!mounted_ || !key || !out_buf || buf_len == 0) return false;
    auto it = kv_.find(key);
    if (it == kv_.end() || it->second.size() >= buf_len) return false;
    std::memcpy(out_buf, it->second.data(), it->second.size());
    out_buf[it->second.size()] = '\0';
    if (out_read) *out_read = it->second.size();
    return true;
}

bool NativeStorage::writeTextAtomic(const char* key, const char* data, size_t len) {
    if (!mounted_ || !key || !data) return false;
    kv_[key] = std::string(data, len);
    ++kv_writes_[key];
    return true;
}

bool NativeStorage::removeKey(const char* key) {
    if (!mounted_ || !key) return false;
    kv_.erase(key);
    return true;
}

bool NativeStorage::exists(const char* key) const {
    return key != nullptr && kv_.find(key) != kv_.end();
}

uint32_t NativeStorage::kvWriteCount(const char* key) const {
    if (!key) return 0;
    auto it = kv_writes_.find(key);
    return (it == kv_writes_.end()) ? 0u : it->second;
}

bool NativeStorage::queueInit(const char* queue_name, uint16_t max_items) {
    if (!mounted_ || !queue_name || max_items == 0) return false;
    queues_[queue_name].max_items = max_items;
    return true;
}

bool NativeStorage::queuePush(const char* queue_name, const char* record, size_t len) {
    if (!mounted_ || !queue_name || !record || len == 0) return false;
    auto& q = queues_[queue_name];
    while (q.items.size() >= q.max_items) {
        q.items.pop_front();
    }
    q.items.emplace_back(record, len);
    return true;
}

bool NativeStorage::queuePeek(const char* queue_name,
                              char* out_buf,
                              size_t buf_len,
                              size_t* out_len) {
    if (!mounted_ || !queue_name || !out_buf || buf_len == 0) return false;
    auto it = queues_.find(queue_name);
    if (it == queues_.end() || it->second.items.empty()) return false;
    const std::string& front = it->second.items.front();
    if (front.size() >= buf_len) return false;
    std::memcpy(out_buf, front.data(), front.size());
    out_buf[front.size()] = '\0';
    if (out_len) *out_len = front.size();
    return true;
}

bool NativeStorage::queuePop(const char* queue_name) {
    if (!mounted_ || !queue_name) return false;
    auto it = queues_.find(queue_name);
    if (it == queues_.end() || it->second.items.empty()) return false;
    it->second.items.pop_front();
    return true;
}

uint16_t NativeStorage::queueCount(const char* queue_name) const {
    if (!queue_name) return 0;
    auto it = queues_.find(queue_name);
    if (it == queues_.end()) return 0;
    return static_cast<uint16_t>(it->second.items.size());
}

bool NativeStorage::queueReadRecent(const char* queue_name,
                                    uint16_t max_items,
                                    QueueVisitor visitor,
                                    void* ctx) {
    if (!mounted_ || !queue_name || !visitor) return false;
    auto it = queues_.find(queue_name);
    if (it == queues_.end()) return true;
    const auto& items = it->second.items;
    uint16_t emitted = 0;
    for (auto rit = items.rbegin(); rit != items.rend() && emitted < max_items; ++rit, ++emitted) {
        visitor(rit->data(), rit->size(), ctx);
    }
    return true;
}

bool NativeNetwork::httpRequest(const HttpRequest& req, HttpResponse& resp) {
    resp.status_code = 0;
    resp.body_len = 0;
    resp.transport_ok = false;
    if (!connected_ || !req.url) return false;

    RecordedHttpRequest rec{};
    rec.method = req.method ? req.method : "POST";
    rec.url = req.url;
    rec.bearer_token = req.bearer_token ? req.bearer_token : "";
    rec.body = (req.body && req.body_len > 0) ? std::string(req.body, req.body_len) : "";
    requests.push_back(rec);

    std::string reply = "{\"ok\":true}";
    int16_t code = 200;
    bool ok = true;
    if (!next_responses.empty()) {
        QueuedHttpResponse q = next_responses.front();
        next_responses.pop_front();
        code = q.status_code;
        reply = q.body;
        ok = q.transport_ok && (code > 0);
    } else if (responder_ != nullptr) {
        code = responder_(req, reply, responder_ctx_);
        ok = (code > 0);
    }

    resp.status_code = code;
    resp.transport_ok = ok;
    if (resp.body_buf && resp.body_buf_capacity > 1 && ok) {
        const size_t n = (reply.size() < resp.body_buf_capacity - 1)
                             ? reply.size()
                             : (resp.body_buf_capacity - 1);
        std::memcpy(resp.body_buf, reply.data(), n);
        resp.body_buf[n] = '\0';
        resp.body_len = n;
    }
    return resp.transport_ok;
}

}  // namespace spm::native
