#pragma once

// 100% Portable C++17 Static-Memory JSON Codec for DeviceConfig & Calibration
// Uses ArduinoJson StaticJsonDocument (zero dynamic heap churn, zero Arduino headers).

#include <cstddef>

#include "types.h"

namespace spm::codec {

// Deserialize full or partial JSON config into cfg (validates ranges before applying).
// Returns true if JSON parsed cleanly and all provided fields were valid.
bool applyConfigJson(const char* json,
                     size_t len,
                     DeviceConfig& cfg,
                     char* err_buf = nullptr,
                     size_t err_cap = 0);

// Zero-copy overload: mutates `json` buffer in-place to avoid StaticJsonDocument key/string copies.
bool applyConfigJsonMutable(char* json,
                            size_t len,
                            DeviceConfig& cfg,
                            char* err_buf = nullptr,
                            size_t err_cap = 0);

// Apply calibration-only JSON ({ "voltage_cal": ..., "current_cal": ..., "power_cal": ... }).
bool applyCalibrationJson(const char* json,
                          size_t len,
                          CalibrationData& cal,
                          char* err_buf = nullptr,
                          size_t err_cap = 0);

// Serialize DeviceConfig to JSON buffer.
// When redact_secrets=true (for GET /api/config), replaces sensitive fields with boolean flags.
size_t serializeConfigJson(const DeviceConfig& cfg,
                           bool redact_secrets,
                           char* out_buf,
                           size_t out_cap);

}  // namespace spm::codec
