#pragma once

// ESP8266 Dual-Channel OTA Implementation (IOta)
// - Channel 1: Push OTA stream writer (HTTP POST /update) with optional MD5 check
// - Channel 2: Pull OTA URL fetcher (HTTP/HTTPS BearSSL compact buffers + MD5 & SHA256 verify)

#include <cstddef>
#include <cstdint>

#include "../../hal/i_logger.h"
#include "../../hal/i_ota.h"
#include "../../hal/i_storage.h"

namespace spm::esp8266 {

class Esp8266Ota final : public IOta {
public:
    Esp8266Ota(ILogger& logger, IStorage& storage);

    bool beginPush(size_t expected_size, const char* expected_md5) override;
    bool writePushChunk(const uint8_t* data, size_t len) override;
    OtaResult endPush() override;
    void abortPush() override;

    OtaResult pullFromUrl(const OtaRequest& req,
                          const char* bearer_token,
                          TlsMode tls_mode,
                          const char* tls_ca_or_pin) override;

    OtaState state() const override { return state_; }
    uint8_t progressPct() const override { return progress_pct_; }
    bool shouldRebootAfterOta() const override { return reboot_pending_; }
    void clearRebootFlag() override { reboot_pending_ = false; }

private:
    static bool hexEqualsCaseInsensitive(const char* a, const char* b);
    static void bytesToHexLower(const uint8_t* bytes, size_t len, char* out_hex);

    ILogger& logger_;
    IStorage& storage_;
    OtaState state_ = OtaState::Idle;
    size_t expected_size_ = 0;
    size_t bytes_written_ = 0;
    uint8_t progress_pct_ = 0;
    bool reboot_pending_ = false;
};

}  // namespace spm::esp8266
