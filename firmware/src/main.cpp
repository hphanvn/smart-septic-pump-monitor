// Thin Composition Root: wires active Board Support Package into portable AppController.
// Contains zero business logic and zero pin/driver definitions.

#if !defined(PLATFORM_NATIVE)

#include <Arduino.h>

#include "boards/board_factory.h"
#include "core/app_controller.h"

namespace {
spm::AppController* g_app = nullptr;
}  // namespace

void setup() {
    static spm::AppController app(spm::board::getBoardContext());
    g_app = &app;
    g_app->begin();
}

void loop() {
    if (g_app != nullptr) {
        g_app->tick();
    }
}

#endif  // !PLATFORM_NATIVE
