#pragma once

// Pure Virtual HAL Interface: Debounced Physical Pushbutton / Digital Input

#include <cstdint>

#include "../core/types.h"

namespace spm {

class IInput {
public:
    virtual ~IInput() = default;

    // Configure input GPIO (pull-up/pull-down encapsulated in BSP).
    virtual bool begin() = 0;

    // Non-blocking debounced state machine returning edge/hold events:
    // - ShortPress: emitted on release if held < 3000 ms (and >= debounce ms)
    // - Hold3s:     emitted once when held continuously >= 3000 ms
    // - Hold10s:    emitted once when held continuously >= 10000 ms
    virtual ButtonEvent poll(uint32_t now_ms) = 0;

    // Raw debounced pressed state.
    virtual bool isPressed() const = 0;
};

}  // namespace spm
