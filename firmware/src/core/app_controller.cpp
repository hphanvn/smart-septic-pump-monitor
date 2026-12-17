#include "app_controller.h"

#include <ArduinoJson.h>
#include <cmath>
#include <cstdio>
#include <cstring>

#include "config_codec.h"
#include "scratch_buffers.h"

namespace spm {

namespace {
constexpr const char* kTag = "APP";
constexpr const char* kConfigKey = "config";
constexpr const char* kLockoutKey = "lockout";
constexpr const char* kBootCountKey = "boot_cnt";
constexpr uint32_t kSafeModeWifiFallbackMs = 20000;
constexpr uint32_t kRebootFlushDelayMs = 600;
constexpr uint32_t kRelayRestoreDebounceMs = 5000;

bool isLockoutState(PumpState s) {
    return s == PumpState::LockoutAutoShutoff ||
           s == PumpState::LockoutOvercurrent;
}

bool urlsShareSameHost(const char* a, const char* b) {
    if (!a || !b || a[0] == '\0' || b[0] == '\0') return false;
    auto parseOrigin = [](const char* url, bool& is_https, const char*& host,
                          size_t& host_len, uint16_t& port) -> bool {
        if (std::strncmp(url, "https://", 8) == 0) {
            is_https = true;
            host = url + 8;
            port = 443;
        } else if (std::strncmp(url, "http://", 7) == 0) {
            is_https = false;
            host = url + 7;
            port = 80;
        } else {
            return false;
        }
        const char* slash = std::strchr(host, '/');
        const char* end = slash ? slash : (host + std::strlen(host));
        const char* colon = nullptr;
        for (const char* p = host; p < end; ++p) {
            if (*p == ':') colon = p;
        }
        host_len = static_cast<size_t>((colon ? colon : end) - host);
        if (colon && colon + 1 < end) {
            uint32_t pnum = 0;
            for (const char* p = colon + 1; p < end; ++p) {
                if (*p < '0' || *p > '9') return false;
                pnum = pnum * 10u + static_cast<uint32_t>(*p - '0');
            }
            if (pnum == 0 || pnum > 65535u) return false;
            port = static_cast<uint16_t>(pnum);
        }
        return host_len > 0;
    };

    bool https_a = false, https_b = false;
    const char* host_a = nullptr;
    const char* host_b = nullptr;
    size_t len_a = 0, len_b = 0;
    uint16_t port_a = 0, port_b = 0;
    if (!parseOrigin(a, https_a, host_a, len_a, port_a) ||
        !parseOrigin(b, https_b, host_b, len_b, port_b)) {
        return false;
    }
    if (https_a != https_b || len_a != len_b || port_a != port_b) {
        return false;
    }
    for (size_t i = 0; i < len_a; ++i) {
        char ca = host_a[i];
        char cb = host_b[i];
        if (ca >= 'A' && ca <= 'Z') ca = static_cast<char>(ca - 'A' + 'a');
        if (cb >= 'A' && cb <= 'Z') cb = static_cast<char>(cb - 'A' + 'a');
        if (ca != cb) return false;
    }
    return true;
}

bool constantTimeEquals(const char* a, const char* b) {
    if (!a || !b) return false;
    const size_t la = std::strlen(a);
    const size_t lb = std::strlen(b);
    if (la != lb) return false;
    uint8_t diff = 0;
    for (size_t i = 0; i < la; ++i) {
        diff |= static_cast<uint8_t>(a[i] ^ b[i]);
    }
    return diff == 0;
}

size_t decodeBase64(const char* in, char* out, size_t out_cap) {
    if (!in || !out || out_cap == 0) return 0;
    auto val = [](char c) -> int {
        if (c >= 'A' && c <= 'Z') return c - 'A';
        if (c >= 'a' && c <= 'z') return c - 'a' + 26;
        if (c >= '0' && c <= '9') return c - '0' + 52;
        if (c == '+') return 62;
        if (c == '/') return 63;
        return -1;
    };
    size_t pos = 0;
    int buf = 0;
    int bits = 0;
    for (const char* p = in; *p != '\0' && *p != '='; ++p) {
        const int v = val(*p);
        if (v < 0) continue;
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            if (pos + 1 < out_cap) {
                out[pos++] = static_cast<char>((buf >> bits) & 0xFF);
            }
        }
    }
    out[pos] = '\0';
    return pos;
}

}  // namespace

AppController::AppController(board::BoardContext& board)
    : board_(board),
      safe_mode_(board.platform, board.logger),
      energy_(board.platform, board.storage, board.logger),
      pump_(board.platform, board.actuator, board.logger, this),
      sessions_(board.storage, board.logger),
      telemetry_(board.platform, board.network, sessions_, board.logger, *this) {}

void AppController::begin() {
    boot_ms_ = board_.platform.millis();
    board_.platform.watchdogInit(defaults::kWatchdogTimeoutMs);

    board_.indicator.begin();
    board_.indicator.setPattern(IndicatorPattern::Boot);
    board_.indicator.update(boot_ms_);

    board_.input.begin();

    SPM_LOGI(&board_.logger, kTag, "Booting SmartPowerMonitor v%s board=%s heap=%luB",
             defaults::kFirmwareVersion,
             board_.platform.boardName(),
             static_cast<unsigned long>(board_.platform.freeHeapBytes()));

    if (!board_.storage.begin()) {
        SPM_LOGE(&board_.logger, kTag, "Storage mount failed!");
    }

    loadConfig();
    if (config_.device_id[0] == '\0') {
        board_.platform.getDefaultDeviceId(config_.device_id, sizeof(config_.device_id));
    }

    if (config_.udp_log_host[0] != '\0' && config_.udp_log_port > 0) {
        board_.logger.configureUdp(config_.udp_log_host, config_.udp_log_port);
    }

    const bool in_safe_mode = safe_mode_.evaluateAtBoot();

    if (in_safe_mode) {
        // SAFE MODE: relay held fail-safe OFF, disable pump/telemetry loops,
        // connect Wi-Fi (or launch Rescue AP) and serve ONLY rescue OTA/diagnostics.
        board_.actuator.begin(false);
        board_.indicator.setPattern(IndicatorPattern::SafeMode);
        board_.network.begin(config_.device_id, config_.wifi_ssid, config_.wifi_password);
        if (!config_.hasWifiCredentials()) {
            startApWithPrefix("PumpNode-Rescue-", true);
        }
        board_.network.startLocalServer(this, &board_.ota, /*safe_mode_only=*/true);

        AlertEvent ev{};
        ev.type = AlertType::SafeMode;
        ev.severity = AlertSeverity::Critical;
        std::snprintf(ev.message, sizeof(ev.message),
                      "Device entered Safe Mode after %lu abnormal resets (reason=%s).",
                      static_cast<unsigned long>(safe_mode_.crashCount()),
                      toString(safe_mode_.bootResetReason()));
        telemetry_.enqueueAlert(ev);
        SPM_LOGE(&board_.logger, kTag, "%s", ev.message);
        return;
    }

    // NORMAL MODE:
    energy_.begin();
    pump_.setBootCounter(loadAndBumpBootCount());
    sessions_.begin();

    const PumpState persisted_lockout = loadPersistedLockout();
    const bool init_relay = (persisted_lockout != PumpState::Idle)
                                ? false
                                : computeInitialRelayState();
    board_.actuator.begin(init_relay);
    if (persisted_lockout != PumpState::Idle) {
        pump_.restoreLockout(persisted_lockout, boot_ms_);
        SPM_LOGW(&board_.logger, kTag, "Restored persisted lockout (%s) across reboot",
                 toString(persisted_lockout));
    }
    if (board_.actuator.isInitialUsbSafeMode()) {
        SPM_LOGW(&board_.logger, kTag, "INITIAL_USB_FLASH_MODE=1: relay forced OFF at boot");
    }

    if (board_.meter.begin()) {
        board_.meter.setCalibration(config_.calibration);
        SPM_LOGI(&board_.logger, kTag, "Power meter ready: driver=%s", board_.meter.driverName());
    } else {
        SPM_LOGE(&board_.logger, kTag, "Power meter init failed!");
    }

    board_.platform.configureSntp(config_.timezone_posix,
                                  defaults::kSntpServer1,
                                  defaults::kSntpServer2);

    board_.network.begin(config_.device_id, config_.wifi_ssid, config_.wifi_password);
    if (!config_.hasWifiCredentials()) {
        startApWithPrefix("PumpNode-Setup-", false);
    }
    board_.network.startLocalServer(this, &board_.ota, /*safe_mode_only=*/false);

    if (config_.arduino_ota_enabled) {
        board_.network.enableArduinoOta(true, config_.device_id, config_.local_admin_password);
    }
    configureMqttClient();

    // Report abnormal single-reset recovery to backend when online.
    if (isAbnormalReset(safe_mode_.bootResetReason())) {
        AlertEvent ev{};
        ev.type = AlertType::BootRecovery;
        ev.severity = AlertSeverity::Warning;
        std::snprintf(ev.message, sizeof(ev.message),
                      "Recovered from abnormal reset (%s, count=%lu).",
                      toString(safe_mode_.bootResetReason()),
                      static_cast<unsigned long>(safe_mode_.crashCount()));
        telemetry_.enqueueAlert(ev);
    }
}

