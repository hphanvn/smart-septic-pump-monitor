#pragma once

// 100% Portable C++17 Core Domain Types — ZERO Arduino / ESP / Vendor SDK headers!

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace spm {

#ifndef SPM_FIRMWARE_VERSION
#define SPM_FIRMWARE_VERSION "1.0.0"
#endif

#ifndef SPM_DEFAULT_CLOUD_URL
#define SPM_DEFAULT_CLOUD_URL ""
#endif

namespace limits {
inline constexpr size_t kMaxDeviceIdLen = 32;
inline constexpr size_t kMaxDeviceNameLen = 32;
inline constexpr size_t kMaxBoardNameLen = 24;
inline constexpr size_t kMaxVersionLen = 24;
inline constexpr size_t kMaxSsidLen = 33;          // 32 bytes + NUL
inline constexpr size_t kMaxPassLen = 65;          // 64 bytes + NUL
inline constexpr size_t kMaxUrlLen = 192;
inline constexpr size_t kMaxTokenLen = 96;
inline constexpr size_t kMaxTzLen = 48;
inline constexpr size_t kMaxHostLen = 48;
inline constexpr size_t kMaxEventIdLen = 64;
inline constexpr size_t kMaxCmdIdLen = 40;
inline constexpr size_t kMaxCmdPayloadLen = 512;
inline constexpr size_t kMaxMsgLen = 128;
inline constexpr size_t kMaxMd5Len = 33;           // 32 hex + NUL
inline constexpr size_t kMaxSha256Len = 65;        // 64 hex + NUL
inline constexpr size_t kMaxTlsPinLen = 96;        // 20-byte SHA-1 fingerprint (hex) or cert ref
inline constexpr size_t kMaxLocalPassLen = 33;
inline constexpr uint16_t kSessionQueueCapacity = 500;
inline constexpr size_t kLogRingBufferBytes = 1536;
inline constexpr size_t kMaxSchedules = 4;
inline constexpr size_t kMaxDirectAlertUrlLen = 128;
inline constexpr size_t kMaxMqttUserLen = 32;
inline constexpr size_t kMaxMqttPassLen = 48;
inline constexpr size_t kMaxMqttPrefixLen = 24;
}  // namespace limits

namespace defaults {
inline constexpr const char* kFirmwareVersion = SPM_FIRMWARE_VERSION;
inline constexpr const char* kDefaultCloudUrl = SPM_DEFAULT_CLOUD_URL;
inline constexpr const char* kTimezonePosix = "MST7MDT,M3.2.0,M11.1.0";
inline constexpr const char* kSntpServer1 = "pool.ntp.org";
inline constexpr const char* kSntpServer2 = "time.cloudflare.com";

inline constexpr float kStartThresholdW = 50.0f;
inline constexpr uint32_t kStartDebounceMs = 2000;
inline constexpr float kStopThresholdW = 15.0f;
inline constexpr uint32_t kStopDebounceMs = 2000;
inline constexpr float kMaxRunMinutes = 10.0f;
inline constexpr float kCooldownMinutes = 30.0f;
inline constexpr float kMaxAmps = 13.5f;
inline constexpr uint32_t kOvercurrentMs = 3000;
inline constexpr float kDryRunMinWatts = 0.0f;
inline constexpr uint32_t kDryRunMs = 15000;

inline constexpr uint16_t kTelemetryRunningSec = 5;
inline constexpr uint16_t kTelemetryIdleSec = 60;
inline constexpr uint32_t kEnergyPersistIntervalSec = 1800;  // 30 minutes
inline constexpr uint32_t kSntpResyncIntervalSec = 21600;    // 6 hours
inline constexpr uint32_t kSafeModeWindowSec = 30;
inline constexpr uint32_t kSafeModeCrashThreshold = 3;
inline constexpr uint32_t kWatchdogTimeoutMs = 8000;
}  // namespace defaults

// ============================================================================
// Safe C-string copy utility (zero heap allocation, always NUL-terminated)
// ============================================================================
inline void copyStr(char* dst, size_t dst_size, const char* src) {
    if (dst == nullptr || dst_size == 0) {
        return;
    }
    if (src == nullptr) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0;
    for (; i + 1 < dst_size && src[i] != '\0'; ++i) {
        dst[i] = src[i];
    }
    dst[i] = '\0';
}

// ============================================================================
// Enumerations & Canonical String Conversions
// ============================================================================

enum class ResetReason : uint8_t {
    PowerOn = 0,
    HardwareWatchdog,
    Exception,
    SoftwareWatchdog,
    SoftwareRestart,
    DeepSleepWake,
    ExternalReset,
    Brownout,
    Unknown
};

inline constexpr bool isAbnormalReset(ResetReason reason) {
    return reason == ResetReason::HardwareWatchdog ||
           reason == ResetReason::Exception ||
           reason == ResetReason::SoftwareWatchdog ||
           reason == ResetReason::Brownout;
}

inline constexpr const char* toString(ResetReason reason) {
    switch (reason) {
        case ResetReason::PowerOn:          return "POWER_ON";
        case ResetReason::HardwareWatchdog: return "HW_WDT";
        case ResetReason::Exception:        return "EXCEPTION";
        case ResetReason::SoftwareWatchdog: return "SW_WDT";
        case ResetReason::SoftwareRestart:  return "SW_RESTART";
        case ResetReason::DeepSleepWake:    return "DEEP_SLEEP";
        case ResetReason::ExternalReset:    return "EXT_RESET";
        case ResetReason::Brownout:         return "BROWNOUT";
        case ResetReason::Unknown:
        default:                            return "UNKNOWN";
    }
}

enum class PumpState : uint8_t {
    Idle = 0,
    StartingDebounce,
    Running,
    StoppingDebounce,
    LockoutAutoShutoff,
    LockoutOvercurrent,
    SafeMode
};

inline constexpr const char* toString(PumpState state) {
    switch (state) {
        case PumpState::Idle:               return "IDLE";
        case PumpState::StartingDebounce:   return "STARTING_DEBOUNCE";
        case PumpState::Running:            return "RUNNING";
        case PumpState::StoppingDebounce:   return "STOPPING_DEBOUNCE";
        case PumpState::LockoutAutoShutoff: return "LOCKOUT_AUTO_SHUTOFF";
        case PumpState::LockoutOvercurrent: return "LOCKOUT_OVERCURRENT";
        case PumpState::SafeMode:           return "SAFE_MODE";
        default:                            return "IDLE";
    }
}

enum class StopReason : uint8_t {
    Normal = 0,
    AutoShutoffMaxTime,
    ManualOff,
    Overcurrent,
    PowerLoss
};

inline constexpr const char* toString(StopReason reason) {
    switch (reason) {
        case StopReason::Normal:             return "NORMAL";
        case StopReason::AutoShutoffMaxTime: return "AUTO_SHUTOFF_MAX_TIME";
        case StopReason::ManualOff:          return "MANUAL_OFF";
        case StopReason::Overcurrent:        return "OVERCURRENT";
        case StopReason::PowerLoss:          return "POWER_LOSS";
        default:                             return "NORMAL";
    }
}

enum class LockoutMode : uint8_t {
    ManualReset = 0,
    AutoCooldown
};

inline constexpr const char* toString(LockoutMode mode) {
    return mode == LockoutMode::AutoCooldown ? "AUTO_COOLDOWN" : "MANUAL_RESET";
}

inline bool parseLockoutMode(const char* str, LockoutMode& out) {
    if (str == nullptr) return false;
    if (std::strcmp(str, "MANUAL_RESET") == 0) {
        out = LockoutMode::ManualReset;
        return true;
    }
    if (std::strcmp(str, "AUTO_COOLDOWN") == 0) {
        out = LockoutMode::AutoCooldown;
        return true;
    }
    return false;
}

enum class RelayBootPolicy : uint8_t {
    AlwaysOn = 0,
    AlwaysOff,
    RestoreLast
};

inline constexpr const char* toString(RelayBootPolicy policy) {
    switch (policy) {
        case RelayBootPolicy::AlwaysOn:    return "ALWAYS_ON";
        case RelayBootPolicy::AlwaysOff:   return "ALWAYS_OFF";
        case RelayBootPolicy::RestoreLast: return "RESTORE_LAST";
        default:                           return "ALWAYS_ON";
    }
}

inline bool parseRelayBootPolicy(const char* str, RelayBootPolicy& out) {
    if (str == nullptr) return false;
    if (std::strcmp(str, "ALWAYS_ON") == 0) {
        out = RelayBootPolicy::AlwaysOn;
        return true;
    }
    if (std::strcmp(str, "ALWAYS_OFF") == 0) {
        out = RelayBootPolicy::AlwaysOff;
        return true;
    }
    if (std::strcmp(str, "RESTORE_LAST") == 0) {
        out = RelayBootPolicy::RestoreLast;
        return true;
    }
    return false;
}

enum class AlertType : uint8_t {
    AutoShutoffMaxTime = 0,
    Overcurrent,
    SafeMode,
    DryRun,
    BootRecovery
};

inline constexpr const char* toString(AlertType type) {
    switch (type) {
        case AlertType::AutoShutoffMaxTime: return "AUTO_SHUTOFF_MAX_TIME";
        case AlertType::Overcurrent:        return "OVERCURRENT";
        case AlertType::SafeMode:           return "SAFE_MODE";
        case AlertType::DryRun:             return "DRY_RUN";
        case AlertType::BootRecovery:       return "BOOT_RECOVERY";
        default:                            return "BOOT_RECOVERY";
    }
}

enum class AlertSeverity : uint8_t {
    Info = 0,
    Warning,
    Critical
};

inline constexpr const char* toString(AlertSeverity sev) {
    switch (sev) {
        case AlertSeverity::Info:     return "INFO";
        case AlertSeverity::Warning:  return "WARNING";
        case AlertSeverity::Critical: return "CRITICAL";
        default:                      return "INFO";
    }
}

enum class CommandType : uint8_t {
    Unknown = 0,
    RelayOn,
    RelayOff,
    ResetLockout,
    UpdateConfig,
    UpdateCalibration,
    TriggerOta,
    Reboot,
    SetTimer
};

inline constexpr const char* toString(CommandType type) {
    switch (type) {
        case CommandType::RelayOn:           return "RELAY_ON";
        case CommandType::RelayOff:          return "RELAY_OFF";
        case CommandType::ResetLockout:      return "RESET_LOCKOUT";
        case CommandType::UpdateConfig:      return "UPDATE_CONFIG";
        case CommandType::UpdateCalibration: return "UPDATE_CALIBRATION";
        case CommandType::TriggerOta:        return "TRIGGER_OTA";
        case CommandType::Reboot:            return "REBOOT";
        case CommandType::SetTimer:          return "SET_TIMER";
        case CommandType::Unknown:
        default:                             return "UNKNOWN";
    }
}

inline CommandType parseCommandType(const char* str) {
    if (str == nullptr) return CommandType::Unknown;
    if (std::strcmp(str, "RELAY_ON") == 0) return CommandType::RelayOn;
    if (std::strcmp(str, "RELAY_OFF") == 0) return CommandType::RelayOff;
    if (std::strcmp(str, "RESET_LOCKOUT") == 0) return CommandType::ResetLockout;
    if (std::strcmp(str, "UPDATE_CONFIG") == 0) return CommandType::UpdateConfig;
    if (std::strcmp(str, "UPDATE_CALIBRATION") == 0) return CommandType::UpdateCalibration;
    if (std::strcmp(str, "TRIGGER_OTA") == 0) return CommandType::TriggerOta;
    if (std::strcmp(str, "REBOOT") == 0) return CommandType::Reboot;
    if (std::strcmp(str, "SET_TIMER") == 0) return CommandType::SetTimer;
    return CommandType::Unknown;
}

enum class CommandStatus : uint8_t {
    Success = 0,
    Failed
};

inline constexpr const char* toString(CommandStatus st) {
    return st == CommandStatus::Success ? "SUCCESS" : "FAILED";
}

enum class TlsMode : uint8_t {
    PlainHttp = 0,
    HttpsCaCert,
    HttpsFingerprint,
    HttpsInsecure
};

inline constexpr const char* toString(TlsMode mode) {
    switch (mode) {
        case TlsMode::PlainHttp:        return "PLAIN_HTTP";
        case TlsMode::HttpsCaCert:      return "HTTPS_CA_CERT";
        case TlsMode::HttpsFingerprint: return "HTTPS_FINGERPRINT";
        case TlsMode::HttpsInsecure:    return "HTTPS_INSECURE";
        default:                        return "PLAIN_HTTP";
    }
}

inline bool parseTlsMode(const char* str, TlsMode& out) {
    if (str == nullptr) return false;
    if (std::strcmp(str, "PLAIN_HTTP") == 0) {
        out = TlsMode::PlainHttp;
        return true;
    }
    if (std::strcmp(str, "HTTPS_CA_CERT") == 0) {
        out = TlsMode::HttpsCaCert;
        return true;
    }
    if (std::strcmp(str, "HTTPS_FINGERPRINT") == 0) {
        out = TlsMode::HttpsFingerprint;
        return true;
    }
    if (std::strcmp(str, "HTTPS_INSECURE") == 0) {
        out = TlsMode::HttpsInsecure;
        return true;
    }
    return false;
}

enum MeterFaultBits : uint16_t {
    kMeterFaultNone                = 0,
    kMeterFaultAbnormalPacket      = 1u << 0,
    kMeterFaultChecksumError       = 1u << 1,
    kMeterFaultVoltageInvalid      = 1u << 2,
    kMeterFaultCurrentInvalid      = 1u << 3,
    kMeterFaultPowerInvalid        = 1u << 4,
    kMeterFaultCalibrationInvalid  = 1u << 5,
    kMeterFaultCommTimeout         = 1u << 6,
    kMeterFaultHardwareError       = 1u << 7
};

enum class ButtonEvent : uint8_t {
    None = 0,
    ShortPress,
    Hold3s,
    Hold10s
};

enum class IndicatorPattern : uint8_t {
    Off = 0,
    Boot,
    WifiConnecting,
    ProvisioningAp,
    Idle,
    Running,
    Lockout,
    SafeMode,
    OtaInProgress
};

enum class LogLevel : uint8_t {
    Error = 0,
    Warn = 1,
    Info = 2,
    Debug = 3
};

enum class NetworkState : uint8_t {
    Disconnected = 0,
    Connecting,
    Connected,
    ApProvisioning,
    ApRescue
};

enum class OtaState : uint8_t {
    Idle = 0,
    Downloading,
    Flashing,
    Verifying,
    Succeeded,
    Failed
};

// ============================================================================
// Core Value Structs
// ============================================================================

struct CalibrationData {
    float voltage_cal = 1.0f;
    float current_cal = 1.0f;
    float power_cal = 1.0f;

    bool isValid() const {
        auto ok = [](float v) {
            return std::isfinite(v) && v >= 0.1f && v <= 10.0f;
        };
        return ok(voltage_cal) && ok(current_cal) && ok(power_cal);
    }
};

struct PowerSample {
    float voltage_v = 0.0f;
    float current_a = 0.0f;
    float active_power_w = 0.0f;
    float apparent_power_va = 0.0f;
    float power_factor = 0.0f;
    uint64_t delta_uwh = 0;       // Incremental micro-watt-hours since last readSample()
    uint32_t sample_ms = 0;       // Monotonic timestamp of this sample
    bool valid = false;
    uint16_t faults = kMeterFaultNone;
};

struct EnergyTotals {
    uint64_t lifetime_uwh = 0;
    uint64_t daily_uwh = 0;
    uint64_t weekly_uwh = 0;
    uint64_t monthly_uwh = 0;
    uint64_t yearly_uwh = 0;
    uint64_t total_runtime_sec = 0;
    uint32_t total_cycles = 0;
    uint32_t daily_runtime_sec = 0;
    uint32_t daily_cycles = 0;
    uint32_t last_daily_key = 0;    // YYYYMMDD (local day key)
    uint32_t last_weekly_key = 0;   // YYYYMMDD of local Monday
    uint32_t last_monthly_key = 0;  // YYYYMM
    uint32_t last_yearly_key = 0;   // YYYY

    double lifetimeKwh() const { return static_cast<double>(lifetime_uwh) / 1.0e9; }
    double dailyKwh() const { return static_cast<double>(daily_uwh) / 1.0e9; }
    double weeklyKwh() const { return static_cast<double>(weekly_uwh) / 1.0e9; }
    double monthlyKwh() const { return static_cast<double>(monthly_uwh) / 1.0e9; }
    double yearlyKwh() const { return static_cast<double>(yearly_uwh) / 1.0e9; }
};

struct SessionRecord {
    char event_id[limits::kMaxEventIdLen] = {};
    uint64_t start_epoch = 0;
    uint64_t end_epoch = 0;
    float duration_sec = 0.0f;
    double energy_wh = 0.0;
    float avg_watts = 0.0f;
    float peak_watts = 0.0f;
    float peak_amps = 0.0f;
    float avg_voltage = 0.0f;
    StopReason stop_reason = StopReason::Normal;
    bool time_synced = false;
};

struct AlertEvent {
    AlertType type = AlertType::BootRecovery;
    AlertSeverity severity = AlertSeverity::Info;
    uint64_t ts_epoch = 0;
    char message[limits::kMaxMsgLen] = {};
};

struct TelemetrySnapshot {
    uint64_t ts_epoch = 0;
    uint32_t uptime_sec = 0;
    char board[limits::kMaxBoardNameLen] = {};
    char firmware_version[limits::kMaxVersionLen] = {};
    PumpState pump_state = PumpState::Idle;
    bool relay_on = false;
    float voltage_v = 0.0f;
    float current_a = 0.0f;
    float power_w = 0.0f;
    float apparent_va = 0.0f;
    float power_factor = 0.0f;
    float current_run_sec = 0.0f;
    double lifetime_kwh = 0.0;
    double daily_kwh = 0.0;
    uint32_t daily_cycles = 0;
    uint32_t daily_runtime_sec = 0;
    uint32_t total_cycles = 0;
    int8_t rssi_dbm = 0;
    uint32_t free_heap_bytes = 0;
    uint16_t queued_sessions = 0;
};

struct ScheduleRule {
    bool enabled = false;
    uint8_t hour = 0;         // 0..23 local time
    uint8_t minute = 0;       // 0..59 local time
    uint8_t days_mask = 0x7F; // Bit 0=Sun .. Bit 6=Sat (0x7F = every day)
    bool action_on = true;    // true = RELAY ON, false = RELAY OFF
};

struct DeviceConfig {
    uint16_t schema_version = 1;

    // Identity & Network
    char device_id[limits::kMaxDeviceIdLen] = {};
    char device_name[limits::kMaxDeviceNameLen] = "Smart Pump";
    char wifi_ssid[limits::kMaxSsidLen] = {};
    char wifi_password[limits::kMaxPassLen] = {};
    char backend_url[limits::kMaxUrlLen] = {};
    char api_key[limits::kMaxTokenLen] = {};
    TlsMode tls_mode = TlsMode::PlainHttp;
    char tls_pin[limits::kMaxTlsPinLen] = {};
    char local_admin_password[limits::kMaxLocalPassLen] = {};
    bool arduino_ota_enabled = false;
    char udp_log_host[limits::kMaxHostLen] = {};
    uint16_t udp_log_port = 0;

    // Time & Telemetry Cadence
    char timezone_posix[limits::kMaxTzLen] = "MST7MDT,M3.2.0,M11.1.0";
    uint16_t telemetry_running_sec = defaults::kTelemetryRunningSec;
    uint16_t telemetry_idle_sec = defaults::kTelemetryIdleSec;

    // Pump Detection & Auto-Shutoff Protection
    float start_threshold_w = defaults::kStartThresholdW;
    uint32_t start_debounce_ms = defaults::kStartDebounceMs;
    float stop_threshold_w = defaults::kStopThresholdW;
    uint32_t stop_debounce_ms = defaults::kStopDebounceMs;
    float max_run_minutes = defaults::kMaxRunMinutes;
    LockoutMode lockout_mode = LockoutMode::ManualReset;
    float cooldown_minutes = defaults::kCooldownMinutes;
    float max_amps = defaults::kMaxAmps;
    uint32_t overcurrent_ms = defaults::kOvercurrentMs;
    float dry_run_min_watts = defaults::kDryRunMinWatts;
    uint32_t dry_run_ms = defaults::kDryRunMs;
    RelayBootPolicy relay_boot_policy = RelayBootPolicy::AlwaysOn;
    bool last_relay_state = true;
    bool button_single_tap_enabled = false;

    // Local Daily Schedules (executed offline using synced local clock)
    ScheduleRule schedules[limits::kMaxSchedules] = {};

    // Standalone Direct Push Alerts (e.g. ntfy.sh / local webhook — no backend server needed)
    bool direct_alert_enabled = false;
    char direct_alert_url[limits::kMaxDirectAlertUrlLen] = {};

    // Optional Home Assistant / MQTT Integration (zero RAM allocated when disabled)
    bool mqtt_enabled = false;
    char mqtt_host[limits::kMaxHostLen] = {};
    uint16_t mqtt_port = 1883;
    char mqtt_user[limits::kMaxMqttUserLen] = {};
    char mqtt_password[limits::kMaxMqttPassLen] = {};
    char mqtt_prefix[limits::kMaxMqttPrefixLen] = "smartpump";
    bool mqtt_ha_discovery = true;

    // Power Meter Calibration
    CalibrationData calibration{};

    bool hasWifiCredentials() const { return wifi_ssid[0] != '\0'; }
    bool hasBackendConfigured() const { return backend_url[0] != '\0' && api_key[0] != '\0'; }
    bool hasDirectAlertConfigured() const { return direct_alert_enabled && direct_alert_url[0] != '\0'; }
    bool hasMqttConfigured() const { return mqtt_enabled && mqtt_host[0] != '\0' && mqtt_port > 0; }
};

// Compact POD persisted in RTC RAM (survives watchdog/crash/soft-reboot)
struct RtcBootState {
    static constexpr uint32_t kMagic = 0x53504D52u;  // "SPMR"

    uint32_t magic = kMagic;
    uint32_t consecutive_abnormal_boots = 0;
    uint32_t last_boot_uptime_sec = 0;
    uint8_t safe_mode_forced = 0;
    uint8_t last_relay_on = 0;
    uint16_t reserved = 0;
    uint32_t crc32 = 0;
};

struct RemoteCommand {
    char id[limits::kMaxCmdIdLen] = {};
    CommandType type = CommandType::Unknown;
    char payload_json[limits::kMaxCmdPayloadLen] = {};
};

struct OtaRequest {
    char url[limits::kMaxUrlLen] = {};
    char version[limits::kMaxVersionLen] = {};
    char md5[limits::kMaxMd5Len] = {};
    char sha256[limits::kMaxSha256Len] = {};
};

struct OtaResult {
    bool ok = false;
    uint32_t bytes_written = 0;
    char error_msg[limits::kMaxMsgLen] = {};
};

}  // namespace spm
