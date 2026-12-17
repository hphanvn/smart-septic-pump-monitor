#include "esp8266_ota.h"

#include <Arduino.h>
#include <ESP8266HTTPClient.h>
#include <ESP8266WiFi.h>
#include <Updater.h>
#include <WiFiClientSecureBearSSL.h>
#include <bearssl/bearssl_hash.h>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <memory>
#include <new>

namespace spm::esp8266 {

namespace {
constexpr const char* kTag = "OTA";

bool isValidSha256Hex(const char* hex) {
    if (!hex || std::strlen(hex) != 64) return false;
    for (size_t i = 0; i < 64; ++i) {
        if (!std::isxdigit(static_cast<unsigned char>(hex[i]))) return false;
    }
    return true;
}
}  // namespace

Esp8266Ota::Esp8266Ota(ILogger& logger, IStorage& storage)
    : logger_(logger), storage_(storage) {}

bool Esp8266Ota::hexEqualsCaseInsensitive(const char* a, const char* b) {
    if (!a || !b) return false;
    while (*a != '\0' && *b != '\0') {
        if (std::tolower(static_cast<unsigned char>(*a)) !=
            std::tolower(static_cast<unsigned char>(*b))) {
            return false;
        }
        ++a;
        ++b;
    }
    return *a == '\0' && *b == '\0';
}

void Esp8266Ota::bytesToHexLower(const uint8_t* bytes, size_t len, char* out_hex) {
    static constexpr char kHex[] = "0123456789abcdef";
    for (size_t i = 0; i < len; ++i) {
        out_hex[i * 2] = kHex[(bytes[i] >> 4) & 0x0Fu];
        out_hex[i * 2 + 1] = kHex[bytes[i] & 0x0Fu];
    }
    out_hex[len * 2] = '\0';
}

bool Esp8266Ota::beginPush(size_t expected_size, const char* expected_md5) {
    ESP.wdtFeed();
    const size_t max_sketch_space = (ESP.getFreeSketchSpace() - 0x1000u) & 0xFFFFF000u;
    if (expected_size > max_sketch_space) {
        SPM_LOGE(&logger_, kTag, "Push OTA image too large (%u > %u)",
                 static_cast<unsigned>(expected_size),
                 static_cast<unsigned>(max_sketch_space));
        state_ = OtaState::Failed;
        return false;
    }

    const size_t target_size = (expected_size > 0) ? expected_size : max_sketch_space;
    if (expected_size > 0 && expected_size < 16384u) {
        SPM_LOGE(&logger_, kTag, "Push OTA image too small (%u B)", static_cast<unsigned>(expected_size));
        state_ = OtaState::Failed;
        return false;
    }
    if (!Update.begin(target_size, U_FLASH)) {
        SPM_LOGE(&logger_, kTag, "Update.begin failed (err=%u)", static_cast<unsigned>(Update.getError()));
        state_ = OtaState::Failed;
        return false;
    }

    if (expected_md5 != nullptr && std::strlen(expected_md5) == 32) {
        Update.setMD5(expected_md5);
    }

    expected_size_ = expected_size;
    bytes_written_ = 0;
    progress_pct_ = 0;
    reboot_pending_ = false;
    state_ = OtaState::Flashing;
    SPM_LOGI(&logger_, kTag, "Push OTA started (expected=%u B, max=%u B)",
             static_cast<unsigned>(expected_size),
             static_cast<unsigned>(max_sketch_space));
    return true;
}

bool Esp8266Ota::writePushChunk(const uint8_t* data, size_t len) {
    if (state_ != OtaState::Flashing || data == nullptr || len == 0) {
        return false;
    }
    if (bytes_written_ == 0 && data[0] != 0xE9u) {
        SPM_LOGE(&logger_, kTag, "Push OTA rejected: invalid ESP8266 magic 0x%02x",
                 static_cast<unsigned>(data[0]));
        abortPush();
        state_ = OtaState::Failed;
        return false;
    }
    ESP.wdtFeed();
    // Updater::write takes non-const uint8_t* in ESP8266 Arduino core.
    const size_t written = Update.write(const_cast<uint8_t*>(data), len);
    if (written != len) {
        SPM_LOGE(&logger_, kTag, "Push OTA write error (err=%u)", static_cast<unsigned>(Update.getError()));
        state_ = OtaState::Failed;
        return false;
    }
    bytes_written_ += written;
    if (expected_size_ > 0) {
        progress_pct_ = static_cast<uint8_t>((bytes_written_ * 100ULL) / expected_size_);
    }
    ::yield();
    return true;
}

OtaResult Esp8266Ota::endPush() {
    OtaResult res{};
    res.bytes_written = static_cast<uint32_t>(bytes_written_);

    if (state_ != OtaState::Flashing) {
        res.ok = false;
        copyStr(res.error_msg, sizeof(res.error_msg), "OTA not in flashing state");
        return res;
    }
    if (bytes_written_ < 16384u) {
        Update.setMD5("00000000000000000000000000000000");
        Update.end(false);
        state_ = OtaState::Failed;
        res.ok = false;
        copyStr(res.error_msg, sizeof(res.error_msg), "OTA image incomplete or empty");
        return res;
    }

    state_ = OtaState::Verifying;
    ESP.wdtFeed();
    const bool even_if_remaining = (expected_size_ == 0);
    if (!Update.end(even_if_remaining)) {
        state_ = OtaState::Failed;
        res.ok = false;
        std::snprintf(res.error_msg, sizeof(res.error_msg),
                      "Update.end failed (err=%u)", static_cast<unsigned>(Update.getError()));
        SPM_LOGE(&logger_, kTag, "%s", res.error_msg);
        return res;
    }

    state_ = OtaState::Succeeded;
    progress_pct_ = 100;
    reboot_pending_ = true;
    res.ok = true;
    copyStr(res.error_msg, sizeof(res.error_msg), "OK");
    SPM_LOGI(&logger_, kTag, "Push OTA verified (%u B); reboot pending",
             static_cast<unsigned>(bytes_written_));
    return res;
}

void Esp8266Ota::abortPush() {
    if (Update.isRunning()) {
        Update.end(false);
    }
    state_ = OtaState::Idle;
    progress_pct_ = 0;
}

OtaResult Esp8266Ota::pullFromUrl(const OtaRequest& req,
                                  const char* bearer_token,
                                  TlsMode tls_mode,
                                  const char* tls_ca_or_pin) {
    OtaResult res{};
    if (req.url[0] == '\0') {
        copyStr(res.error_msg, sizeof(res.error_msg), "Empty OTA URL");
        state_ = OtaState::Failed;
        return res;
    }
    if (!isValidSha256Hex(req.sha256)) {
        copyStr(res.error_msg, sizeof(res.error_msg), "Missing or invalid SHA256 checksum");
        state_ = OtaState::Failed;
        return res;
    }

    state_ = OtaState::Downloading;
    progress_pct_ = 0;
    bytes_written_ = 0;
    reboot_pending_ = false;
    SPM_LOGI(&logger_, kTag, "Pull OTA starting: v=%s url=%s", req.version, req.url);

    const bool is_https = (std::strncmp(req.url, "https://", 8) == 0);
    std::unique_ptr<WiFiClient> plain_client;
    std::unique_ptr<BearSSL::WiFiClientSecure> tls_client;
    std::unique_ptr<BearSSL::X509List> ca_list;

    HTTPClient http;
    http.useHTTP10(true);
    http.setReuse(false);
    http.setTimeout(15000);
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);

