#pragma once

// Board Support Package Pin Map: SONOFF S31 (S31TPB-US) — ESP8266EX + CSE7766
// Strictly encapsulated in src/boards/sonoff_s31/. Never include from src/core/ or src/hal/.

#include <cstdint>

namespace spm::board::sonoff_s31 {

inline constexpr const char* kBoardName = "sonoff_s31";

// Physical pushbutton (Active LOW, internal pull-up)
inline constexpr uint8_t kPinButton = 0;
inline constexpr bool kButtonActiveLow = true;

// Relay coil + Red LED indicator (Active HIGH)
inline constexpr uint8_t kPinRelay = 12;
inline constexpr bool kRelayActiveHigh = true;

// Blue Wi-Fi status LED (Active LOW, inverted logic)
inline constexpr uint8_t kPinWifiLed = 13;
inline constexpr bool kWifiLedActiveLow = true;

// Hardware UART0 hardwired to CSE7766 energy metering IC (4800 baud, SERIAL_8E1)
// NEVER emit debug prints to Serial / UART0!
inline constexpr uint8_t kPinMeterTx = 1;
inline constexpr uint8_t kPinMeterRx = 3;
inline constexpr uint32_t kMeterBaudRate = 4800;

}  // namespace spm::board::sonoff_s31