void AppController::tick() {
    const uint32_t now_ms = board_.platform.millis();
    board_.platform.watchdogFeed();

    board_.network.poll(now_ms);
    safe_mode_.tick(now_ms);

    // Execute deferred clean reboot once HTTP responses / ACKs finish flushing.
    if (!reboot_scheduled_ && board_.ota.shouldRebootAfterOta()) {
        board_.ota.clearRebootFlag();
        energy_.persistNow(now_ms);
        scheduleCleanReboot(kRebootFlushDelayMs);
    }
    if (reboot_scheduled_ && static_cast<int32_t>(now_ms - reboot_at_ms_) >= 0) {
        SPM_LOGI(&board_.logger, kTag, "Executing clean reboot now");
        if (!safe_mode_.isSafeMode()) {
            if (relay_state_dirty_ && config_.relay_boot_policy == RelayBootPolicy::RestoreLast) {
                saveConfig();
            }
            energy_.persistNow(now_ms);
        }
        safe_mode_.prepareCleanReboot();
        board_.platform.reboot();
        return;
    }

    // SAFE MODE loop: keep pump & telemetry loops disabled; serve rescue OTA + notify once if Wi-Fi connects.
    if (safe_mode_.isSafeMode()) {
        if (!board_.network.isConnected() &&
            !board_.network.isFallbackApActive() &&
            static_cast<uint32_t>(now_ms - boot_ms_) >= kSafeModeWifiFallbackMs) {
            startApWithPrefix("PumpNode-Rescue-", true);
        }
        if (board_.network.isConnected() && !safe_mode_alert_sent_ &&
            (config_.hasBackendConfigured() || config_.hasDirectAlertConfigured())) {
            telemetry_.tickAlertsOnly(config_, now_ms);
            safe_mode_alert_sent_ = (telemetry_.alertsSentCount() > 0);
        }
        board_.indicator.setPattern(IndicatorPattern::SafeMode);
        board_.indicator.update(now_ms);
        return;
    }

    // NORMAL MODE loop:
    // 1) Power meter polling, 64-bit energy accumulation, and pump protection state machine.
    board_.meter.poll(now_ms);
    PowerSample sample{};
    if (board_.meter.readSample(sample)) {
        latest_sample_ = sample;
        energy_.ingestSample(sample, now_ms);
        pump_.update(sample, config_, now_ms);
    } else {
        // Time-only tick guarantees max-runtime auto-shutoff & cooldown fire on time.
        pump_.tick(config_, now_ms);
    }
    energy_.tick(now_ms);

    // 2) Physical pushbutton events.
    const ButtonEvent btn = board_.input.poll(now_ms);
    if (btn != ButtonEvent::None) {
        handleButtonEvent(btn, now_ms);
    }

    // 2b) Local one-shot relay countdown timer & offline daily schedules.
    if (timer_active_ && static_cast<int32_t>(now_ms - timer_fire_at_ms_) >= 0) {
        timer_active_ = false;
        const bool target = timer_target_on_;
        if (pump_.requestRelay(target, config_, now_ms)) {
            markRelayStateForRestore(board_.actuator.getState(), now_ms);
            mqtt_dirty_ = true;
            telemetry_.requestImmediateTelemetry();
            SPM_LOGI(&board_.logger, kTag, "Countdown timer fired -> relay %s",
                     target ? "ON" : "OFF");
        } else {
            SPM_LOGW(&board_.logger, kTag, "Countdown timer blocked by lockout");
        }
    }
    checkLocalSchedules(now_ms);

    // 3) SNTP refresh on Wi-Fi connect and every 6 hours.
    const bool wifi_now = board_.network.isConnected();
    if (wifi_now && !wifi_was_connected_) {
        board_.platform.triggerSntpSync();
        last_sntp_sync_ms_ = now_ms;
        telemetry_.requestImmediateTelemetry();
        mqtt_dirty_ = true;
    } else if (wifi_now &&
               static_cast<uint32_t>(now_ms - last_sntp_sync_ms_) >=
                   defaults::kSntpResyncIntervalSec * 1000u) {
        board_.platform.triggerSntpSync();
        last_sntp_sync_ms_ = now_ms;
    }
    wifi_was_connected_ = wifi_now;

    // 4) Execute pending 6-digit pairing claim (off HTTP server stack), then outbound telemetry & MQTT.
    processPendingPairClaim();
    telemetry_.tick(config_, buildTelemetrySnapshot(now_ms), now_ms);
    publishMqttIfDue(now_ms);

    if (relay_state_dirty_ &&
        static_cast<uint32_t>(now_ms - relay_state_dirty_at_ms_) >= kRelayRestoreDebounceMs) {
        if (config_.relay_boot_policy == RelayBootPolicy::RestoreLast) {
            saveConfig();
        } else {
            relay_state_dirty_ = false;
        }
    }

    // 5) Visual status LED pattern.
    updateIndicator(now_ms);
}

// ============================================================================
// IPumpEventListener
// ============================================================================
void AppController::onPumpStateChanged(PumpState old_state, PumpState new_state) {
    const uint32_t now_ms = board_.platform.millis();
    if (isLockoutState(new_state)) {
        persistLockoutState(new_state);
        markRelayStateForRestore(false, now_ms);
    } else if (isLockoutState(old_state)) {
        persistLockoutState(PumpState::Idle);
    }
    telemetry_.requestImmediateTelemetry();
    mqtt_dirty_ = true;
}

void AppController::onSessionCompleted(const SessionRecord& record) {
    const uint32_t dur_sec = static_cast<uint32_t>(std::lround(record.duration_sec));
    energy_.onPumpCycleCompleted(dur_sec, board_.platform.millis());
    sessions_.recordSession(record);
}

void AppController::onAlertRaised(const AlertEvent& alert) {
    telemetry_.enqueueAlert(alert);
}