    bool began = false;
    if (is_https) {
        tls_client.reset(new (std::nothrow) BearSSL::WiFiClientSecure());
        if (!tls_client) {
            copyStr(res.error_msg, sizeof(res.error_msg), "Out of memory for TLS OTA client");
            state_ = OtaState::Failed;
            return res;
        }
        // Compact BearSSL buffers to maintain > 20 KB heap margin on ESP8266.
        tls_client->setBufferSizes(1024, 512);
        if (tls_mode == TlsMode::HttpsFingerprint) {
            if (!tls_ca_or_pin || tls_ca_or_pin[0] == '\0' || !tls_client->setFingerprint(tls_ca_or_pin)) {
                copyStr(res.error_msg, sizeof(res.error_msg), "TLS fingerprint missing or invalid");
                state_ = OtaState::Failed;
                return res;
            }
        } else if (tls_mode == TlsMode::HttpsCaCert) {
            ca_list.reset(new (std::nothrow) BearSSL::X509List());
            if (!ca_list) {
                copyStr(res.error_msg, sizeof(res.error_msg), "Out of memory for CA cert");
                state_ = OtaState::Failed;
                return res;
            }
            if (tls_ca_or_pin && std::strncmp(tls_ca_or_pin, "-----BEGIN", 10) == 0) {
                ca_list->append(tls_ca_or_pin);
                tls_client->setTrustAnchors(ca_list.get());
            } else {
                std::unique_ptr<char[]> ca_buf(new (std::nothrow) char[2048]);
                const bool loaded = ca_buf && storage_.readText("ca_cert", ca_buf.get(), 2048);
                if (loaded) {
                    ca_list->append(ca_buf.get());
                    tls_client->setTrustAnchors(ca_list.get());
                }
                if (!loaded) {
                    copyStr(res.error_msg, sizeof(res.error_msg), "CA cert missing in storage");
                    state_ = OtaState::Failed;
                    return res;
                }
            }
        } else {
            tls_client->setInsecure();
        }
        began = http.begin(*tls_client, String(req.url));
    } else {
        plain_client.reset(new (std::nothrow) WiFiClient());
        if (!plain_client) {
            copyStr(res.error_msg, sizeof(res.error_msg), "Out of memory for HTTP OTA client");
            state_ = OtaState::Failed;
            return res;
        }
        began = http.begin(*plain_client, String(req.url));
    }

