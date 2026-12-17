# AGENTS.md — SmartPowerMonitor Firmware

## Stack & Versions
- **Language / Tooling:** C++17 (`-std=gnu++17`), PlatformIO, Unity (host tests), Node ESM (`tools/build_web_ui.mjs`).
- **Platforms:** `espressif8266@^4.2.1` (`esp12e` / SONOFF S31, LittleFS, 4M1M, 80 MHz, `dout`), `espressif32@^6.9.0` (`esp32dev`), `native`.
- **Libraries:** Arduino framework, `bblanchon/ArduinoJson@^6.21.5`.

## Layout
- `platformio.ini` — Envs: `sonoff_s31_ota` (default), `sonoff_s31_usb_init`, `esp32_template`, `native`.
- `src/` — `main.cpp`, `core/` (portable logic), `hal/` (interfaces), `drivers/`, `boards/`, `platforms/` (`esp8266`/`esp32`/`native`), `web_ui/`.
- `test/` — Host Unity tests (`test_core_suite/`).
- `tools/` — Web UI build script (`build_web_ui.mjs`).

## Commands
- **Build:** `pio run` (`sonoff_s31_ota`), `pio run -e sonoff_s31_usb_init`, `pio run -e esp32_template`
- **Test (native):** `pio test -e native` (targeted: `pio test -e native -f test_core_suite`)
- **Flash / Monitor:** `pio run -e sonoff_s31_usb_init -t upload` (115200 baud); `pio device monitor` (4800 baud)

## Constraints
- **Compiler / JSON:** `-fno-exceptions -fno-rtti -Wall -Wextra`; `ARDUINOJSON_ENABLE_ARDUINO_STRING=0` (`LONG_LONG=1`, `DOUBLE=1`).
- **Strict HAL/BSP decoupling:** `src/core/`, `src/hal/`, and `src/drivers/` compile under `env:native` with zero Arduino/ESP SDK headers.
- **S31 boot & memory:** `sonoff_s31_usb_init` forces relay OFF (`INITIAL_USB_FLASH_MODE=1`) vs OTA (`0`); ESP8266 uses `LWIP2_LOW_MEMORY` & `VTABLES_IN_FLASH`.