// ============================================================================
// ICommandHandler (Remote commands from Web App)
// ============================================================================
CommandStatus AppController::executeCommand(const RemoteCommand& cmd,
                                            char* out_msg,
                                            size_t out_cap) {
    const uint32_t now_ms = board_.platform.millis();

    if (safe_mode_.isSafeMode() &&
        cmd.type != CommandType::Reboot &&
        cmd.type != CommandType::TriggerOta) {
        copyStr(out_msg, out_cap, "Rejected: device in Safe Mode");
        return CommandStatus::Failed;
    }

    switch (cmd.type) {
        case CommandType::RelayOn: {
            if (!pump_.requestRelay(true, config_, now_ms)) {
                copyStr(out_msg, out_cap, "Relay ON rejected: device is locked out");
                return CommandStatus::Failed;
            }
            markRelayStateForRestore(true, now_ms);
            mqtt_dirty_ = true;
            copyStr(out_msg, out_cap, "Relay energized");
            return CommandStatus::Success;
        }

        case CommandType::RelayOff: {
            pump_.requestRelay(false, config_, now_ms);
            markRelayStateForRestore(false, now_ms);
            mqtt_dirty_ = true;
            copyStr(out_msg, out_cap, "Relay turned OFF");
            return CommandStatus::Success;
        }

        case CommandType::ResetLockout: {
            bool relay_on = true;
            {
                auto& doc = scratch::jsonDoc();
                if (!deserializeJson(doc, cmd.payload_json) && doc.containsKey("relay_on")) {
                    relay_on = doc["relay_on"].as<bool>();
                }
            }
            pump_.resetLockout(relay_on, config_, now_ms);
            markRelayStateForRestore(relay_on, now_ms);
            mqtt_dirty_ = true;
            copyStr(out_msg, out_cap, relay_on ? "Lockout cleared; relay ON"
                                               : "Lockout cleared; relay OFF");
            return CommandStatus::Success;
        }

        case CommandType::UpdateConfig: {
            char prev_ssid[limits::kMaxSsidLen];
            char prev_pass[limits::kMaxPassLen];
            char prev_url[limits::kMaxUrlLen];
            char prev_key[limits::kMaxTokenLen];
            copyStr(prev_ssid, sizeof(prev_ssid), config_.wifi_ssid);
            copyStr(prev_pass, sizeof(prev_pass), config_.wifi_password);
            copyStr(prev_url, sizeof(prev_url), config_.backend_url);
            copyStr(prev_key, sizeof(prev_key), config_.api_key);

            const size_t plen = std::strlen(cmd.payload_json);
            if (plen >= scratch::kIoBufSize) {
                copyStr(out_msg, out_cap, "Config payload too large");
                return CommandStatus::Failed;
            }
            char* io = scratch::ioBuf();
            std::memcpy(io, cmd.payload_json, plen + 1);

            char err[96] = {};
            if (!codec::applyConfigJsonMutable(io, plen, config_, err, sizeof(err))) {
                copyStr(out_msg, out_cap, err);
                return CommandStatus::Failed;
            }
            if (!saveConfig()) {
                copyStr(out_msg, out_cap, "Failed atomic config save");
                return CommandStatus::Failed;
            }
            const bool wifi_changed = (std::strcmp(prev_ssid, config_.wifi_ssid) != 0) ||
                                      (std::strcmp(prev_pass, config_.wifi_password) != 0);
            const bool backend_changed = (std::strcmp(prev_url, config_.backend_url) != 0) ||
                                         (std::strcmp(prev_key, config_.api_key) != 0);
            applyRuntimeConfigSideEffects(wifi_changed);
            if (backend_changed && config_.hasBackendConfigured()) {
                sessions_.requeueRecentHistory();
            }
            copyStr(out_msg, out_cap, "Config updated and persisted");
            return CommandStatus::Success;
        }

        case CommandType::UpdateCalibration: {
            char err[96] = {};
            if (!codec::applyCalibrationJson(cmd.payload_json, std::strlen(cmd.payload_json),
                                             config_.calibration, err, sizeof(err))) {
                copyStr(out_msg, out_cap, err);
                return CommandStatus::Failed;
            }
            board_.meter.setCalibration(config_.calibration);
            if (!saveConfig()) {
                copyStr(out_msg, out_cap, "Calibration applied but save failed");
                return CommandStatus::Failed;
            }
            copyStr(out_msg, out_cap, "Calibration updated and persisted");
            return CommandStatus::Success;
        }

        case CommandType::TriggerOta: {
            OtaRequest req{};
            {
                auto& doc = scratch::jsonDoc();
                if (deserializeJson(doc, cmd.payload_json)) {
                    copyStr(out_msg, out_cap, "Invalid OTA payload JSON");
                    return CommandStatus::Failed;
                }
                copyStr(req.url, sizeof(req.url), doc["url"].as<const char*>());
                copyStr(req.version, sizeof(req.version), doc["version"].as<const char*>());
                copyStr(req.md5, sizeof(req.md5), doc["md5"].as<const char*>());
                copyStr(req.sha256, sizeof(req.sha256), doc["sha256"].as<const char*>());
            }

            if (req.url[0] == '\0') {
                copyStr(out_msg, out_cap, "Missing OTA url");
                return CommandStatus::Failed;
            }

            const bool same_host = urlsShareSameHost(req.url, config_.backend_url);
            if (!same_host && std::strncmp(req.url, "https://", 8) != 0) {
                copyStr(out_msg, out_cap, "External OTA URL must use https://");
                return CommandStatus::Failed;
            }

            // Persist relay & energy totals cleanly before downloading/flashing.
            if (!safe_mode_.isSafeMode()) {
                if (relay_state_dirty_ && config_.relay_boot_policy == RelayBootPolicy::RestoreLast) {
                    saveConfig();
                }
                energy_.persistNow(now_ms);
            }
            board_.indicator.setPattern(IndicatorPattern::OtaInProgress);
            board_.indicator.update(now_ms);

            const OtaResult res = board_.ota.pullFromUrl(
                req, same_host ? config_.api_key : nullptr, config_.tls_mode, config_.tls_pin);
            if (!res.ok) {
                copyStr(out_msg, out_cap, res.error_msg);
                return CommandStatus::Failed;
            }
            // Reboot happens on next tick AFTER TelemetrySync delivers this SUCCESS ACK!
            copyStr(out_msg, out_cap, "OTA flashed & verified; rebooting");
            return CommandStatus::Success;
        }

        case CommandType::Reboot: {
            if (!safe_mode_.isSafeMode()) {
                if (relay_state_dirty_ && config_.relay_boot_policy == RelayBootPolicy::RestoreLast) {
                    saveConfig();
                }
                energy_.persistNow(now_ms);
            }
            scheduleCleanReboot(kRebootFlushDelayMs);
            copyStr(out_msg, out_cap, "Clean reboot scheduled");
            return CommandStatus::Success;
        }

        case CommandType::SetTimer: {
            uint32_t delay_sec = 0;
            bool target_on = false;
            bool cancel = false;
            bool apply_immediate = true;
            {
                auto& doc = scratch::jsonDoc();
                if (!deserializeJson(doc, cmd.payload_json)) {
                    delay_sec = doc["delay_sec"] | 0u;
                    target_on = doc["target_on"] | false;
                    cancel = doc["cancel"] | false;
                    if (doc.containsKey("apply_immediate")) {
                        apply_immediate = doc["apply_immediate"].as<bool>();
                    }
                }
            }
            if (cancel || delay_sec == 0) {
                timer_active_ = false;
                copyStr(out_msg, out_cap, "Countdown timer cancelled");
                return CommandStatus::Success;
            }
            if (delay_sec > 86400u) delay_sec = 86400u;
            if (apply_immediate) {
                if (!pump_.requestRelay(!target_on, config_, now_ms)) {
                    copyStr(out_msg, out_cap, "Timer rejected: lockout active");
                    return CommandStatus::Failed;
                }
                markRelayStateForRestore(board_.actuator.getState(), now_ms);
            }
            timer_active_ = true;
            timer_target_on_ = target_on;
            timer_fire_at_ms_ = now_ms + delay_sec * 1000u;
            mqtt_dirty_ = true;
            std::snprintf(out_msg, out_cap, "Timer set: relay %s in %lus",
                          target_on ? "ON" : "OFF", static_cast<unsigned long>(delay_sec));
            return CommandStatus::Success;
        }

        case CommandType::Unknown:
        default:
            copyStr(out_msg, out_cap, "Unsupported command type");
            return CommandStatus::Failed;
    }
}

