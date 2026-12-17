#pragma once

// Board Support Package (BSP) Factory Contract
// Returns statically-allocated, pre-wired HAL references for the active build target.
// Core code and main.cpp depend ONLY on this header + HAL interfaces.

#include "../hal/i_actuator.h"
#include "../hal/i_indicator.h"
#include "../hal/i_input.h"
#include "../hal/i_logger.h"
#include "../hal/i_network.h"
#include "../hal/i_ota.h"
#include "../hal/i_platform.h"
#include "../hal/i_power_meter.h"
#include "../hal/i_storage.h"

namespace spm::board {

struct BoardContext {
    IPlatform& platform;
    IPowerMeter& meter;
    IActuator& actuator;
    IInput& input;
    IIndicator& indicator;
    IStorage& storage;
    INetwork& network;
    IOta& ota;
    ILogger& logger;
};

// Implemented by exactly one concrete BSP selected via build flags (e.g., boards/sonoff_s31/).
BoardContext& getBoardContext();

}  // namespace spm::board
