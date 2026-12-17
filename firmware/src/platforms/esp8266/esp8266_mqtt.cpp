#include "esp8266_mqtt.h"

#include <Arduino.h>
#include <cstdio>
#include <cstring>
#include <new>

#include "../../core/scratch_buffers.h"

namespace spm::esp8266 {

namespace {
constexpr const char* kTag = "MQTT";
constexpr uint32_t kReconnectIntervalMs = 15000;
constexpr uint32_t kKeepAliveSec = 60;
constexpr uint32_t kPingIntervalMs = 30000;

size_t putUtf8(uint8_t* dst, size_t cap, size_t pos, const char* str) {
    const size_t slen = str ? std::strlen(str) : 0;
    if (pos + 2u + slen > cap) return pos;
    dst[pos++] = static_cast<uint8_t>((slen >> 8) & 0xFFu);
    dst[pos++] = static_cast<uint8_t>(slen & 0xFFu);
    if (slen > 0) {
        std::memcpy(dst + pos, str, slen);
        pos += slen;
    }
    return pos;
}
}  // namespace

Esp8266Mqtt::Esp8266Mqtt(ILogger& logger) : logger_(logger) {}

Esp8266Mqtt::~Esp8266Mqtt() {
    disconnectBroker();
    delete st_;
    st_ = nullptr;
}

bool Esp8266Mqtt::isConnected() const {
    return st_ != nullptr && st_->connected && st_->client.connected();
}

void Esp8266Mqtt::configure(const MqttConfig& cfg, IMqttCommandHandler* handler) {
    handler_ = handler;
    const bool want = cfg.enabled && cfg.host != nullptr && cfg.host[0] != '\0' && cfg.port > 0;
    if (!want) {
        if (st_ != nullptr) {
            disconnectBroker();
            delete st_;
            st_ = nullptr;
            SPM_LOGI(&logger_, kTag, "MQTT disabled");
        }
        return;
    }

    const char* pfx = (cfg.topic_prefix && cfg.topic_prefix[0]) ? cfg.topic_prefix : "smartpump";
    const uint16_t port = cfg.port > 0 ? cfg.port : 1883;
    bool changed = (st_ == nullptr);
    if (st_ == nullptr) {
        st_ = new (std::nothrow) State();
        if (st_ == nullptr) return;
    } else {
        changed = (st_->port != port) ||
                  (st_->ha_discovery != cfg.ha_discovery) ||
                  (std::strcmp(st_->host, cfg.host) != 0) ||
                  (std::strcmp(st_->user, cfg.username ? cfg.username : "") != 0) ||
                  (std::strcmp(st_->pass, cfg.password ? cfg.password : "") != 0) ||
                  (std::strcmp(st_->prefix, pfx) != 0);
    }

    st_->ha_discovery = cfg.ha_discovery;
    copyStr(st_->host, sizeof(st_->host), cfg.host);
    st_->port = port;
    copyStr(st_->user, sizeof(st_->user), cfg.username);
    copyStr(st_->pass, sizeof(st_->pass), cfg.password);
    copyStr(st_->prefix, sizeof(st_->prefix), pfx);
    if (cfg.device_id && cfg.device_id[0]) copyStr(st_->device_id, sizeof(st_->device_id), cfg.device_id);
    if (cfg.device_name && cfg.device_name[0]) copyStr(st_->device_name, sizeof(st_->device_name), cfg.device_name);
    if (cfg.board && cfg.board[0]) copyStr(st_->board, sizeof(st_->board), cfg.board);
    if (cfg.firmware_version && cfg.firmware_version[0]) copyStr(st_->fw_ver, sizeof(st_->fw_ver), cfg.firmware_version);

    if (changed) {
        disconnectBroker();
        st_->discovery_sent = false;
        st_->last_connect_attempt_ms = 0;
        SPM_LOGI(&logger_, kTag, "MQTT broker=%s:%u prefix=%s",
                 st_->host, static_cast<unsigned>(st_->port), st_->prefix);
    }
}

size_t Esp8266Mqtt::encodeRemLen(uint32_t len, uint8_t out[4]) {
    size_t n = 0;
    do {
        uint8_t b = static_cast<uint8_t>(len % 128u);
        len /= 128u;
        if (len > 0) b |= 0x80u;
        out[n++] = b;
    } while (len > 0 && n < 4);
    return n;
}

void Esp8266Mqtt::disconnectBroker() {
    if (st_ == nullptr) return;
    if (st_->client.connected()) {
        const uint8_t disc[2] = {0xE0, 0x00};
        st_->client.write(disc, 2);
        st_->client.flush();
    }
    st_->client.stop();
    st_->connected = false;
}

bool Esp8266Mqtt::sendPacket(uint8_t header, const uint8_t* body, size_t body_len) {
    if (st_ == nullptr || !st_->client.connected()) {
        if (st_) st_->connected = false;
        return false;
    }
    uint8_t rem[4];
    const size_t rlen = encodeRemLen(static_cast<uint32_t>(body_len), rem);
    uint8_t fixed[5];
    fixed[0] = header;
    std::memcpy(fixed + 1, rem, rlen);
    if (st_->client.write(fixed, 1 + rlen) != 1 + rlen) {
        disconnectBroker();
        return false;
    }
    if (body != nullptr && body_len > 0) {
        if (st_->client.write(body, body_len) != body_len) {
            disconnectBroker();
            return false;
        }
    }
    return true;
}

bool Esp8266Mqtt::publishRaw(const char* topic, const char* payload, bool retain) {
    if (!isConnected() || !topic || !payload) return false;
    const size_t tlen = std::strlen(topic);
    const size_t plen = std::strlen(payload);
    const size_t rem_len = 2u + tlen + plen;
    uint8_t rem[4];
    const size_t rlen = encodeRemLen(static_cast<uint32_t>(rem_len), rem);
    uint8_t hdr[7];
    hdr[0] = static_cast<uint8_t>(0x30u | (retain ? 0x01u : 0x00u));
    std::memcpy(hdr + 1, rem, rlen);
    hdr[1 + rlen] = static_cast<uint8_t>((tlen >> 8) & 0xFFu);
    hdr[2 + rlen] = static_cast<uint8_t>(tlen & 0xFFu);

    const size_t hlen = 3u + rlen;
    if (st_->client.write(hdr, hlen) != hlen ||
        st_->client.write(reinterpret_cast<const uint8_t*>(topic), tlen) != tlen ||
        (plen > 0 && st_->client.write(reinterpret_cast<const uint8_t*>(payload), plen) != plen)) {
        disconnectBroker();
        return false;
    }
    return true;
}

bool Esp8266Mqtt::subscribeRaw(const char* topic) {
    if (!isConnected() || !topic) return false;
    uint8_t buf[128];
    size_t pos = 0;
    const uint16_t pid = st_->next_pkt_id++;
    if (st_->next_pkt_id == 0) st_->next_pkt_id = 1;
    buf[pos++] = static_cast<uint8_t>((pid >> 8) & 0xFFu);
    buf[pos++] = static_cast<uint8_t>(pid & 0xFFu);
    pos = putUtf8(buf, sizeof(buf) - 1, pos, topic);
    buf[pos++] = 0x00;
    return sendPacket(0x82, buf, pos);
}

bool Esp8266Mqtt::connectBroker(uint32_t now_ms) {
    if (st_ == nullptr) return false;
    st_->last_connect_attempt_ms = now_ms;
    st_->client.stop();
    st_->client.setTimeout(1500);
    ESP.wdtFeed();
    if (!st_->client.connect(st_->host, st_->port)) {
        SPM_LOGW(&logger_, kTag, "Connect failed (%s:%u)", st_->host, static_cast<unsigned>(st_->port));
        return false;
    }

    char will_topic[72];
    snprintf_P(will_topic, sizeof(will_topic), PSTR("%s/%s/availability"), st_->prefix, st_->device_id);

    uint8_t flags = 0x02u | 0x04u | 0x20u;
    const bool has_user = (st_->user[0] != '\0');
    const bool has_pass = (st_->pass[0] != '\0');
    if (has_user) flags |= 0x80u;
    if (has_pass) flags |= 0x40u;

    uint8_t body[256];
    size_t pos = 0;
    body[pos++] = 0x00;
    body[pos++] = 0x04;
    body[pos++] = 'M';
    body[pos++] = 'Q';
    body[pos++] = 'T';
    body[pos++] = 'T';
    body[pos++] = 0x04;
    body[pos++] = flags;
    body[pos++] = static_cast<uint8_t>((kKeepAliveSec >> 8) & 0xFFu);
    body[pos++] = static_cast<uint8_t>(kKeepAliveSec & 0xFFu);

    pos = putUtf8(body, sizeof(body), pos, st_->device_id);
    pos = putUtf8(body, sizeof(body), pos, will_topic);
    pos = putUtf8(body, sizeof(body), pos, "offline");
    if (has_user) pos = putUtf8(body, sizeof(body), pos, st_->user);
    if (has_pass) pos = putUtf8(body, sizeof(body), pos, st_->pass);

    if (!sendPacket(0x10, body, pos)) return false;

    const uint32_t wait_start = ::millis();
    while (st_->client.available() < 4 && static_cast<uint32_t>(::millis() - wait_start) < 1500u) {
        ESP.wdtFeed();
        ::delay(5);
    }
    if (st_->client.available() < 4) {
        disconnectBroker();
        return false;
    }
    uint8_t ack[4] = {};
    st_->client.readBytes(ack, 4);
    if (ack[0] != 0x20 || ack[3] != 0x00) {
        SPM_LOGW(&logger_, kTag, "CONNACK rc=%u", static_cast<unsigned>(ack[3]));
        disconnectBroker();
        return false;
    }

    st_->connected = true;
    st_->last_ping_ms = now_ms;
    publishRaw(will_topic, "online", true);

    char cmd_topic[72];
    snprintf_P(cmd_topic, sizeof(cmd_topic), PSTR("%s/%s/relay/set"), st_->prefix, st_->device_id);
    subscribeRaw(cmd_topic);

    if (st_->ha_discovery && !st_->discovery_sent) {
        st_->discovery_sent = publishHaDiscovery();
    }

    SPM_LOGI(&logger_, kTag, "Connected %s:%u", st_->host, static_cast<unsigned>(st_->port));
    return true;
}

namespace {
void jsonEscapeAppend(char* dst, size_t cap, const char* src) {
    if (!dst || cap == 0) return;
    size_t pos = 0;
    if (src) {
        for (const char* p = src; *p != '\0' && pos + 2 < cap; ++p) {
            const char c = *p;
            if (c == '"' || c == '\\') {
                dst[pos++] = '\\';
                dst[pos++] = c;
            } else if (static_cast<unsigned char>(c) >= 0x20u) {
                dst[pos++] = c;
            }
        }
    }
    dst[pos] = '\0';
}
}  // namespace

bool Esp8266Mqtt::publishHaDiscovery() {
    if (st_ == nullptr) return false;
    char state_t[72];
    char avail_t[72];
    char cmd_t[72];
    snprintf_P(state_t, sizeof(state_t), PSTR("%s/%s/state"), st_->prefix, st_->device_id);
    snprintf_P(avail_t, sizeof(avail_t), PSTR("%s/%s/availability"), st_->prefix, st_->device_id);
    snprintf_P(cmd_t, sizeof(cmd_t), PSTR("%s/%s/relay/set"), st_->prefix, st_->device_id);

    char esc_name[limits::kMaxDeviceNameLen * 2 + 2] = {};
    jsonEscapeAppend(esc_name, sizeof(esc_name), st_->device_name);

    char* buf = scratch::ioBuf();
    char topic[96];

    struct HaSensorSpec {
        const char* id;
        const char* name;
        const char* key;
        const char* unit;
        const char* dev_cls;
        const char* st_cls;
    };
    static const HaSensorSpec kSensors[] = {
        {"power", "Power", "power_w", "W", "power", "measurement"},
        {"voltage", "Voltage", "voltage_v", "V", "voltage", "measurement"},
        {"current", "Current", "current_a", "A", "current", "measurement"},
        {"pf", "PF", "power_factor", "", "power_factor", "measurement"},
        {"daily_kwh", "Daily", "daily_kwh", "kWh", "energy", "total_increasing"},
        {"lifetime_kwh", "Total", "lifetime_kwh", "kWh", "energy", "total_increasing"},
        {"rssi", "RSSI", "rssi_dbm", "dBm", "signal_strength", "measurement"},
        {"pump_state", "State", "pump_state", "", "", ""},
    };

    bool all_ok = true;
    for (const auto& s : kSensors) {
        snprintf_P(topic, sizeof(topic), PSTR("homeassistant/sensor/%s_%s/config"), st_->device_id, s.id);
        snprintf_P(
            buf, scratch::kIoBufSize,
            PSTR("{\"name\":\"%s %s\",\"uniq_id\":\"%s_%s\",\"stat_t\":\"%s\",\"avty_t\":\"%s\","
                 "\"val_tpl\":\"{{ value_json.%s }}\"%s%s%s%s%s%s%s%s%s,"
                 "\"dev\":{\"ids\":[\"%s\"],\"name\":\"%s\",\"mdl\":\"%s\",\"sw\":\"%s\"}}"),
            esc_name, s.name, st_->device_id, s.id, state_t, avail_t, s.key,
            s.unit[0] ? ",\"unit_of_meas\":\"" : "", s.unit, s.unit[0] ? "\"" : "",
            s.dev_cls[0] ? ",\"dev_cla\":\"" : "", s.dev_cls, s.dev_cls[0] ? "\"" : "",
            s.st_cls[0] ? ",\"stat_cla\":\"" : "", s.st_cls, s.st_cls[0] ? "\"" : "",
            st_->device_id, esc_name, st_->board, st_->fw_ver);
        all_ok &= publishRaw(topic, buf, true);
        ESP.wdtFeed();
    }

    snprintf_P(topic, sizeof(topic), PSTR("homeassistant/switch/%s_relay/config"), st_->device_id);
    snprintf_P(
        buf, scratch::kIoBufSize,
        PSTR("{\"name\":\"%s Relay\",\"uniq_id\":\"%s_relay\",\"stat_t\":\"%s\",\"cmd_t\":\"%s\","
             "\"avty_t\":\"%s\",\"val_tpl\":\"{{ 'ON' if value_json.relay_on else 'OFF' }}\","
             "\"pl_on\":\"ON\",\"pl_off\":\"OFF\","
             "\"dev\":{\"ids\":[\"%s\"],\"name\":\"%s\",\"mdl\":\"%s\",\"sw\":\"%s\"}}"),
        esc_name, st_->device_id, state_t, cmd_t, avail_t,
        st_->device_id, esc_name, st_->board, st_->fw_ver);
    all_ok &= publishRaw(topic, buf, true);
    if (all_ok) {
        SPM_LOGI(&logger_, kTag, "Published HA discovery");
    }
    return all_ok;
}

void Esp8266Mqtt::processIncoming(uint32_t /*now_ms*/) {
    if (!isConnected() || st_->client.available() < 2) return;
    const int hdr = st_->client.read();
    if (hdr < 0) return;

    uint32_t mult = 1;
    uint32_t rem_len = 0;
    for (int i = 0; i < 4; ++i) {
        const uint32_t start = ::millis();
        while (!st_->client.available() && static_cast<uint32_t>(::millis() - start) < 200u) {
            ::delay(1);
        }
        const int b = st_->client.read();
        if (b < 0) {
            disconnectBroker();
            return;
        }
        rem_len += static_cast<uint32_t>(b & 0x7F) * mult;
        if ((b & 0x80) == 0) break;
        mult *= 128u;
    }

    const uint8_t ptype = static_cast<uint8_t>(hdr & 0xF0u);
    if (ptype == 0x30u && rem_len >= 2u && rem_len <= 256u) {
        uint8_t pkt[257];
        const size_t got = st_->client.readBytes(pkt, rem_len);
        if (got >= 2u) {
            const uint16_t tlen = static_cast<uint16_t>((pkt[0] << 8) | pkt[1]);
            const uint8_t qos = static_cast<uint8_t>((hdr >> 1) & 0x03u);
            const size_t p_off = 2u + tlen + (qos > 0 ? 2u : 0u);
            if (p_off <= got && handler_ != nullptr) {
                char payload[48] = {};
                size_t plen = got - p_off;
                if (plen >= sizeof(payload)) plen = sizeof(payload) - 1;
                std::memcpy(payload, pkt + p_off, plen);
                payload[plen] = '\0';
                handler_->onMqttRelayCommand(payload);
            }
        }
    } else {
        if (rem_len > 2048u) {
            SPM_LOGW(&logger_, kTag, "Oversized MQTT packet (%lu B); reconnecting",
                     static_cast<unsigned long>(rem_len));
            disconnectBroker();
            return;
        }
        uint32_t left = rem_len;
        const uint32_t drain_start = ::millis();
        while (left > 0 && st_->client.connected() &&
               static_cast<uint32_t>(::millis() - drain_start) < 250u) {
            ESP.wdtFeed();
            if (st_->client.read() < 0) break;
            --left;
        }
        if (left > 0) {
            disconnectBroker();
        }
    }
}

void Esp8266Mqtt::poll(uint32_t now_ms, bool wifi_connected, bool http_busy) {
    if (st_ == nullptr) return;
    if (!wifi_connected) {
        if (st_->connected) disconnectBroker();
        return;
    }
    if (!isConnected()) {
        st_->connected = false;
        if (!http_busy &&
            (st_->last_connect_attempt_ms == 0 ||
             static_cast<uint32_t>(now_ms - st_->last_connect_attempt_ms) >= kReconnectIntervalMs)) {
            connectBroker(now_ms);
        }
        return;
    }

    processIncoming(now_ms);
    if (isConnected() && static_cast<uint32_t>(now_ms - st_->last_ping_ms) >= kPingIntervalMs) {
        st_->last_ping_ms = now_ms;
        sendPacket(0xC0, nullptr, 0);
    }
}

bool Esp8266Mqtt::publishState(const char* json_payload) {
    if (st_ == nullptr || !isConnected() || !json_payload) return false;
    char topic[72];
    snprintf_P(topic, sizeof(topic), PSTR("%s/%s/state"), st_->prefix, st_->device_id);
    return publishRaw(topic, json_payload, false);
}

}  // namespace spm::esp8266