// ============================================================================
// Helpers
// ============================================================================
TelemetrySnapshot AppController::buildTelemetrySnapshot(uint32_t now_ms) const {
    TelemetrySnapshot snap{};
    snap.ts_epoch = board_.platform.utcEpochSec();
    snap.uptime_sec = static_cast<uint32_t>(board_.platform.monotonicMs() / 1000ULL);
    copyStr(snap.board, sizeof(snap.board), board_.platform.boardName());
    copyStr(snap.firmware_version, sizeof(snap.firmware_version), defaults::kFirmwareVersion);
    snap.pump_state = pumpState();
    snap.relay_on = board_.actuator.getState();
    snap.voltage_v = latest_sample_.voltage_v;
    snap.current_a = latest_sample_.current_a;
    snap.power_w = latest_sample_.active_power_w;
    snap.apparent_va = latest_sample_.apparent_power_va;
    snap.power_factor = latest_sample_.power_factor;
    snap.current_run_sec = pump_.currentRunSec(now_ms);
    snap.lifetime_kwh = energy_.totals().lifetimeKwh();
    snap.daily_kwh = energy_.totals().dailyKwh();
    snap.daily_cycles = energy_.totals().daily_cycles;
    snap.daily_runtime_sec = energy_.totals().daily_runtime_sec;
    snap.total_cycles = energy_.totals().total_cycles;
    snap.rssi_dbm = board_.network.rssiDbm();
    snap.free_heap_bytes = board_.platform.freeHeapBytes();
    snap.queued_sessions = sessions_.queuedCount();
    return snap;
}

bool AppController::loadConfig() {
    char* io = scratch::ioBuf();
    size_t n = 0;
    if (!board_.storage.readText(kConfigKey, io, scratch::kIoBufSize, &n)) {
        SPM_LOGI(&board_.logger, kTag, "No persisted config; using defaults");
        return false;
    }
    char err[96] = {};
    if (!codec::applyConfigJsonMutable(io, n, config_, err, sizeof(err))) {
        SPM_LOGW(&board_.logger, kTag, "Persisted config parse warning: %s", err);
        return false;
    }
    SPM_LOGI(&board_.logger, kTag, "Loaded config for device_id='%s'", config_.device_id);
    return true;
}

bool AppController::saveConfig() {
    char* io = scratch::ioBuf();
    const size_t len = codec::serializeConfigJson(config_, false, io, scratch::kIoBufSize);
    if (len == 0) {
        return false;
    }
    const bool ok = board_.storage.writeTextAtomic(kConfigKey, io, len);
    if (!ok) {
        SPM_LOGE(&board_.logger, kTag, "Atomic config save failed!");
    } else {
        relay_state_dirty_ = false;
    }
    return ok;
}

bool AppController::computeInitialRelayState() const {
    switch (config_.relay_boot_policy) {
        case RelayBootPolicy::AlwaysOn:    return true;
        case RelayBootPolicy::AlwaysOff:   return false;
        case RelayBootPolicy::RestoreLast: return config_.last_relay_state;
        default:                           return true;
    }
}

void AppController::markRelayStateForRestore(bool relay_on, uint32_t now_ms) {
    config_.last_relay_state = relay_on;
    if (config_.relay_boot_policy == RelayBootPolicy::RestoreLast) {
        relay_state_dirty_ = true;
        relay_state_dirty_at_ms_ = now_ms;
    }
}

void AppController::persistLockoutState(PumpState state) {
    if (isLockoutState(state)) {
        const char* label = toString(state);
        board_.storage.writeTextAtomic(kLockoutKey, label, std::strlen(label));
    } else {
        board_.storage.removeKey(kLockoutKey);
    }
}

PumpState AppController::loadPersistedLockout() const {
    char buf[32] = {};
    size_t n = 0;
    if (!board_.storage.readText(kLockoutKey, buf, sizeof(buf), &n) || n == 0) {
        return PumpState::Idle;
    }
    if (std::strcmp(buf, "LOCKOUT_AUTO_SHUTOFF") == 0) return PumpState::LockoutAutoShutoff;
    if (std::strcmp(buf, "LOCKOUT_OVERCURRENT") == 0) return PumpState::LockoutOvercurrent;
    return PumpState::Idle;
}

uint32_t AppController::loadAndBumpBootCount() {
    char buf[24] = {};
    size_t n = 0;
    uint32_t count = 0;
    if (board_.storage.readText(kBootCountKey, buf, sizeof(buf), &n) && n > 0) {
        count = static_cast<uint32_t>(std::strtoul(buf, nullptr, 10));
    }
    ++count;
    if (count == 0) count = 1;
    char out[24] = {};
    const int wrote = std::snprintf(out, sizeof(out), "%lu", static_cast<unsigned long>(count));
    if (wrote > 0) {
        const size_t len = (static_cast<size_t>(wrote) < sizeof(out))
                               ? static_cast<size_t>(wrote)
                               : (sizeof(out) - 1);
        board_.storage.writeTextAtomic(kBootCountKey, out, len);
    }
    return count;
}

void AppController::startApWithPrefix(const char* prefix, bool rescue_mode) {
    char suffix[8] = {};
    board_.platform.getMacSuffix(suffix, sizeof(suffix));
    char ap_ssid[limits::kMaxSsidLen];
    std::snprintf(ap_ssid, sizeof(ap_ssid), "%s%s", prefix, suffix);
    board_.network.startFallbackAp(ap_ssid, rescue_mode);
}

void AppController::scheduleCleanReboot(uint32_t delay_ms) {
    reboot_scheduled_ = true;
    reboot_at_ms_ = board_.platform.millis() + delay_ms;
}

void AppController::handleButtonEvent(ButtonEvent ev, uint32_t now_ms) {
    if (ev == ButtonEvent::ShortPress) {
        if (!config_.button_single_tap_enabled) {
            SPM_LOGD(&board_.logger, kTag, "Short press ignored (single tap disabled)");
            return;
        }
        const bool next = !board_.actuator.getState();
        if (pump_.requestRelay(next, config_, now_ms)) {
            markRelayStateForRestore(next, now_ms);
            mqtt_dirty_ = true;
            SPM_LOGI(&board_.logger, kTag, "Short press toggled relay -> %s", next ? "ON" : "OFF");
        }
    } else if (ev == ButtonEvent::Hold3s) {
        if (pump_.isLockedOut()) {
            pump_.resetLockout(true, config_, now_ms);
            markRelayStateForRestore(true, now_ms);
            mqtt_dirty_ = true;
            SPM_LOGI(&board_.logger, kTag, "3s hold cleared lockout & energized relay");
        } else {
            const bool next = !board_.actuator.getState();
            pump_.requestRelay(next, config_, now_ms);
            markRelayStateForRestore(next, now_ms);
            mqtt_dirty_ = true;
            SPM_LOGI(&board_.logger, kTag, "3s hold toggled relay -> %s", next ? "ON" : "OFF");
        }
    } else if (ev == ButtonEvent::Hold10s) {
        SPM_LOGW(&board_.logger, kTag, "10s hold: launching provisioning/OTA Fallback AP");
        startApWithPrefix("PumpNode-Setup-", false);
    }
}

