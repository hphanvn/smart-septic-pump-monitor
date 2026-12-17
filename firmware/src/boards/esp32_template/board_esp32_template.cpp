#if defined(BOARD_ESP32_TEMPLATE)

// Reference ESP32 Board Support Package (BSP)
// Demonstrates swapping both MCU (ESP8266 -> ESP32) and power meter driver (CSE7766 -> Stub/BL0942)
// with ZERO modifications to src/core/.

#include "../board_factory.h"
#include "../../drivers/meter_stub.h"
#include "../../platforms/esp32/esp32_hal.h"

namespace spm::board {

BoardContext& getBoardContext() {
    static esp32::Esp32Logger logger;
    static esp32::Esp32Platform platform("esp32_template");
    static esp32::Esp32Storage storage;
    static MeterStub meter;  // Replace with MeterCse7766 / MeterBl0942 / MeterAde7953
    static esp32::Esp32Actuator actuator(/*pin=*/26, /*active_high=*/true);
    static esp32::Esp32Input input(/*pin=*/0, /*active_low=*/true);
    static esp32::Esp32Indicator indicator(/*pin=*/2, /*active_low=*/false);
    static esp32::Esp32Ota ota;
    static esp32::Esp32Network network;

    static BoardContext ctx{
        platform,
        meter,
        actuator,
        input,
        indicator,
        storage,
        network,
        ota,
        logger,
    };
    return ctx;
}

}  // namespace spm::board

#endif  // BOARD_ESP32_TEMPLATE
