#pragma once

// Shared Single-Threaded Cooperative Scratch Buffers
// Eliminates large stack allocations (ESP8266 has only a 4 KB SYS stack) without dynamic heap
// churn or duplicating StaticJsonDocument instances across core modules.
//
// INVARIANT: Never hold references into scratchDoc() across calls to another core service.

#include <ArduinoJson.h>
#include <cstddef>

namespace spm::scratch {

inline constexpr size_t kJsonDocCapacity = 2304;
inline constexpr size_t kIoBufSize = 2048;

inline StaticJsonDocument<kJsonDocCapacity>& jsonDoc() {
    static StaticJsonDocument<kJsonDocCapacity> doc;
    doc.clear();
    return doc;
}

inline char* ioBuf() {
    static char buf[kIoBufSize] = {};
    return buf;
}

}  // namespace spm::scratch