void AppController::updateIndicator(uint32_t now_ms) {
    const OtaState ota_st = board_.ota.state();
    if (ota_st == OtaState::Downloading || ota_st == OtaState::Flashing ||
        ota_st == OtaState::Verifying) {
        board_.indicator.setPattern(IndicatorPattern::OtaInProgress);
    } else if (pump_.isLockedOut()) {
        board_.indicator.setPattern(IndicatorPattern::Lockout);
    } else if (board_.network.isFallbackApActive()) {
        board_.indicator.setPattern(IndicatorPattern::ProvisioningAp);
    } else if (pump_.isRunning()) {
        board_.indicator.setPattern(IndicatorPattern::Running);
    } else if (!board_.network.isConnected()) {
        board_.indicator.setPattern(IndicatorPattern::WifiConnecting);
    } else {
        board_.indicator.setPattern(IndicatorPattern::Idle);
    }
    board_.indicator.update(now_ms);
}

void AppController::applyRuntimeConfigSideEffects(bool wifi_changed) {
    board_.logger.configureUdp(config_.udp_log_host, config_.udp_log_port);
    board_.platform.configureSntp(config_.timezone_posix,
                                  defaults::kSntpServer1,
                                  defaults::kSntpServer2);
    if (!safe_mode_.isSafeMode()) {
        board_.meter.setCalibration(config_.calibration);
        board_.network.enableArduinoOta(config_.arduino_ota_enabled,
                                        config_.device_id,
                                        config_.local_admin_password);
        configureMqttClient();
    }
    if (wifi_changed && config_.hasWifiCredentials()) {
        board_.network.setCredentials(config_.wifi_ssid, config_.wifi_password);
    }
}

void AppController::configureMqttClient() {
    MqttConfig mcfg{};
    mcfg.enabled = config_.mqtt_enabled;
    mcfg.host = config_.mqtt_host;
    mcfg.port = config_.mqtt_port;
    mcfg.username = config_.mqtt_user;
    mcfg.password = config_.mqtt_password;
    mcfg.topic_prefix = config_.mqtt_prefix;
    mcfg.device_id = config_.device_id;
    mcfg.device_name = config_.device_name;
    mcfg.board = board_.platform.boardName();
    mcfg.firmware_version = defaults::kFirmwareVersion;
    mcfg.ha_discovery = config_.mqtt_ha_discovery;
    board_.network.configureMqtt(mcfg, this);
    mqtt_dirty_ = true;
}

void AppController::onMqttRelayCommand(const char* payload) {
    if (!payload || payload[0] == '\0' || safe_mode_.isSafeMode()) {
        return;
    }
    const uint32_t now_ms = board_.platform.millis();
    bool ok = false;
    if (std::strcmp(payload, "ON") == 0 || std::strcmp(payload, "1") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(true, config_, now_ms);
    } else if (std::strcmp(payload, "OFF") == 0 || std::strcmp(payload, "0") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(false, config_, now_ms);
    } else if (std::strcmp(payload, "TOGGLE") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(!board_.actuator.getState(), config_, now_ms);
    } else if (std::strcmp(payload, "RESET_LOCKOUT") == 0) {
        ok = pump_.resetLockout(true, config_, now_ms);
    }
    if (ok) {
        markRelayStateForRestore(board_.actuator.getState(), now_ms);
        mqtt_dirty_ = true;
        telemetry_.requestImmediateTelemetry();
        SPM_LOGI(&board_.logger, kTag, "MQTT command '%s' -> relay %s",
                 payload, config_.last_relay_state ? "ON" : "OFF");
    } else {
        SPM_LOGW(&board_.logger, kTag, "MQTT command '%s' ignored or blocked by lockout", payload);
    }
}

void AppController::checkLocalSchedules(uint32_t now_ms) {
    uint8_t hour = 0, minute = 0, wday = 0;
    uint32_t yyyymmdd = 0;
    if (!board_.platform.getLocalTimeParts(hour, minute, wday, yyyymmdd)) {
        return;
    }
    const uint32_t min_key = (yyyymmdd % 100000u) * 1440u + static_cast<uint32_t>(hour) * 60u + minute;
    if (min_key == last_schedule_min_key_) {
        return;
    }
    last_schedule_min_key_ = min_key;

    const uint8_t day_bit = static_cast<uint8_t>(1u << (wday & 7u));
    for (size_t i = 0; i < limits::kMaxSchedules; ++i) {
        const ScheduleRule& r = config_.schedules[i];
        if (!r.enabled) continue;
        if (r.hour == hour && r.minute == minute && (r.days_mask & day_bit) != 0) {
            timer_active_ = false;
            if (pump_.requestRelay(r.action_on, config_, now_ms)) {
                markRelayStateForRestore(board_.actuator.getState(), now_ms);
                mqtt_dirty_ = true;
                telemetry_.requestImmediateTelemetry();
                SPM_LOGI(&board_.logger, kTag, "Schedule #%u (%02u:%02u) -> relay %s",
                         static_cast<unsigned>(i + 1u),
                         static_cast<unsigned>(hour),
                         static_cast<unsigned>(minute),
                         r.action_on ? "ON" : "OFF");
            } else {
                SPM_LOGW(&board_.logger, kTag, "Schedule #%u blocked by active lockout",
                         static_cast<unsigned>(i + 1u));
            }
        }
    }
}

void AppController::publishMqttIfDue(uint32_t now_ms) {
    if (!config_.hasMqttConfigured() || !board_.network.isMqttConnected()) {
        return;
    }
    const uint32_t interval_ms = pump_.isRunning() ? 10000u : 60000u;
    if (!mqtt_dirty_ &&
        last_mqtt_pub_ms_ != 0 &&
        static_cast<uint32_t>(now_ms - last_mqtt_pub_ms_) < interval_ms) {
        return;
    }

    const TelemetrySnapshot snap = buildTelemetrySnapshot(now_ms);
    char payload[320];
    std::snprintf(
        payload, sizeof(payload),
        "{\"pump_state\":\"%s\",\"relay_on\":%s,\"power_w\":%.1f,\"voltage_v\":%.1f,"
        "\"current_a\":%.2f,\"power_factor\":%.2f,\"daily_kwh\":%.4f,\"lifetime_kwh\":%.4f,"
        "\"rssi_dbm\":%d}",
        toString(snap.pump_state),
        snap.relay_on ? "true" : "false",
        snap.power_w,
        snap.voltage_v,
        snap.current_a,
        snap.power_factor,
        snap.daily_kwh,
        snap.lifetime_kwh,
        static_cast<int>(snap.rssi_dbm));
    if (board_.network.publishMqttState(payload)) {
        last_mqtt_pub_ms_ = now_ms;
        mqtt_dirty_ = false;
    }
}

