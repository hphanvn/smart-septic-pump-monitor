#if defined(BOARD_SONOFF_S31)

#include "../board_factory.h"
#include "../../drivers/meter_cse7766.h"
#include "../../platforms/esp8266/esp8266_gpio.h"
#include "../../platforms/esp8266/esp8266_logger.h"
#include "../../platforms/esp8266/esp8266_network.h"
#include "../../platforms/esp8266/esp8266_ota.h"
#include "../../platforms/esp8266/esp8266_platform.h"
#include "../../platforms/esp8266/esp8266_storage.h"
#include "pins.h"

namespace spm::board {

BoardContext& getBoardContext() {
    // Strictly static allocation at boot — zero dynamic heap allocations for HAL wiring.
    static esp8266::Esp8266Logger logger;
    static esp8266::Esp8266Platform platform(sonoff_s31::kBoardName);
    static esp8266::Esp8266Storage storage;
    static esp8266::Esp8266Uart0CseTransport cse_uart;
    static MeterCse7766 meter(cse_uart);
    static esp8266::Esp8266RelayActuator actuator(sonoff_s31::kPinRelay,
                                                 sonoff_s31::kRelayActiveHigh);
    static esp8266::Esp8266ButtonInput input(sonoff_s31::kPinButton,
                                             sonoff_s31::kButtonActiveLow);
    static esp8266::Esp8266LedIndicator indicator(sonoff_s31::kPinWifiLed,
                                                  sonoff_s31::kWifiLedActiveLow);
    static esp8266::Esp8266Ota ota(logger, storage);
    static esp8266::Esp8266Network network(logger, storage);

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

#endif  // BOARD_SONOFF_S31
