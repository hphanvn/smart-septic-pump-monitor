#pragma once

// ESP8266 GPIO & UART0 HAL Implementations (Relay, Button, Indicator LED, CSE7766 UART0)

#include <cstdint>

#include "../../drivers/meter_cse7766.h"
#include "../../hal/i_actuator.h"
#include "../../hal/i_indicator.h"
#include "../../hal/i_input.h"

namespace spm::esp8266 {

class Esp8266RelayActuator final : public IActuator {
public:
    Esp8266RelayActuator(uint8_t pin, bool active_high);

    bool begin(bool initial_state) override;
    void setState(bool on) override;
    bool getState() const override { return state_; }
    bool isInitialUsbSafeMode() const override;

private:
    void writeHardware(bool on);

    uint8_t pin_;
    bool active_high_;
    bool state_ = false;
};

class Esp8266ButtonInput final : public IInput {
public:
    static constexpr uint32_t kDebounceMs = 50;
    static constexpr uint32_t kHold3sMs = 3000;
    static constexpr uint32_t kHold10sMs = 10000;

    Esp8266ButtonInput(uint8_t pin, bool active_low);

    bool begin() override;
    ButtonEvent poll(uint32_t now_ms) override;
    bool isPressed() const override { return stable_pressed_; }

private:
    bool readRawPressed() const;

    uint8_t pin_;
    bool active_low_;
    bool last_raw_ = false;
    bool stable_pressed_ = false;
    uint32_t last_change_ms_ = 0;
    uint32_t press_start_ms_ = 0;
    bool hold3_emitted_ = false;
    bool hold10_emitted_ = false;
};

class Esp8266LedIndicator final : public IIndicator {
public:
    Esp8266LedIndicator(uint8_t pin, bool active_low);

    bool begin() override;
    void setPattern(IndicatorPattern pattern) override;
    IndicatorPattern getPattern() const override { return pattern_; }
    void update(uint32_t now_ms) override;

private:
    void driveLed(bool on);

    uint8_t pin_;
    bool active_low_;
    IndicatorPattern pattern_ = IndicatorPattern::Boot;
    bool led_on_ = false;
};

// Hardware UART0 transport dedicated strictly to CSE7766 (4800 baud, SERIAL_8E1).
// Disables SDK debug output on UART0 so nothing collides with metering packets.
class Esp8266Uart0CseTransport final : public ICse7766Transport {
public:
    bool begin(uint32_t baud_rate) override;
    int available() override;
    int readByte() override;
};

}  // namespace spm::esp8266