    if (!began) {
        copyStr(res.error_msg, sizeof(res.error_msg), "HTTP begin failed");
        state_ = OtaState::Failed;
        return res;
    }

    if (bearer_token != nullptr && bearer_token[0] != '\0') {
        char auth_hdr[limits::kMaxTokenLen + 16];
        std::snprintf(auth_hdr, sizeof(auth_hdr), "Bearer %s", bearer_token);
        http.addHeader("Authorization", auth_hdr);
    }

    ESP.wdtFeed();
    const int http_code = http.GET();
    if (http_code != HTTP_CODE_OK) {
        std::snprintf(res.error_msg, sizeof(res.error_msg), "HTTP GET failed (%d)", http_code);
        http.end();
        state_ = OtaState::Failed;
        SPM_LOGE(&logger_, kTag, "%s", res.error_msg);
        return res;
    }

    const int content_len = http.getSize();
    const size_t max_sketch_space = (ESP.getFreeSketchSpace() - 0x1000u) & 0xFFFFF000u;
    if (content_len <= 0 || static_cast<size_t>(content_len) > max_sketch_space) {
        std::snprintf(res.error_msg, sizeof(res.error_msg),
                      "Invalid OTA size (%d, max=%u)", content_len,
                      static_cast<unsigned>(max_sketch_space));
        http.end();
        state_ = OtaState::Failed;
        SPM_LOGE(&logger_, kTag, "%s", res.error_msg);
        return res;
    }

    if (!Update.begin(static_cast<size_t>(content_len), U_FLASH)) {
        std::snprintf(res.error_msg, sizeof(res.error_msg),
                      "Update.begin failed (err=%u)", static_cast<unsigned>(Update.getError()));
        http.end();
        state_ = OtaState::Failed;
        return res;
    }

    if (std::strlen(req.md5) == 32) {
        Update.setMD5(req.md5);
    }

    br_sha256_context sha_ctx;
    br_sha256_init(&sha_ctx);

