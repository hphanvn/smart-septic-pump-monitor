#pragma once

// Reference Stub Power Meter Driver
// Template showing how to add BL0942, BL0937, HLW8012, ADE7953, or INA219
// implementing IPowerMeter without modifying a single line in src/core/.

#include <cstdint>

#include "../hal/i_power_meter.h"

namespace spm {

class MeterStub final : public IPowerMeter {
public:
    bool begin() override;
    void poll(uint32_t now_ms) override;
    bool readSample(PowerSample& out_sample) override;
    const PowerSample& latestSample() const override { return latest_; }

    void setCalibration(const CalibrationData& cal) override;
    CalibrationData getCalibration() const override { return cal_; }
    const char* driverName() const override { return "stub"; }

    // Test/simulation injection helper
    void setSimulatedLoad(float voltage_v, float current_a, float power_w);

private:
    CalibrationData cal_{};
    PowerSample latest_{};
    float sim_v_ = 120.0f;
    float sim_a_ = 0.0f;
    float sim_w_ = 0.0f;
    uint32_t last_poll_ms_ = 0;
    uint64_t pending_uwh_ = 0;
    double frac_uwh_ = 0.0;
    bool has_sample_ = false;
};

}  // namespace spm
