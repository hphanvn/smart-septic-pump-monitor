# Hardware Porting Guide

The firmware enforces strict unidirectional dependencies:

```text
src/core/  ──▶  src/hal/ (pure virtual C++17 interfaces)
                    ▲
        ┌───────────┴───────────┐
src/drivers/              src/platforms/
  (CSE7766, BL0942, ...)    (esp8266, esp32, rp2040, native)
                    ▲
              src/boards/ (BSP pinout + static wiring)
```

**Rule:** You NEVER need to modify a single line in `src/core/` or `src/hal/` when adding a new metering IC, a new MCU family, or a new smart-plug board.

---

## Step 1: Add a New Energy Metering IC (e.g., BL0942, BL0937, HLW8012, ADE7953, INA219)

1. Create `firmware/src/drivers/meter_<chip>.h` and `firmware/src/drivers/meter_<chip>.cpp` inheriting from `spm::IPowerMeter` (see `src/drivers/meter_cse7766.*` and `src/drivers/meter_stub.*` as references).
2. Keep the driver **bus-agnostic** by injecting a tiny transport interface (e.g., UART, SPI, I2C, or pulse counter) so the parser compiles and runs under `[env:native]` unit tests too!
3. Populate `spm::PowerSample`:
   - `voltage_v`, `current_a`, `active_power_w`, `apparent_power_va`, `power_factor` (applying `CalibrationData` multipliers)
   - `delta_uwh`: incremental energy in **micro-watt-hours (`uint64_t`)** since the previous `readSample()` call (clear internally on read so energy is never double-counted)
   - `valid` and `faults` bitmask (`MeterFaultBits`)

---

## Step 2: Add a New MCU Family (e.g., ESP32-C3/S3, RP2040, STM32)

*(Skip this step if targeting ESP8266 or ESP32, which already have `src/platforms/esp8266/` and `src/platforms/esp32/`.)*

1. Create `firmware/src/platforms/<mcu>/` implementing the 9 HAL interfaces from `src/hal/`:
   - `IPlatform` — monotonic `millis`/`micros`/`monotonicMs`, SNTP + `getLocalDateKeys`, hardware watchdog, reset reason, RTC retention RAM (`RtcBootState`), heap telemetry, reboot
   - `IPowerMeter` — voltage, current, active/apparent power, power factor, `uint64_t` incremental micro-watt-hours (`delta_uwh`), and calibration multipliers (implemented by your `src/drivers/` driver)
   - `IActuator` — relay GPIO (respecting `-DINITIAL_USB_FLASH_MODE=1` if bench USB flash protection is desired)
   - `IInput` — debounced button emitting `ShortPress`, `Hold3s`, `Hold10s`
   - `IIndicator` — non-blocking LED pattern scheduler
   - `IStorage` — power-loss-safe atomic KV store (`writeTextAtomic`) + bounded FIFO ring queue (`queueInit`/`Push`/`Peek`/`Pop`/`Count`/`ReadRecent`)
   - `INetwork` — non-blocking station reconnect (exponential backoff, never reboot on Wi-Fi loss), captive fallback AP, local HTTP server, single-flight `httpRequest()`
   - `IOta` — Push stream writer (`beginPush`/`writePushChunk`/`endPush`) + Pull URL fetcher (`pullFromUrl`) with MD5/SHA-256 verification
   - `ILogger` — 4 KB circular RAM ring buffer + optional UDP sink (avoid colliding with UART-attached meter ICs!)
2. Guard vendor SDK files with `#if defined(PLATFORM_<MCU>)` and exclude other platforms in `platformio.ini`'s `build_src_filter`.

---

## Step 3: Add a Board Support Package (BSP) & PlatformIO Environment

1. Create `firmware/src/boards/<board_name>/pins.h` containing all board-specific GPIO assignments, polarities, and UART/SPI/I2C parameters.
2. Create `firmware/src/boards/<board_name>/board_<board_name>.cpp` implementing `spm::board::BoardContext& spm::board::getBoardContext()` using static allocation:
   ```cpp
   #if defined(BOARD_MY_PLUG)
   #include "../board_factory.h"
   // include your platform HAL + meter driver + pins.h

   namespace spm::board {
   BoardContext& getBoardContext() {
       static ... // logger, platform, storage, meter, actuator, input, indicator, ota, network
       static BoardContext ctx{platform, meter, actuator, input, indicator, storage, network, ota, logger};
       return ctx;
   }
   }  // namespace spm::board
   #endif
   ```
3. Add a new `[env:<board_name>]` entry to `firmware/platformio.ini` defining `-DBOARD_<BOARD_NAME>=1` and `-DPLATFORM_<MCU>=1`, filtering out unrelated platforms/boards in `build_src_filter`.
4. Build and verify:
   ```bash
   pio run -e <board_name>
   pio test -e native
   ```
5. Register the board name (e.g., `shelly_plus_1pm`) when uploading OTA releases in the Companion Web App — the Web App routes OTA images strictly by matching `board` identifier.