    state_ = OtaState::Flashing;
    WiFiClient* stream = http.getStreamPtr();
    std::unique_ptr<uint8_t[]> chunk(new (std::nothrow) uint8_t[512]);
    if (!chunk) {
        copyStr(res.error_msg, sizeof(res.error_msg), "Out of memory for OTA buffer");
        Update.end(false);
        http.end();
        state_ = OtaState::Failed;
        return res;
    }
    size_t remaining = static_cast<size_t>(content_len);
    uint32_t last_rx_ms = ::millis();

    while (remaining > 0) {
        ESP.wdtFeed();
        const int avail = stream->available();
        if (avail > 0) {
            const size_t to_read = (static_cast<size_t>(avail) < 512u)
                                       ? static_cast<size_t>(avail)
                                       : 512u;
            const size_t capped = (to_read < remaining) ? to_read : remaining;
            const size_t got = stream->readBytes(chunk.get(), capped);
            if (got > 0) {
                if (bytes_written_ == 0 && chunk[0] != 0xE9u) {
                    copyStr(res.error_msg, sizeof(res.error_msg), "Invalid firmware image header");
                    Update.end(false);
                    http.end();
                    state_ = OtaState::Failed;
                    return res;
                }
                br_sha256_update(&sha_ctx, chunk.get(), got);
                if (Update.write(chunk.get(), got) != got) {
                    std::snprintf(res.error_msg, sizeof(res.error_msg),
                                  "Flash write failed (err=%u)",
                                  static_cast<unsigned>(Update.getError()));
                    Update.end(false);
                    http.end();
                    state_ = OtaState::Failed;
                    return res;
                }
                bytes_written_ += got;
                remaining -= got;
                progress_pct_ = static_cast<uint8_t>((bytes_written_ * 100ULL) /
                                                     static_cast<size_t>(content_len));
                last_rx_ms = ::millis();
            }
        } else {
            if (!stream->connected() && remaining > 0) {
                copyStr(res.error_msg, sizeof(res.error_msg), "Stream closed prematurely");
                Update.end(false);
                http.end();
                state_ = OtaState::Failed;
                return res;
            }
            if (static_cast<uint32_t>(::millis() - last_rx_ms) > 15000u) {
                copyStr(res.error_msg, sizeof(res.error_msg), "OTA download timeout");
                Update.end(false);
                http.end();
                state_ = OtaState::Failed;
                return res;
            }
            ::delay(2);
        }
        ::yield();
    }

    http.end();

    state_ = OtaState::Verifying;
    {
        uint8_t digest[32];
        char hex[65];
        br_sha256_out(&sha_ctx, digest);
        bytesToHexLower(digest, sizeof(digest), hex);
        if (!hexEqualsCaseInsensitive(hex, req.sha256)) {
            Update.setMD5("00000000000000000000000000000000");
            Update.end(false);
            copyStr(res.error_msg, sizeof(res.error_msg), "SHA256 verification mismatch");
            state_ = OtaState::Failed;
            SPM_LOGE(&logger_, kTag, "SHA256 mismatch: got=%s expected=%s", hex, req.sha256);
            return res;
        }
    }

    if (!Update.end(false)) {
        std::snprintf(res.error_msg, sizeof(res.error_msg),
                      "OTA commit/MD5 failed (err=%u)", static_cast<unsigned>(Update.getError()));
        state_ = OtaState::Failed;
        SPM_LOGE(&logger_, kTag, "%s", res.error_msg);
        return res;
    }

    state_ = OtaState::Succeeded;
    progress_pct_ = 100;
    reboot_pending_ = true;
    res.ok = true;
    res.bytes_written = static_cast<uint32_t>(bytes_written_);
    copyStr(res.error_msg, sizeof(res.error_msg), "OTA flashed and verified");
    SPM_LOGI(&logger_, kTag, "Pull OTA verified (%u B); awaiting clean reboot",
             static_cast<unsigned>(bytes_written_));
    return res;
}

}  // namespace spm::esp8266
