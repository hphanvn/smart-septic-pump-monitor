#include "config_codec.h"

#include <ArduinoJson.h>
#include <cmath>
#include <cstdio>

#include "scratch_buffers.h"

namespace spm::codec {

namespace {

void setErr(char* err_buf, size_t err_cap, const char* msg) {
    if (err_buf != nullptr && err_cap > 0) {
        copyStr(err_buf, err_cap, msg);
    }
}

bool validFloatRange(float v, float min_v, float max_v) {
    return std::isfinite(v) && v >= min_v && v <= max_v;
}

bool validDeviceId(const char* s) {
    if (!s) return false;
    const size_t n = std::strlen(s);
    if (n < 2 || n >= limits::kMaxDeviceIdLen) return false;
    for (size_t i = 0; i < n; ++i) {
        const char c = s[i];
        const bool ok = (c >= 'a' && c <= 'z') ||
                        (c >= 'A' && c <= 'Z') ||
                        (c >= '0' && c <= '9') ||
                        c == '_' || c == '-';
        if (!ok) return false;
    }
    return true;
}

bool applyParsedConfigDoc(JsonDocument& doc,
                          DeviceConfig& cfg,
                          char* err_buf,
                          size_t err_cap);

}  // namespace

bool applyCalibrationJson(const char* json,
                          size_t len,
                          CalibrationData& cal,
                          char* err_buf,
                          size_t err_cap) {
    if (json == nullptr || len == 0) {
        setErr(err_buf, err_cap, "Empty calibration JSON");
        return false;
    }

    auto& doc = scratch::jsonDoc();
    const DeserializationError err = deserializeJson(doc, json, len);
    if (err) {
        setErr(err_buf, err_cap, err.c_str());
        return false;
    }
    if (!doc.is<JsonObjectConst>()) {
        setErr(err_buf, err_cap, "Expected JSON object");
        return false;
    }

    CalibrationData candidate = cal;
    if (doc.containsKey("voltage_cal")) {
        candidate.voltage_cal = doc["voltage_cal"].as<float>();
    }
    if (doc.containsKey("current_cal")) {
        candidate.current_cal = doc["current_cal"].as<float>();
    }
    if (doc.containsKey("power_cal")) {
        candidate.power_cal = doc["power_cal"].as<float>();
    }

    if (!candidate.isValid()) {
        setErr(err_buf, err_cap, "Calibration multipliers must be in [0.1, 10.0]");
        return false;
    }

    cal = candidate;
    return true;
}

bool applyConfigJson(const char* json,
                     size_t len,
                     DeviceConfig& cfg,
                     char* err_buf,
                     size_t err_cap) {
    if (json == nullptr || len == 0) {
        setErr(err_buf, err_cap, "Empty config JSON");
        return false;
    }
    auto& doc = scratch::jsonDoc();
    const DeserializationError err = deserializeJson(doc, json, len);
    if (err) {
        setErr(err_buf, err_cap, err.c_str());
        return false;
    }
    return applyParsedConfigDoc(doc, cfg, err_buf, err_cap);
}

bool applyConfigJsonMutable(char* json,
                            size_t len,
                            DeviceConfig& cfg,
                            char* err_buf,
                            size_t err_cap) {
    if (json == nullptr || len == 0) {
        setErr(err_buf, err_cap, "Empty config JSON");
        return false;
    }
    auto& doc = scratch::jsonDoc();
    const DeserializationError err = deserializeJson(doc, json, len);
    if (err) {
        setErr(err_buf, err_cap, err.c_str());
        return false;
    }
    return applyParsedConfigDoc(doc, cfg, err_buf, err_cap);
}

namespace {

bool applyParsedConfigDoc(JsonDocument& doc,
                          DeviceConfig& cfg,
                          char* err_buf,
                          size_t err_cap) {
    if (!doc.is<JsonObjectConst>()) {
        setErr(err_buf, err_cap, "Expected JSON object");
        return false;
    }

    DeviceConfig next = cfg;

    auto copyOptStr = [&](const char* key, char* dst, size_t dst_size, bool ignore_empty_secret) {
        if (!doc.containsKey(key)) return;
        const char* val = doc[key].as<const char*>();
        if (val == nullptr) return;
        if (ignore_empty_secret && val[0] == '\0') return;
        copyStr(dst, dst_size, val);
    };

    if (doc.containsKey("device_id")) {
        const char* did = doc["device_id"].as<const char*>();
        if (did && did[0] != '\0') {
            if (!validDeviceId(did)) {
                setErr(err_buf, err_cap, "Invalid device_id format");
                return false;
            }
            copyStr(next.device_id, sizeof(next.device_id), did);
        }
    }
    copyOptStr("device_name", next.device_name, sizeof(next.device_name), false);
    copyOptStr("wifi_ssid", next.wifi_ssid, sizeof(next.wifi_ssid), false);
    copyOptStr("wifi_password", next.wifi_password, sizeof(next.wifi_password), true);
    copyOptStr("backend_url", next.backend_url, sizeof(next.backend_url), false);
    copyOptStr("api_key", next.api_key, sizeof(next.api_key), true);
    copyOptStr("tls_pin", next.tls_pin, sizeof(next.tls_pin), false);
    copyOptStr("local_admin_password", next.local_admin_password,
               sizeof(next.local_admin_password), true);
    copyOptStr("udp_log_host", next.udp_log_host, sizeof(next.udp_log_host), false);
    copyOptStr("timezone_posix", next.timezone_posix, sizeof(next.timezone_posix), false);

    if (doc.containsKey("clear_local_admin_password") &&
        doc["clear_local_admin_password"].as<bool>()) {
        next.local_admin_password[0] = '\0';
    }
    if (doc.containsKey("unpair") && doc["unpair"].as<bool>()) {
        next.backend_url[0] = '\0';
        next.api_key[0] = '\0';
    }

    if (doc.containsKey("tls_mode")) {
        TlsMode mode{};
        if (!parseTlsMode(doc["tls_mode"].as<const char*>(), mode)) {
            setErr(err_buf, err_cap, "Invalid tls_mode");
            return false;
        }
        next.tls_mode = mode;
    }

    if (doc.containsKey("arduino_ota_enabled")) {
        next.arduino_ota_enabled = doc["arduino_ota_enabled"].as<bool>();
    }
    if (doc.containsKey("udp_log_port")) {
        const long p = doc["udp_log_port"].as<long>();
        if (p < 0 || p > 65535) {
            setErr(err_buf, err_cap, "udp_log_port out of range");
            return false;
        }
        next.udp_log_port = static_cast<uint16_t>(p);
    }

    if (doc.containsKey("telemetry_running_sec")) {
        const long v = doc["telemetry_running_sec"].as<long>();
        if (v < 2 || v > 300) {
            setErr(err_buf, err_cap, "telemetry_running_sec must be 2..300");
            return false;
        }
        next.telemetry_running_sec = static_cast<uint16_t>(v);
    }
    if (doc.containsKey("telemetry_idle_sec")) {
        const long v = doc["telemetry_idle_sec"].as<long>();
        if (v < 5 || v > 3600) {
            setErr(err_buf, err_cap, "telemetry_idle_sec must be 5..3600");
            return false;
        }
        next.telemetry_idle_sec = static_cast<uint16_t>(v);
    }

    if (doc.containsKey("start_threshold_w")) {
        const float v = doc["start_threshold_w"].as<float>();
        if (!validFloatRange(v, 1.0f, 3600.0f)) {
            setErr(err_buf, err_cap, "start_threshold_w out of range");
            return false;
        }
        next.start_threshold_w = v;
    }
    if (doc.containsKey("stop_threshold_w")) {
        const float v = doc["stop_threshold_w"].as<float>();
        if (!validFloatRange(v, 0.0f, 3600.0f)) {
            setErr(err_buf, err_cap, "stop_threshold_w out of range");
            return false;
        }
        next.stop_threshold_w = v;
    }
    if (next.stop_threshold_w >= next.start_threshold_w) {
        setErr(err_buf, err_cap, "stop_threshold_w must be < start_threshold_w");
        return false;
    }

    if (doc.containsKey("start_debounce_ms")) {
        const long v = doc["start_debounce_ms"].as<long>();
        if (v < 0 || v > 60000) {
            setErr(err_buf, err_cap, "start_debounce_ms must be 0..60000");
            return false;
        }
        next.start_debounce_ms = static_cast<uint32_t>(v);
    }
    if (doc.containsKey("stop_debounce_ms")) {
        const long v = doc["stop_debounce_ms"].as<long>();
        if (v < 0 || v > 60000) {
            setErr(err_buf, err_cap, "stop_debounce_ms must be 0..60000");
            return false;
        }
        next.stop_debounce_ms = static_cast<uint32_t>(v);
    }

    if (doc.containsKey("max_run_minutes")) {
        const float v = doc["max_run_minutes"].as<float>();
        if (!validFloatRange(v, 0.0f, 1440.0f)) {
            setErr(err_buf, err_cap, "max_run_minutes must be 0..1440");
            return false;
        }
        next.max_run_minutes = v;
    }

    if (doc.containsKey("lockout_mode")) {
        LockoutMode m{};
        if (!parseLockoutMode(doc["lockout_mode"].as<const char*>(), m)) {
            setErr(err_buf, err_cap, "Invalid lockout_mode");
            return false;
        }
        next.lockout_mode = m;
    }

    if (doc.containsKey("cooldown_minutes")) {
        const float v = doc["cooldown_minutes"].as<float>();
        if (!validFloatRange(v, 0.1f, 1440.0f)) {
            setErr(err_buf, err_cap, "cooldown_minutes must be 0.1..1440");
            return false;
        }
        next.cooldown_minutes = v;
    }

    if (doc.containsKey("max_amps")) {
        const float v = doc["max_amps"].as<float>();
        if (!validFloatRange(v, 0.5f, 15.0f)) {
            setErr(err_buf, err_cap, "max_amps must be 0.5..15.0");
            return false;
        }
        next.max_amps = v;
    }

    if (doc.containsKey("overcurrent_ms")) {
        const long v = doc["overcurrent_ms"].as<long>();
        if (v < 500 || v > 60000) {
            setErr(err_buf, err_cap, "overcurrent_ms must be 500..60000");
            return false;
        }
        next.overcurrent_ms = static_cast<uint32_t>(v);
    }

    if (doc.containsKey("dry_run_min_watts")) {
        const float v = doc["dry_run_min_watts"].as<float>();
        if (!validFloatRange(v, 0.0f, 3600.0f)) {
            setErr(err_buf, err_cap, "dry_run_min_watts out of range");
            return false;
        }
        next.dry_run_min_watts = v;
    }

    if (doc.containsKey("dry_run_ms")) {
        const long v = doc["dry_run_ms"].as<long>();
        if (v < 1000 || v > 300000) {
            setErr(err_buf, err_cap, "dry_run_ms must be 1000..300000");
            return false;
        }
        next.dry_run_ms = static_cast<uint32_t>(v);
    }

    if (doc.containsKey("relay_boot_policy")) {
        RelayBootPolicy p{};
        if (!parseRelayBootPolicy(doc["relay_boot_policy"].as<const char*>(), p)) {
            setErr(err_buf, err_cap, "Invalid relay_boot_policy");
            return false;
        }
        next.relay_boot_policy = p;
    }

    if (doc.containsKey("last_relay_state")) {
        next.last_relay_state = doc["last_relay_state"].as<bool>();
    }

    if (doc.containsKey("button_single_tap_enabled")) {
        next.button_single_tap_enabled = doc["button_single_tap_enabled"].as<bool>();
    }

    // Standalone Direct Push Alerts (e.g. ntfy.sh / webhook)
    if (doc.containsKey("direct_alert_enabled")) {
        next.direct_alert_enabled = doc["direct_alert_enabled"].as<bool>();
    }
    copyOptStr("direct_alert_url", next.direct_alert_url, sizeof(next.direct_alert_url), false);

    // Optional MQTT / Home Assistant Auto-Discovery
    if (doc.containsKey("mqtt_enabled")) {
        next.mqtt_enabled = doc["mqtt_enabled"].as<bool>();
    }
    copyOptStr("mqtt_host", next.mqtt_host, sizeof(next.mqtt_host), false);
    if (doc.containsKey("mqtt_port")) {
        const long p = doc["mqtt_port"].as<long>();
        if (p < 1 || p > 65535) {
            setErr(err_buf, err_cap, "mqtt_port must be 1..65535");
            return false;
        }
        next.mqtt_port = static_cast<uint16_t>(p);
    }
    copyOptStr("mqtt_user", next.mqtt_user, sizeof(next.mqtt_user), false);
    copyOptStr("mqtt_password", next.mqtt_password, sizeof(next.mqtt_password), true);
    copyOptStr("mqtt_prefix", next.mqtt_prefix, sizeof(next.mqtt_prefix), false);
    if (next.mqtt_prefix[0] == '\0') {
        copyStr(next.mqtt_prefix, sizeof(next.mqtt_prefix), "smartpump");
    }
    if (doc.containsKey("mqtt_ha_discovery")) {
        next.mqtt_ha_discovery = doc["mqtt_ha_discovery"].as<bool>();
    }

    // Compact local daily schedules string: "en,HH:MM,daysMask,actionOn;..." (up to 4 slots)
    if (doc.containsKey("schedules")) {
        const char* s = doc["schedules"].as<const char*>();
        if (s != nullptr) {
            for (size_t i = 0; i < limits::kMaxSchedules; ++i) {
                next.schedules[i] = ScheduleRule{};
            }
            const char* p = s;
            for (size_t i = 0; i < limits::kMaxSchedules && *p != '\0'; ++i) {
                unsigned en = 0, hh = 0, mm = 0, mask = 0x7F, on = 1;
                if (std::sscanf(p, "%u,%u:%u,%u,%u", &en, &hh, &mm, &mask, &on) == 5 &&
                    hh <= 23u && mm <= 59u) {
                    next.schedules[i].enabled = (en != 0);
                    next.schedules[i].hour = static_cast<uint8_t>(hh);
                    next.schedules[i].minute = static_cast<uint8_t>(mm);
                    next.schedules[i].days_mask = static_cast<uint8_t>(mask & 0x7Fu);
                    next.schedules[i].action_on = (on != 0);
                }
                const char* semi = std::strchr(p, ';');
                if (!semi) break;
                p = semi + 1;
            }
        }
    }

    // Inline calibration fields (supported in both full config and calibration updates)
    CalibrationData cal = next.calibration;
    if (doc.containsKey("voltage_cal")) cal.voltage_cal = doc["voltage_cal"].as<float>();
    if (doc.containsKey("current_cal")) cal.current_cal = doc["current_cal"].as<float>();
    if (doc.containsKey("power_cal")) cal.power_cal = doc["power_cal"].as<float>();
    if (!cal.isValid()) {
        setErr(err_buf, err_cap, "Calibration multipliers must be in [0.1, 10.0]");
        return false;
    }
    next.calibration = cal;

    cfg = next;
    return true;
}

}  // namespace

size_t serializeConfigJson(const DeviceConfig& cfg,
                           bool redact_secrets,
                           char* out_buf,
                           size_t out_cap) {
    if (out_buf == nullptr || out_cap == 0) {
        return 0;
    }

    auto& doc = scratch::jsonDoc();
    doc["schema_version"] = cfg.schema_version;
    doc["device_id"] = cfg.device_id;
    doc["device_name"] = cfg.device_name;
    doc["wifi_ssid"] = cfg.wifi_ssid;
    if (!redact_secrets) {
        doc["wifi_password"] = cfg.wifi_password;
        doc["api_key"] = cfg.api_key;
        doc["local_admin_password"] = cfg.local_admin_password;
        doc["mqtt_password"] = cfg.mqtt_password;
    } else {
        doc["wifi_password_set"] = (cfg.wifi_password[0] != '\0');
        doc["api_key_set"] = (cfg.api_key[0] != '\0');
        doc["local_admin_password_set"] = (cfg.local_admin_password[0] != '\0');
        doc["mqtt_password_set"] = (cfg.mqtt_password[0] != '\0');
    }
    doc["backend_url"] = cfg.backend_url;
    doc["tls_mode"] = toString(cfg.tls_mode);
    doc["tls_pin"] = cfg.tls_pin;
    doc["arduino_ota_enabled"] = cfg.arduino_ota_enabled;
    doc["udp_log_host"] = cfg.udp_log_host;
    doc["udp_log_port"] = cfg.udp_log_port;
    doc["timezone_posix"] = cfg.timezone_posix;
    doc["telemetry_running_sec"] = cfg.telemetry_running_sec;
    doc["telemetry_idle_sec"] = cfg.telemetry_idle_sec;

    doc["start_threshold_w"] = cfg.start_threshold_w;
    doc["start_debounce_ms"] = cfg.start_debounce_ms;
    doc["stop_threshold_w"] = cfg.stop_threshold_w;
    doc["stop_debounce_ms"] = cfg.stop_debounce_ms;
    doc["max_run_minutes"] = cfg.max_run_minutes;
    doc["lockout_mode"] = toString(cfg.lockout_mode);
    doc["cooldown_minutes"] = cfg.cooldown_minutes;
    doc["max_amps"] = cfg.max_amps;
    doc["overcurrent_ms"] = cfg.overcurrent_ms;
    doc["dry_run_min_watts"] = cfg.dry_run_min_watts;
    doc["dry_run_ms"] = cfg.dry_run_ms;
    doc["relay_boot_policy"] = toString(cfg.relay_boot_policy);
    doc["last_relay_state"] = cfg.last_relay_state;
    doc["button_single_tap_enabled"] = cfg.button_single_tap_enabled;
    doc["direct_alert_enabled"] = cfg.direct_alert_enabled;
    doc["direct_alert_url"] = cfg.direct_alert_url;
    doc["mqtt_enabled"] = cfg.mqtt_enabled;
    doc["mqtt_host"] = cfg.mqtt_host;
    doc["mqtt_port"] = cfg.mqtt_port;
    doc["mqtt_user"] = cfg.mqtt_user;
    doc["mqtt_prefix"] = cfg.mqtt_prefix;
    doc["mqtt_ha_discovery"] = cfg.mqtt_ha_discovery;

    char sched_buf[96] = {};
    size_t spos = 0;
    for (size_t i = 0; i < limits::kMaxSchedules; ++i) {
        const ScheduleRule& r = cfg.schedules[i];
        const int n = std::snprintf(
            sched_buf + spos, sizeof(sched_buf) - spos, "%s%u,%02u:%02u,%u,%u",
            i == 0 ? "" : ";",
            r.enabled ? 1u : 0u,
            static_cast<unsigned>(r.hour),
            static_cast<unsigned>(r.minute),
            static_cast<unsigned>(r.days_mask),
            r.action_on ? 1u : 0u);
        if (n > 0 && spos + static_cast<size_t>(n) < sizeof(sched_buf)) {
            spos += static_cast<size_t>(n);
        }
    }
    doc["schedules"] = sched_buf;

    doc["voltage_cal"] = cfg.calibration.voltage_cal;
    doc["current_cal"] = cfg.calibration.current_cal;
    doc["power_cal"] = cfg.calibration.power_cal;

    return serializeJson(doc, out_buf, out_cap);
}

}  // namespace spm::codec
