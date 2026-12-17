#pragma once

// Pure Virtual HAL Interface: Unbrickable Dual-Channel OTA (Push Stream + Pull URL)

#include <cstddef>
#include <cstdint>

#include "../core/types.h"

namespace spm {

class IOta {
public:
    virtual ~IOta() = default;

    // --- Channel 1: Local Push OTA (HTTP POST /update stream writer) ---
    // expected_size may be 0 if Content-Length is unknown (e.g., chunked/multipart).
    // expected_md5 may be nullptr or empty to skip MD5 verification (optional).
    virtual bool beginPush(size_t expected_size, const char* expected_md5) = 0;
    virtual bool writePushChunk(const uint8_t* data, size_t len) = 0;
    virtual OtaResult endPush() = 0;
    virtual void abortPush() = 0;

    // --- Channel 2: Remote Pull OTA (triggered by Web App TRIGGER_OTA command) ---
    // Downloads firmware .bin from req.url, verifies MD5 and/or SHA256, flashes inactive slot.
    // Does NOT automatically reboot so caller can persist state and send command ACK first.
    virtual OtaResult pullFromUrl(const OtaRequest& req,
                                  const char* bearer_token,
                                  TlsMode tls_mode,
                                  const char* tls_ca_or_pin) = 0;

    virtual OtaState state() const = 0;
    virtual uint8_t progressPct() const = 0;
    virtual bool shouldRebootAfterOta() const = 0;
    virtual void clearRebootFlag() = 0;
};

}  // namespace spm