// ============================================================================
// ILocalHttpHandler Implementation
// ============================================================================
bool AppController::checkLocalAuth(const char* auth_header, const char* password_header) const {
    if (config_.local_admin_password[0] == '\0') {
        return true;
    }
    if (password_header != nullptr &&
        constantTimeEquals(password_header, config_.local_admin_password)) {
        return true;
    }
    if (auth_header != nullptr) {
        if (std::strncmp(auth_header, "Bearer ", 7) == 0 &&
            constantTimeEquals(auth_header + 7, config_.local_admin_password)) {
            return true;
        }
        if (std::strncmp(auth_header, "Basic ", 6) == 0) {
            char decoded[96];
            decodeBase64(auth_header + 6, decoded, sizeof(decoded));
            const char* colon = std::strchr(decoded, ':');
            if (colon != nullptr &&
                constantTimeEquals(colon + 1, config_.local_admin_password)) {
                return true;
            }
        }
    }
    return false;
}

void AppController::handleGetStatus(char* out_json, size_t cap) {
    const uint32_t now_ms = board_.platform.millis();
    const TelemetrySnapshot snap = buildTelemetrySnapshot(now_ms);

    auto& doc = scratch::jsonDoc();
    char ip[24] = {};
    board_.network.getIpAddress(ip, sizeof(ip));
    char local_time[24] = {};
    const bool time_synced = board_.platform.formatLocalTime(local_time, sizeof(local_time));

    doc["device_id"] = config_.device_id;
    doc["device_name"] = config_.device_name;
    doc["board"] = snap.board;
    doc["firmware_version"] = snap.firmware_version;
    doc["safe_mode"] = safe_mode_.isSafeMode();
    doc["reset_reason"] = toString(safe_mode_.bootResetReason());
    doc["crash_count"] = safe_mode_.crashCount();
    doc["usb_flash_safe_mode"] = board_.actuator.isInitialUsbSafeMode();
    doc["ip"] = ip;
    doc["ts_epoch"] = snap.ts_epoch;
    doc["time_synced"] = time_synced;
    doc["local_time"] = local_time;
    doc["timezone_posix"] = config_.timezone_posix;
    doc["uptime_sec"] = snap.uptime_sec;
    doc["pump_state"] = toString(snap.pump_state);
    doc["relay_on"] = snap.relay_on;
    doc["meter_valid"] = latest_sample_.valid;
    doc["meter_faults"] = latest_sample_.faults;
    doc["voltage_v"] = snap.voltage_v;
    doc["current_a"] = snap.current_a;
    doc["power_w"] = snap.power_w;
    doc["apparent_va"] = snap.apparent_va;
    doc["power_factor"] = snap.power_factor;
    doc["current_run_sec"] = snap.current_run_sec;
    doc["lifetime_kwh"] = snap.lifetime_kwh;
    doc["daily_kwh"] = snap.daily_kwh;
    doc["weekly_kwh"] = energy_.totals().weeklyKwh();
    doc["monthly_kwh"] = energy_.totals().monthlyKwh();
    doc["yearly_kwh"] = energy_.totals().yearlyKwh();
    doc["daily_cycles"] = energy_.totals().daily_cycles;
    doc["daily_runtime_sec"] = energy_.totals().daily_runtime_sec;
    doc["total_cycles"] = energy_.totals().total_cycles;
    doc["total_runtime_sec"] = energy_.totals().total_runtime_sec;
    doc["max_amps"] = config_.max_amps;
    doc["start_threshold_w"] = config_.start_threshold_w;
    doc["stop_threshold_w"] = config_.stop_threshold_w;
    doc["rssi_dbm"] = snap.rssi_dbm;
    doc["free_heap_bytes"] = snap.free_heap_bytes;
    doc["queued_sessions"] = snap.queued_sessions;
    doc["mqtt_enabled"] = config_.mqtt_enabled;
    doc["mqtt_connected"] = board_.network.isMqttConnected();
    doc["direct_alert_enabled"] = config_.direct_alert_enabled;
    doc["timer_active"] = timer_active_;
    doc["timer_target_on"] = timer_target_on_;
    uint32_t rem_sec = 0;
    if (timer_active_) {
        const int32_t rem_ms = static_cast<int32_t>(timer_fire_at_ms_ - now_ms);
        rem_sec = (rem_ms > 0) ? static_cast<uint32_t>(rem_ms / 1000) : 0u;
    }
    doc["timer_remaining_sec"] = rem_sec;
    doc["paired"] = config_.hasBackendConfigured();
    doc["backend_url"] = config_.backend_url;
    doc["local_auth_required"] = (config_.local_admin_password[0] != '\0');
    doc["pair_status"] = (pair_state_ == PairState::Claiming) ? "claiming"
                       : (pair_state_ == PairState::Paired)   ? "paired"
                       : (pair_state_ == PairState::Error)    ? "error"
                                                              : "idle";
    doc["pair_error"] = pair_error_;

    serializeJson(doc, out_json, cap);
}

void AppController::handleGetConfig(char* out_json, size_t cap) {
    codec::serializeConfigJson(config_, /*redact_secrets=*/true, out_json, cap);
}

bool AppController::handlePostConfig(const char* body, size_t len, char* out_json, size_t cap) {
    if (!body || len == 0) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Empty config payload\"}");
        return false;
    }
    if (len >= scratch::kIoBufSize) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Config payload too large\"}");
        return false;
    }

    char prev_ssid[limits::kMaxSsidLen];
    char prev_pass[limits::kMaxPassLen];
    char prev_url[limits::kMaxUrlLen];
    char prev_key[limits::kMaxTokenLen];
    copyStr(prev_ssid, sizeof(prev_ssid), config_.wifi_ssid);
    copyStr(prev_pass, sizeof(prev_pass), config_.wifi_password);
    copyStr(prev_url, sizeof(prev_url), config_.backend_url);
    copyStr(prev_key, sizeof(prev_key), config_.api_key);

    char* io = scratch::ioBuf();
    std::memcpy(io, body, len);
    io[len] = '\0';

    char err[96] = {};
    if (!codec::applyConfigJsonMutable(io, len, config_, err, sizeof(err))) {
        std::snprintf(out_json, cap, "{\"ok\":false,\"error\":\"%s\"}", err);
        return false;
    }

    if (!saveConfig()) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"LittleFS write failed\"}");
        return false;
    }

    const bool wifi_changed = (std::strcmp(prev_ssid, config_.wifi_ssid) != 0) ||
                              (std::strcmp(prev_pass, config_.wifi_password) != 0);
    const bool backend_changed = (std::strcmp(prev_url, config_.backend_url) != 0) ||
                                 (std::strcmp(prev_key, config_.api_key) != 0);
    applyRuntimeConfigSideEffects(wifi_changed);
    if (backend_changed && config_.hasBackendConfigured()) {
        sessions_.requeueRecentHistory();
    }
    SPM_LOGI(&board_.logger, kTag, "Config updated via local HTTP API");
    copyStr(out_json, cap, "{\"ok\":true}");
    return true;
}

