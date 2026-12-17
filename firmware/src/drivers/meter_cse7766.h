#pragma once

// Reusable Portable CSE7766 Energy Metering Driver (4800 baud, 8E1, 24-byte binary frames)
// ZERO Arduino / ESP headers — hardware UART access is injected via ICse7766Transport,
// enabling identical production parsing on ESP8266, ESP32, STM32, and desktop native unit tests.

#include <cstddef>
#include <cstdint>

#include "../hal/i_power_meter.h"

namespace spm {

class ICse7766Transport {
public:
    virtual ~ICse7766Transport() = default;
    virtual bool begin(uint32_t baud_rate) = 0;
    virtual int available() = 0;
    virtual int readByte() = 0;
};

class MeterCse7766 final : public IPowerMeter {
public:
    static constexpr size_t kFrameSize = 24;
    static constexpr uint32_t kDefaultBaud = 4800;
    static constexpr uint32_t kCommTimeoutMs = 3000;
    static constexpr uint32_t kCfStuckFallbackMs = 10000;

    explicit MeterCse7766(ICse7766Transport& transport);

    bool begin() override;
    void poll(uint32_t now_ms) override;
    bool readSample(PowerSample& out_sample) override;
    const PowerSample& latestSample() const override { return latest_; }

    void setCalibration(const CalibrationData& cal) override;
    CalibrationData getCalibration() const override { return cal_; }
    const char* driverName() const override { return "cse7766"; }

    // Direct byte-feed helper (also useful for deterministic host unit tests)
    void feedByte(uint8_t byte, uint32_t now_ms);

    // Diagnostic counters
    uint32_t validFrameCount() const { return valid_frames_; }
    uint32_t checksumErrorCount() const { return checksum_errors_; }
    uint32_t rejectedCfJumpCount() const { return rejected_cf_jumps_; }

private:
    static bool isValidHeader0(uint8_t b);
    static uint32_t readU24Be(const uint8_t* p);
    static uint16_t readU16Be(const uint8_t* p);

    void resyncBuffer();
    void processFrame(const uint8_t* pkt, uint32_t now_ms);
    void updatePowerCoefLock(uint32_t power_coef);

    ICse7766Transport& transport_;
    CalibrationData cal_{};

    uint8_t rx_buf_[kFrameSize] = {};
    size_t rx_pos_ = 0;

    PowerSample latest_{};
    uint64_t pending_delta_uwh_ = 0;
    double frac_uwh_ = 0.0;
    bool has_unread_sample_ = false;

    bool has_prev_cf_ = false;
    uint16_t prev_cf_ = 0;
    uint32_t last_cf_change_ms_ = 0;
    uint32_t last_valid_frame_ms_ = 0;
    uint32_t last_sample_ms_ = 0;
    uint32_t last_timeout_emit_ms_ = 0;

    uint32_t locked_power_coef_ = 0;
    uint32_t candidate_power_coef_ = 0;
    uint8_t candidate_coef_hits_ = 0;

    uint32_t valid_frames_ = 0;
    uint32_t checksum_errors_ = 0;
    uint32_t rejected_cf_jumps_ = 0;
};

}  // namespace spm
