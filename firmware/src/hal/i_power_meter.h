#pragma once

// Pure Virtual HAL Interface: Energy / Power Metering IC
// Implemented by reusable chip drivers (CSE7766, BL0942, HLW8012, ADE7953, INA219, stub).

#include <cstdint>

#include "../core/types.h"

namespace spm {

class IPowerMeter {
public:
    virtual ~IPowerMeter() = default;

    // Initialize underlying bus/pins/UART. Must not block indefinitely.
    virtual bool begin() = 0;

    // Non-blocking poll called from the cooperative main loop to ingest incoming data.
    virtual void poll(uint32_t now_ms) = 0;

    // Consume the next available PowerSample.
    // Returns true if a new sample (valid or fault-flagged) is ready.
    // delta_uwh is atomically cleared upon return so energy is never double-counted.
    virtual bool readSample(PowerSample& out_sample) = 0;

    // Non-consuming snapshot of the most recent reading (delta_uwh is 0).
    virtual const PowerSample& latestSample() const = 0;

    // Apply runtime calibration multipliers (validated by driver).
    virtual void setCalibration(const CalibrationData& cal) = 0;
    virtual CalibrationData getCalibration() const = 0;

    // Human-readable metering chip driver name (e.g., "cse7766", "bl0942", "stub").
    virtual const char* driverName() const = 0;
};

}  // namespace spm