bool AppController::handlePostPair(const char* body, size_t len, char* out_json, size_t cap) {
    if (!body || len == 0) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Empty\"}");
        return false;
    }

    bool do_unpair = false;
    char raw_code[16] = {};
    char url[limits::kMaxUrlLen] = {};
    char api_key[limits::kMaxTokenLen] = {};
    char dev_name[limits::kMaxDeviceNameLen] = {};
    char tz[limits::kMaxTzLen] = {};
    char tls_str[20] = {};
    {
        auto& doc = scratch::jsonDoc();
        if (deserializeJson(doc, body, len) || !doc.is<JsonObjectConst>()) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Bad JSON\"}");
            return false;
        }
        do_unpair = doc["unpair"] | false;
        if (const char* s = doc["pairing_code"].as<const char*>()) copyStr(raw_code, sizeof(raw_code), s);
        if (const char* s = doc["backend_url"].as<const char*>()) copyStr(url, sizeof(url), s);
        if (const char* s = doc["api_key"].as<const char*>()) copyStr(api_key, sizeof(api_key), s);
        if (const char* s = doc["device_name"].as<const char*>()) copyStr(dev_name, sizeof(dev_name), s);
        if (const char* s = doc["timezone_posix"].as<const char*>()) copyStr(tz, sizeof(tz), s);
        if (const char* s = doc["tls_mode"].as<const char*>()) copyStr(tls_str, sizeof(tls_str), s);
    }

    if (do_unpair) {
        config_.backend_url[0] = '\0';
        config_.api_key[0] = '\0';
        pending_pair_code_[0] = '\0';
        pair_error_[0] = '\0';
        pair_state_ = PairState::Idle;
        if (!saveConfig()) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Save failed\"}");
            return false;
        }
        SPM_LOGI(&board_.logger, kTag, "Unpaired");
        copyStr(out_json, cap, "{\"ok\":true,\"paired\":false}");
        return true;
    }

    if (raw_code[0] != '\0') {
        char clean[10] = {};
        size_t cl = 0;
        for (size_t i = 0; raw_code[i] != '\0' && cl + 1 < sizeof(clean); ++i) {
            char c = raw_code[i];
            if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
            if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z')) {
                clean[cl++] = c;
            }
        }
        clean[cl] = '\0';
        if (cl < 6) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Need 6-digit code\"}");
            return false;
        }
        const char* target_url = (url[0] != '\0') ? url
                               : (config_.backend_url[0] != '\0') ? config_.backend_url
                               : defaults::kDefaultCloudUrl;
        if (!target_url || target_url[0] == '\0') {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Missing server URL\"}");
            return false;
        }
        copyStr(pending_pair_code_, sizeof(pending_pair_code_), clean);
        copyStr(pending_pair_url_, sizeof(pending_pair_url_), target_url);
        pair_error_[0] = '\0';
        pair_state_ = PairState::Claiming;
        copyStr(out_json, cap, "{\"ok\":true,\"status\":\"claiming\"}");
        return true;
    }

    if (url[0] == '\0' || api_key[0] == '\0') {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Missing url/key\"}");
        return false;
    }
    char prev_url[limits::kMaxUrlLen];
    char prev_key[limits::kMaxTokenLen];
    copyStr(prev_url, sizeof(prev_url), config_.backend_url);
    copyStr(prev_key, sizeof(prev_key), config_.api_key);

    copyStr(config_.backend_url, sizeof(config_.backend_url), url);
    copyStr(config_.api_key, sizeof(config_.api_key), api_key);
    if (dev_name[0] != '\0') copyStr(config_.device_name, sizeof(config_.device_name), dev_name);
    if (tz[0] != '\0') copyStr(config_.timezone_posix, sizeof(config_.timezone_posix), tz);
    if (tls_str[0] != '\0') {
        TlsMode m{};
        if (parseTlsMode(tls_str, m)) config_.tls_mode = m;
    } else if (std::strncmp(url, "https://", 8) == 0) {
        if (config_.tls_mode == TlsMode::PlainHttp) config_.tls_mode = TlsMode::HttpsInsecure;
    } else {
        config_.tls_mode = TlsMode::PlainHttp;
    }

    if (!saveConfig()) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Save failed\"}");
        return false;
    }
    applyRuntimeConfigSideEffects(false);
    if (std::strcmp(prev_url, config_.backend_url) != 0 ||
        std::strcmp(prev_key, config_.api_key) != 0) {
        sessions_.requeueRecentHistory();
    }
    pair_error_[0] = '\0';
    pair_state_ = PairState::Paired;
    telemetry_.requestImmediateTelemetry();
    SPM_LOGI(&board_.logger, kTag, "Paired: %s", config_.backend_url);
    std::snprintf(out_json, cap, "{\"ok\":true,\"paired\":true,\"device_id\":\"%s\"}", config_.device_id);
    return true;
}

void AppController::processPendingPairClaim() {
    if (pair_state_ != PairState::Claiming || pending_pair_code_[0] == '\0') {
        return;
    }
    if (!board_.network.isConnected() || board_.network.isHttpBusy()) {
        return;
    }

    char endpoint[limits::kMaxUrlLen + 24] = {};
    size_t ulen = std::strlen(pending_pair_url_);
    while (ulen > 0 && pending_pair_url_[ulen - 1] == '/') {
        --ulen;
    }
    if (ulen >= 7 && std::strncmp(pending_pair_url_ + (ulen - 7), "/api/v1", 7) == 0) {
        ulen -= 7;
        while (ulen > 0 && pending_pair_url_[ulen - 1] == '/') {
            --ulen;
        }
    }
    std::snprintf(endpoint, sizeof(endpoint), "%.*s/api/v1/pair/claim",
                  static_cast<int>(ulen), pending_pair_url_);

    char req_body[320] = {};
    size_t rlen = 0;
    {
        auto& doc = scratch::jsonDoc();
        doc.clear();
        doc["code"] = pending_pair_code_;
        doc["device_id"] = config_.device_id;
        doc["device_name"] = config_.device_name;
        doc["board"] = board_.platform.boardName();
        doc["firmware_version"] = defaults::kFirmwareVersion;
        rlen = serializeJson(doc, req_body, sizeof(req_body));
    }

    pending_pair_code_[0] = '\0';

    HttpRequest req{};
    req.method = "POST";
    req.url = endpoint;
    req.body = req_body;
    req.body_len = rlen;
    req.timeout_ms = 10000;
    const bool is_https = (std::strncmp(endpoint, "https://", 8) == 0);
    req.tls_mode = is_https ? ((config_.tls_mode == TlsMode::PlainHttp) ? TlsMode::HttpsInsecure : config_.tls_mode)
                            : TlsMode::PlainHttp;
    req.tls_ca_or_pin = config_.tls_pin;

    char* resp_buf = scratch::ioBuf();
    HttpResponse resp{};
    resp.body_buf = resp_buf;
    resp.body_buf_capacity = scratch::kIoBufSize;

    board_.network.httpRequest(req, resp);

    if (!resp.transport_ok) {
        pair_state_ = PairState::Error;
        copyStr(pair_error_, sizeof(pair_error_), "Server unreachable");
        return;
    }

    bool claim_ok = false;
    char new_key[limits::kMaxTokenLen] = {};
    char new_url[limits::kMaxUrlLen] = {};
    char new_name[limits::kMaxDeviceNameLen] = {};
    char new_tz[limits::kMaxTzLen] = {};
    char srv_err[32] = {};
    {
        auto& doc = scratch::jsonDoc();
        if (!deserializeJson(doc, resp.body_buf, resp.body_len)) {
            claim_ok = doc["ok"] | false;
            if (const char* s = doc["api_key"].as<const char*>()) copyStr(new_key, sizeof(new_key), s);
            if (const char* s = doc["backend_url"].as<const char*>()) copyStr(new_url, sizeof(new_url), s);
            if (const char* s = doc["device_name"].as<const char*>()) copyStr(new_name, sizeof(new_name), s);
            if (const char* s = doc["timezone_posix"].as<const char*>()) copyStr(new_tz, sizeof(new_tz), s);
            if (const char* s = doc["error"].as<const char*>()) copyStr(srv_err, sizeof(srv_err), s);
        }
    }

    if (resp.status_code >= 200 && resp.status_code < 300 && claim_ok && new_key[0] != '\0') {
        char prev_url[limits::kMaxUrlLen];
        char prev_key[limits::kMaxTokenLen];
        copyStr(prev_url, sizeof(prev_url), config_.backend_url);
        copyStr(prev_key, sizeof(prev_key), config_.api_key);

        if (new_url[0] != '\0') {
            copyStr(config_.backend_url, sizeof(config_.backend_url), new_url);
        } else {
            std::snprintf(config_.backend_url, sizeof(config_.backend_url), "%.*s",
                          static_cast<int>(ulen), pending_pair_url_);
        }
        copyStr(config_.api_key, sizeof(config_.api_key), new_key);
        if (new_name[0] != '\0') copyStr(config_.device_name, sizeof(config_.device_name), new_name);
        if (new_tz[0] != '\0') copyStr(config_.timezone_posix, sizeof(config_.timezone_posix), new_tz);
        if (std::strncmp(config_.backend_url, "https://", 8) == 0) {
            if (config_.tls_mode == TlsMode::PlainHttp) config_.tls_mode = TlsMode::HttpsInsecure;
        } else {
            config_.tls_mode = TlsMode::PlainHttp;
        }
        saveConfig();
        applyRuntimeConfigSideEffects(false);
        if (std::strcmp(prev_url, config_.backend_url) != 0 ||
            std::strcmp(prev_key, config_.api_key) != 0) {
            sessions_.requeueRecentHistory();
        }
        pair_state_ = PairState::Paired;
        pair_error_[0] = '\0';
        telemetry_.requestImmediateTelemetry();
        SPM_LOGI(&board_.logger, kTag, "Paired: %s", config_.backend_url);
    } else {
        pair_state_ = PairState::Error;
        if (srv_err[0] != '\0') {
            copyStr(pair_error_, sizeof(pair_error_), srv_err);
        } else {
            std::snprintf(pair_error_, sizeof(pair_error_), "HTTP %d", static_cast<int>(resp.status_code));
        }
    }
}

