#include "esp8266_gpio.h"

#include <Arduino.h>

namespace spm::esp8266 {

// ============================================================================
// Esp8266RelayActuator
// ============================================================================
Esp8266RelayActuator::Esp8266RelayActuator(uint8_t pin, bool active_high)
    : pin_(pin), active_high_(active_high) {}

bool Esp8266RelayActuator::isInitialUsbSafeMode() const {
#if defined(INITIAL_USB_FLASH_MODE) && (INITIAL_USB_FLASH_MODE == 1)
    return true;
#else
    return false;
#endif
}

bool Esp8266RelayActuator::begin(bool initial_state) {
    pinMode(pin_, OUTPUT);
    // CRITICAL: Initial USB-to-TTL flash build ALWAYS forces relay OFF on boot
    // to prevent browning out 3.3 V USB-TTL adapters during bench flashing.
    const bool boot_on = isInitialUsbSafeMode() ? false : initial_state;
    writeHardware(boot_on);
    return true;
}

void Esp8266RelayActuator::setState(bool on) {
    writeHardware(on);
}

void Esp8266RelayActuator::writeHardware(bool on) {
    state_ = on;
    const uint8_t level = (on == active_high_) ? HIGH : LOW;
    digitalWrite(pin_, level);
}

// ============================================================================
// Esp8266ButtonInput
// ============================================================================
Esp8266ButtonInput::Esp8266ButtonInput(uint8_t pin, bool active_low)
    : pin_(pin), active_low_(active_low) {}

bool Esp8266ButtonInput::begin() {
    pinMode(pin_, active_low_ ? INPUT_PULLUP : INPUT);
    last_raw_ = readRawPressed();
    stable_pressed_ = last_raw_;
    last_change_ms_ = ::millis();
    press_start_ms_ = last_change_ms_;
    hold3_emitted_ = false;
    hold10_emitted_ = false;
    return true;
}

bool Esp8266ButtonInput::readRawPressed() const {
    const int level = digitalRead(pin_);
    return active_low_ ? (level == LOW) : (level == HIGH);
}

ButtonEvent Esp8266ButtonInput::poll(uint32_t now_ms) {
    const bool raw = readRawPressed();
    if (raw != last_raw_) {
        last_raw_ = raw;
        last_change_ms_ = now_ms;
    }

    if (static_cast<uint32_t>(now_ms - last_change_ms_) >= kDebounceMs) {
        if (raw != stable_pressed_) {
            stable_pressed_ = raw;
            if (stable_pressed_) {
                press_start_ms_ = now_ms;
                hold3_emitted_ = false;
                hold10_emitted_ = false;
            } else {
                // Released: emit ShortPress only if neither 3s nor 10s hold fired.
                if (!hold3_emitted_ && !hold10_emitted_) {
                    return ButtonEvent::ShortPress;
                }
            }
        }
    }

    if (stable_pressed_) {
        const uint32_t held_ms = static_cast<uint32_t>(now_ms - press_start_ms_);
        if (!hold10_emitted_ && held_ms >= kHold10sMs) {
            hold10_emitted_ = true;
            hold3_emitted_ = true;
            return ButtonEvent::Hold10s;
        }
        if (!hold3_emitted_ && held_ms >= kHold3sMs) {
            hold3_emitted_ = true;
            return ButtonEvent::Hold3s;
        }
    }

    return ButtonEvent::None;
}

// ============================================================================
// Esp8266LedIndicator
// ============================================================================
Esp8266LedIndicator::Esp8266LedIndicator(uint8_t pin, bool active_low)
    : pin_(pin), active_low_(active_low) {}

bool Esp8266LedIndicator::begin() {
    pinMode(pin_, OUTPUT);
    driveLed(false);
    return true;
}

void Esp8266LedIndicator::setPattern(IndicatorPattern pattern) {
    pattern_ = pattern;
}

void Esp8266LedIndicator::driveLed(bool on) {
    if (led_on_ == on) {
        return;
    }
    led_on_ = on;
    const uint8_t level = (on != active_low_) ? HIGH : LOW;
    digitalWrite(pin_, level);
}

void Esp8266LedIndicator::update(uint32_t now_ms) {
    bool want_on = false;
    switch (pattern_) {
        case IndicatorPattern::Off:
            want_on = false;
            break;
        case IndicatorPattern::Boot:
            // Fast 100 ms blink during boot
            want_on = ((now_ms / 100u) % 2u) == 0;
            break;
        case IndicatorPattern::WifiConnecting:
            // Medium 500 ms blink
            want_on = ((now_ms / 500u) % 2u) == 0;
            break;
        case IndicatorPattern::ProvisioningAp:
            // Double-blink every 1.2s (on 150, off 150, on 150, off 750)
            {
                const uint32_t p = now_ms % 1200u;
                want_on = (p < 150u) || (p >= 300u && p < 450u);
            }
            break;
        case IndicatorPattern::Idle:
            // Brief heartbeat blip (80 ms every 3000 ms)
            want_on = (now_ms % 3000u) < 80u;
            break;
        case IndicatorPattern::Running:
            // Solid ON while pump is running
            want_on = true;
            break;
        case IndicatorPattern::Lockout:
            // Urgent triple-blink every 1.5s
            {
                const uint32_t p = now_ms % 1500u;
                want_on = (p < 120u) || (p >= 240u && p < 360u) || (p >= 480u && p < 600u);
            }
            break;
        case IndicatorPattern::SafeMode:
            // SOS-like rapid strobe (100 ms on / 100 ms off)
            want_on = ((now_ms / 100u) % 2u) == 0;
            break;
        case IndicatorPattern::OtaInProgress:
            // Very fast 60 ms flutter
            want_on = ((now_ms / 60u) % 2u) == 0;
            break;
    }
    driveLed(want_on);
}

// ============================================================================
// Esp8266Uart0CseTransport
// ============================================================================
bool Esp8266Uart0CseTransport::begin(uint32_t baud_rate) {
    // CRITICAL S31 RULE: UART0 is hardwired to CSE7766 at 4800 8E1.
    // Disable ESP8266 SDK debug output on UART0 so nothing collides with sensor packets.
    Serial.setDebugOutput(false);
    Serial.begin(baud_rate, SERIAL_8E1);
    return true;
}

int Esp8266Uart0CseTransport::available() {
    return Serial.available();
}

int Esp8266Uart0CseTransport::readByte() {
    return Serial.read();
}

}  // namespace spm::esp8266
