#pragma once

// Pure Virtual HAL Interface: Relay / Load Actuator Control

#include "../core/types.h"

namespace spm {

class IActuator {
public:
    virtual ~IActuator() = default;

    // Initialize actuator GPIO and drive fail-safe / initial_state.
    // When INITIAL_USB_FLASH_MODE=1, implementations MUST keep relay forced OFF on boot.
    virtual bool begin(bool initial_state) = 0;

    // Command relay state (true = energized/ON, false = open/OFF).
    virtual void setState(bool on) = 0;

    // Current commanded relay state.
    virtual bool getState() const = 0;

    // True when firmware was compiled with INITIAL_USB_FLASH_MODE=1.
    virtual bool isInitialUsbSafeMode() const = 0;
};

}  // namespace spm