bool AppController::handlePostRelay(const char* body, size_t len, char* out_json, size_t cap) {
    char action[24] = {};
    float minutes = 0.0f;
    {
        auto& doc = scratch::jsonDoc();
        if (deserializeJson(doc, body, len) || !doc.containsKey("action")) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Missing action\"}");
            return false;
        }
        const char* act = doc["action"].as<const char*>();
        if (!act || act[0] == '\0') {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Invalid action\"}");
            return false;
        }
        copyStr(action, sizeof(action), act);
        minutes = doc["minutes"] | 0.0f;
    }

    const uint32_t now_ms = board_.platform.millis();
    if (std::strcmp(action, "cancel_timer") == 0) {
        timer_active_ = false;
        copyStr(out_json, cap, "{\"ok\":true,\"message\":\"Timer cancelled\"}");
        return true;
    }
    if (std::strcmp(action, "test_alert") == 0) {
        if (!config_.hasDirectAlertConfigured() && !config_.hasBackendConfigured()) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"No direct alert URL or backend configured\"}");
            return false;
        }
        AlertEvent ev{};
        ev.type = AlertType::BootRecovery;
        ev.severity = AlertSeverity::Info;
        ev.ts_epoch = board_.platform.utcEpochSec();
        copyStr(ev.message, sizeof(ev.message), "Test push alert from SONOFF S31 device.");
        telemetry_.enqueueAlert(ev);
        copyStr(out_json, cap, "{\"ok\":true,\"message\":\"Test alert queued\"}");
        return true;
    }

    bool ok = false;
    if (std::strcmp(action, "reset_lockout") == 0) {
        timer_active_ = false;
        ok = pump_.resetLockout(true, config_, now_ms);
    } else if (std::strcmp(action, "on") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(true, config_, now_ms);
    } else if (std::strcmp(action, "off") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(false, config_, now_ms);
    } else if (std::strcmp(action, "toggle") == 0) {
        timer_active_ = false;
        ok = pump_.requestRelay(!board_.actuator.getState(), config_, now_ms);
    } else if (std::strcmp(action, "timer_on") == 0 || std::strcmp(action, "timer_off") == 0) {
        if (!std::isfinite(minutes) || minutes < 0.1f || minutes > 1440.0f) {
            copyStr(out_json, cap, "{\"ok\":false,\"error\":\"minutes must be 0.1..1440\"}");
            return false;
        }
        const bool start_on = (std::strcmp(action, "timer_on") == 0);
        ok = pump_.requestRelay(start_on, config_, now_ms);
        if (ok) {
            timer_active_ = true;
            timer_target_on_ = !start_on;
            timer_fire_at_ms_ = now_ms + static_cast<uint32_t>(minutes * 60000.0f);
            SPM_LOGI(&board_.logger, kTag, "Started timer: relay %s now -> %s in %.1fm",
                     start_on ? "ON" : "OFF", !start_on ? "ON" : "OFF", minutes);
        }
    } else {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Unknown action\"}");
        return false;
    }

    if (!ok) {
        copyStr(out_json, cap, "{\"ok\":false,\"error\":\"Blocked by active lockout\"}");
        return false;
    }

    markRelayStateForRestore(board_.actuator.getState(), now_ms);
    mqtt_dirty_ = true;
    std::snprintf(out_json, cap, "{\"ok\":true,\"relay_on\":%s,\"pump_state\":\"%s\"}",
                  config_.last_relay_state ? "true" : "false",
                  toString(pump_.state()));
    return true;
}

void AppController::handleGetSessions(char* out_json, size_t cap) {
    sessions_.serializeRecentJsonArray(out_json, cap);
}

void AppController::handleGetEnergyHistory(HttpChunkWriter writer, void* ctx) {
    energy_.streamEnergyHistory(writer, ctx);
}

void AppController::handleGetLogs(char* out_buf, size_t cap) {
    if (!out_buf || cap == 0) {
        return;
    }
    size_t len = board_.logger.readRingBuffer(out_buf, cap);
    if (len == 0) {
        out_buf[0] = '\0';
        return;
    }

    // Drop any leading partial line if ring buffer wrapped mid-line.
    size_t start = 0;
    if (len >= cap - 1 && out_buf[0] != '[') {
        const char* nl = static_cast<const char*>(std::memchr(out_buf, '\n', len));
        if (nl != nullptr && static_cast<size_t>(nl - out_buf + 1) < len) {
            start = static_cast<size_t>(nl - out_buf + 1);
            len -= start;
            std::memmove(out_buf, out_buf + start, len);
        }
    }

    while (len > 0 && (out_buf[len - 1] == '\n' || out_buf[len - 1] == '\r')) {
        --len;
    }
    out_buf[len] = '\0';
    if (len == 0) {
        return;
    }

    // Reverse line order in-place (O(N) time, 0 bytes extra RAM) so newest event appears first.
    auto revRange = [](char* p, size_t a, size_t b) {
        while (a + 1 < b) {
            --b;
            const char tmp = p[a];
            p[a] = p[b];
            p[b] = tmp;
            ++a;
        }
    };
    revRange(out_buf, 0, len);
    size_t line_start = 0;
    for (size_t i = 0; i <= len; ++i) {
        if (i == len || out_buf[i] == '\n') {
            revRange(out_buf, line_start, i);
            line_start = i + 1;
        }
    }
    if (len + 1 < cap) {
        out_buf[len++] = '\n';
        out_buf[len] = '\0';
    }
}

bool AppController::handlePostReboot(char* out_json, size_t cap) {
    SPM_LOGI(&board_.logger, kTag, "Clean reboot requested via local API");
    if (!safe_mode_.isSafeMode()) {
        energy_.persistNow(board_.platform.millis());
    }
    safe_mode_.clearSafeMode();
    scheduleCleanReboot(kRebootFlushDelayMs);
    copyStr(out_json, cap, "{\"ok\":true,\"message\":\"Rebooting\"}");
    return true;
}

}  // namespace spm
