#pragma once

// Pure Virtual HAL Interface: Status Indicator LED Patterns

#include <cstdint>

#include "../core/types.h"

namespace spm {

class IIndicator {
public:
    virtual ~IIndicator() = default;

    // Configure LED GPIO (active-low / active-high polarity encapsulated in BSP).
    virtual bool begin() = 0;

    // Select active visual pattern (boot, wifi, idle, running, lockout, safe_mode, OTA).
    virtual void setPattern(IndicatorPattern pattern) = 0;
    virtual IndicatorPattern getPattern() const = 0;

    // Non-blocking blink scheduler called from main loop.
    virtual void update(uint32_t now_ms) = 0;
};

}  // namespace spm
