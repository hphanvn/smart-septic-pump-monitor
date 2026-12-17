// Comprehensive Native Host Unit Test Suite (`pio test -e native`)
// Proves 100% portable C++17 core + CSE7766 driver logic with ZERO Arduino/ESP headers.

#include <ArduinoJson.h>
#include <unity.h>

#include <cmath>
#include <cstdint>
#include <cstring>

#include "core/app_controller.h"
#include "core/config_codec.h"
#include "core/energy_meter.h"
#include "core/pump_controller.h"
#include "core/safe_mode.h"
#include "core/session_logger.h"
#include "core/telemetry_sync.h"
#include "drivers/meter_cse7766.h"
#include "platforms/native/native_hal.h"

using namespace spm;
using namespace spm::native;

namespace {

// Helper: Construct an exact CSE7766 24-byte UART frame with valid checksum.
void buildCse7766Frame(uint8_t out[24],
                       uint8_t header0,
                       uint32_t v_coef,
                       uint32_t v_cyc,
                       uint32_t c_coef,
                       uint32_t c_cyc,
                       uint32_t p_coef,
                       uint32_t p_cyc,
                       uint8_t adj_flags,
                       uint16_t cf_pulses) {
    out[0] = header0;
    out[1] = 0x5A;
    auto put24 = [](uint8_t* p, uint32_t v) {
        p[0] = static_cast<uint8_t>((v >> 16) & 0xFFu);
        p[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
        p[2] = static_cast<uint8_t>(v & 0xFFu);
    };
    put24(out + 2, v_coef);
    put24(out + 5, v_cyc);
    put24(out + 8, c_coef);
    put24(out + 11, c_cyc);
    put24(out + 14, p_coef);
    put24(out + 17, p_cyc);
    out[20] = adj_flags;
    out[21] = static_cast<uint8_t>((cf_pulses >> 8) & 0xFFu);
    out[22] = static_cast<uint8_t>(cf_pulses & 0xFFu);
    uint8_t sum = 0;
    for (int i = 2; i <= 22; ++i) {
        sum = static_cast<uint8_t>(sum + out[i]);
    }
    out[23] = sum;
}

class RecordingPumpListener final : public IPumpEventListener {
public:
    void onPumpStateChanged(PumpState, PumpState next) override { states.push_back(next); }
    void onSessionCompleted(const SessionRecord& rec) override { sessions.push_back(rec); }
    void onAlertRaised(const AlertEvent& alert) override { alerts.push_back(alert); }

    std::vector<PumpState> states;
    std::vector<SessionRecord> sessions;
    std::vector<AlertEvent> alerts;
};

PowerSample makeSample(float v, float a, float w, uint64_t delta_uwh = 0, bool valid = true) {
    PowerSample s{};
    s.voltage_v = v;
    s.current_a = a;
    s.active_power_w = w;
    s.apparent_power_va = v * a;
    s.power_factor = (s.apparent_power_va > 0.1f) ? (w / s.apparent_power_va) : 0.0f;
    if (s.power_factor > 1.0f) s.power_factor = 1.0f;
    s.delta_uwh = delta_uwh;
    s.valid = valid;
    return s;
}

}  // namespace

void setUp() {}
void tearDown() {}

// ============================================================================
// 1. CSE7766 Driver Tests (Parsing, Resync, Zero-Load 0xF2, Calibration, CF Wraparound)
// ============================================================================
void test_cse7766_valid_frame_and_calibration() {
    MockCse7766Transport uart;
    MeterCse7766 meter(uart);
    TEST_ASSERT_TRUE(meter.begin());
    TEST_ASSERT_EQUAL_UINT32(4800, uart.last_baud);

    uint8_t frame[24];
    // V = 188000 / 1567 = 119.974 V; I = 16390 / 2400 = 6.829 A; P = 5180000 / 6595 = 785.44 W
    buildCse7766Frame(frame, 0x55, 188000, 1567, 16390, 2400, 5180000, 6595, 0x70, 100);
    uart.pushBytes(frame, 24);
    meter.poll(1000);

    PowerSample s{};
    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_TRUE(s.valid);
    TEST_ASSERT_FLOAT_WITHIN(0.2f, 120.0f, s.voltage_v);
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 6.83f, s.current_a);
    TEST_ASSERT_FLOAT_WITHIN(1.0f, 785.4f, s.active_power_w);
    TEST_ASSERT_FLOAT_WITHIN(0.02f, 0.96f, s.power_factor);
    TEST_ASSERT_EQUAL_UINT64(0, s.delta_uwh);  // First frame seeds prev_cf

    // Apply calibration multipliers (+2% V, -5% A, +10% W)
    CalibrationData cal{1.02f, 0.95f, 1.10f};
    meter.setCalibration(cal);
    uart.pushBytes(frame, 24);
    meter.poll(1050);

    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_FLOAT_WITHIN(0.3f, 122.37f, s.voltage_v);
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 6.49f, s.current_a);
    TEST_ASSERT_FLOAT_WITHIN(2.0f, 864.0f, s.active_power_w);
}

void test_cse7766_cf_pulse_wraparound_65535_to_0() {
    MockCse7766Transport uart;
    MeterCse7766 meter(uart);
    meter.begin();

    uint8_t f1[24], f2[24];
    // power_coef = 3,600,000 -> exact 1,000 uWh per CF pulse!
    buildCse7766Frame(f1, 0x55, 188000, 1567, 16390, 2400, 3600000, 3600, 0x70, 65530);
    buildCse7766Frame(f2, 0x55, 188000, 1567, 16390, 2400, 3600000, 3600, 0xF0, 5);

    uart.pushBytes(f1, 24);
    meter.poll(1000);
    PowerSample s1{};
    TEST_ASSERT_TRUE(meter.readSample(s1));
    TEST_ASSERT_EQUAL_UINT64(0, s1.delta_uwh);

    // CF wrapped from 65530 -> 5 => exactly 11 pulses => 11 * 1000 = 11,000 uWh
    uart.pushBytes(f2, 24);
    meter.poll(1050);
    PowerSample s2{};
    TEST_ASSERT_TRUE(meter.readSample(s2));
    TEST_ASSERT_EQUAL_UINT64(11000ULL, s2.delta_uwh);

    // Second readSample without new frame returns false (no double counting)
    TEST_ASSERT_FALSE(meter.readSample(s2));
}

void test_cse7766_checksum_resync_and_zero_load_f2() {
    MockCse7766Transport uart;
    MeterCse7766 meter(uart);
    meter.begin();

    // Feed garbage bytes + corrupt frame + valid 0xF2 zero-load frame
    const uint8_t noise[] = {0x12, 0x34, 0x55, 0x5A, 0xFF, 0x00, 0x01};
    uart.pushBytes(noise, sizeof(noise));

    uint8_t zero_load[24];
    buildCse7766Frame(zero_load, 0xF2, 188000, 1567, 16390, 0, 5180000, 0, 0x40, 200);
    uart.pushBytes(zero_load, 24);
    meter.poll(2000);

    PowerSample s{};
    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_TRUE(s.valid);
    TEST_ASSERT_FLOAT_WITHIN(0.2f, 120.0f, s.voltage_v);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, s.current_a);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, s.active_power_w);
    TEST_ASSERT_EQUAL_UINT32(1, meter.validFrameCount());
}

void test_cse7766_suppresses_boot_zero_load_power_spike() {
    MockCse7766Transport uart;
    MeterCse7766 meter(uart);
    meter.begin();

    // Real S31 boot artifact: V=116V, I=0.067A (VA=7.8), yet power_cycle glitches to 1250W
    uint8_t glitch[24];
    buildCse7766Frame(glitch, 0x55, 188000, 1620, 16390, 244627, 5180000, 4144, 0x70, 0);
    uart.pushBytes(glitch, 24);
    meter.poll(1000);

    PowerSample s{};
    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_TRUE(s.valid);
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 116.0f, s.voltage_v);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, s.active_power_w);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, s.current_a);
}

// ============================================================================
// 2. EnergyMeter 64-bit Unlimited Accumulation, Rollover & Flash-Wear Protection
// ============================================================================
void test_energy_meter_64bit_accumulation_and_wear_protection() {
    NativePlatform plat;
    NativeStorage storage;
    NativeLogger logger;
    storage.begin();
    plat.setUtcEpoch(1764192000ULL);
    plat.setLocalDate(20261126, 202611);

    EnergyMeter em(plat, storage, logger);
    em.begin();
    TEST_ASSERT_EQUAL_UINT32(0, storage.kvWriteCount(EnergyMeter::kStorageKey));

    // Feed 5,000 kWh = 5,000,000,000,000 uWh (far exceeds 32-bit uint32_t max of ~4.29 kWh!)
    // in 5 chunks of 1,000 kWh each.
    for (int i = 0; i < 5; ++i) {
        PowerSample s = makeSample(120.0f, 8.0f, 960.0f, 1000000000000ULL);
        em.ingestSample(s, plat.millis());
        plat.advanceMs(5000);
        em.tick(plat.millis());
    }

    // Flash-wear protection: ZERO writes during normal 5s ticks before 30-min interval!
    TEST_ASSERT_EQUAL_UINT32(0, storage.kvWriteCount(EnergyMeter::kStorageKey));
    TEST_ASSERT_EQUAL_UINT64(5000000000000ULL, em.totals().lifetime_uwh);
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, 5000.0, em.totals().lifetimeKwh());

    // Advance past 30-minute wear-safe persist interval -> triggers exactly 1 atomic write
    plat.advanceMs(defaults::kEnergyPersistIntervalSec * 1000u);
    em.tick(plat.millis());
    TEST_ASSERT_EQUAL_UINT32(1, storage.kvWriteCount(EnergyMeter::kStorageKey));
    TEST_ASSERT_FALSE(em.isDirty());

    // Pump cycle stop triggers atomic persist immediately
    em.onPumpCycleCompleted(120, plat.millis());
    TEST_ASSERT_EQUAL_UINT32(2, storage.kvWriteCount(EnergyMeter::kStorageKey));
    TEST_ASSERT_EQUAL_UINT32(1, em.totals().total_cycles);
    TEST_ASSERT_EQUAL_UINT64(120, em.totals().total_runtime_sec);

    // Midnight local rollover resets daily_uwh while preserving monthly_uwh & lifetime_uwh
    plat.setLocalDate(20261127, 202611);
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 250000000ULL), plat.millis());
    TEST_ASSERT_EQUAL_UINT64(250000000ULL, em.totals().daily_uwh);
    TEST_ASSERT_EQUAL_UINT64(5000250000000ULL, em.totals().monthly_uwh);
    TEST_ASSERT_EQUAL_UINT64(5000250000000ULL, em.totals().lifetime_uwh);

    // Month rollover resets both daily_uwh and monthly_uwh while preserving lifetime_uwh
    plat.setLocalDate(20261201, 202612);
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 100000000ULL), plat.millis());
    TEST_ASSERT_EQUAL_UINT64(100000000ULL, em.totals().daily_uwh);
    TEST_ASSERT_EQUAL_UINT64(100000000ULL, em.totals().monthly_uwh);
    TEST_ASSERT_EQUAL_UINT64(5000350000000ULL, em.totals().lifetime_uwh);

    // Verify 64-bit persistence reload across reboot
    em.persistNow(plat.millis());
    EnergyMeter em_reloaded(plat, storage, logger);
    TEST_ASSERT_TRUE(em_reloaded.begin());
    TEST_ASSERT_EQUAL_UINT64(5000350000000ULL, em_reloaded.totals().lifetime_uwh);
    TEST_ASSERT_EQUAL_UINT32(1, em_reloaded.totals().total_cycles);
}

// ============================================================================
// 3. PumpController State Machine, Debounce/Hysteresis, Auto-Shutoff & Overcurrent
// ============================================================================
void test_pump_debounce_hysteresis_and_normal_session() {
    NativePlatform plat;
    NativeActuator act;
    NativeLogger logger;
    RecordingPumpListener listener;
    DeviceConfig cfg{};
    copyStr(cfg.device_id, sizeof(cfg.device_id), "s31-pump-01");
    act.begin(true);
    plat.setUtcEpoch(1764192000ULL);

    PumpController ctrl(plat, act, logger, &listener);
    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());

    // Transient spike (< 2000 ms) must NOT start a run
    ctrl.update(makeSample(120.0f, 5.0f, 600.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::StartingDebounce, ctrl.state());
    plat.advanceMs(1000);
    ctrl.update(makeSample(120.0f, 0.0f, 5.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());

    // Valid start (>= 50 W sustained 2000 ms)
    ctrl.update(makeSample(120.0f, 6.0f, 720.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::StartingDebounce, ctrl.state());
    plat.advanceMs(2000);
    ctrl.update(makeSample(120.0f, 7.0f, 840.0f, 500000ULL), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());

    // Hysteresis check: 30 W is between stop_threshold (15 W) and start_threshold (50 W) -> stays RUNNING
    plat.advanceMs(10000);
    ctrl.update(makeSample(119.0f, 0.25f, 30.0f, 2000000ULL), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());

    // Drop below stop_threshold (15 W) -> STOPPING_DEBOUNCE -> after 2000 ms -> IDLE
    plat.advanceMs(5000);
    ctrl.update(makeSample(120.0f, 0.05f, 5.0f, 500000ULL), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::StoppingDebounce, ctrl.state());
    plat.advanceMs(2000);
    ctrl.update(makeSample(120.0f, 0.0f, 0.0f, 0), cfg, plat.millis());

    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());
    TEST_ASSERT_EQUAL_UINT32(1, listener.sessions.size());
    const SessionRecord& rec = listener.sessions[0];
    TEST_ASSERT_EQUAL(StopReason::Normal, rec.stop_reason);
    TEST_ASSERT_FLOAT_WITHIN(0.1f, 17.0f, rec.duration_sec);
    TEST_ASSERT_DOUBLE_WITHIN(0.01, 3.0, rec.energy_wh);
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 840.0f, rec.peak_watts);
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 7.0f, rec.peak_amps);
}

void test_pump_ntp_midrun_backfill_and_jump_immunity() {
    NativePlatform plat;
    NativeActuator act;
    NativeLogger logger;
    RecordingPumpListener listener;
    DeviceConfig cfg{};
    cfg.start_debounce_ms = 0;
    cfg.stop_debounce_ms = 0;
    act.begin(true);

    // Boot WITHOUT NTP sync (utc_epoch == 0)
    plat.setUtcEpoch(0);
    PumpController ctrl(plat, act, logger, &listener);

    ctrl.update(makeSample(120.0f, 6.0f, 700.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());

    // Advance 45 seconds monotonically; NTP suddenly syncs mid-run!
    plat.advanceMs(45000);
    plat.setUtcEpoch(1764200000ULL);
    plat.advanceMs(15000);  // Total run = 60.0s, utc_epoch = 1764200015

    ctrl.update(makeSample(120.0f, 0.0f, 0.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());
    TEST_ASSERT_EQUAL_UINT32(1, listener.sessions.size());

    const SessionRecord& rec = listener.sessions[0];
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 60.0f, rec.duration_sec);
    TEST_ASSERT_EQUAL_UINT64(1764200015ULL, rec.end_epoch);
    // Retroactively backfilled start_epoch = end_epoch - duration_sec
    TEST_ASSERT_EQUAL_UINT64(1764200015ULL - 60ULL, rec.start_epoch);
}

void test_pump_auto_shutoff_max_runtime_and_lockout() {
    NativePlatform plat;
    NativeActuator act;
    NativeLogger logger;
    RecordingPumpListener listener;
    DeviceConfig cfg{};
    cfg.start_debounce_ms = 0;
    cfg.max_run_minutes = 10.0f;  // 600s
    cfg.lockout_mode = LockoutMode::ManualReset;
    act.begin(true);

    PumpController ctrl(plat, act, logger, &listener);
    ctrl.update(makeSample(120.0f, 6.5f, 780.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());
    TEST_ASSERT_TRUE(act.getState());

    // At 9m59s, still running
    plat.advanceMs(599000);
    ctrl.tick(cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());
    TEST_ASSERT_TRUE(act.getState());

    // At exactly 10m00s, instant auto-shutoff!
    plat.advanceMs(1000);
    ctrl.tick(cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::LockoutAutoShutoff, ctrl.state());
    TEST_ASSERT_FALSE(act.getState());
    TEST_ASSERT_EQUAL_UINT32(1, listener.sessions.size());
    TEST_ASSERT_EQUAL(StopReason::AutoShutoffMaxTime, listener.sessions[0].stop_reason);
    TEST_ASSERT_EQUAL_UINT32(1, listener.alerts.size());
    TEST_ASSERT_EQUAL(AlertType::AutoShutoffMaxTime, listener.alerts[0].type);
    TEST_ASSERT_EQUAL(AlertSeverity::Critical, listener.alerts[0].severity);

    // RELAY_ON must be rejected while locked out
    TEST_ASSERT_FALSE(ctrl.requestRelay(true, cfg, plat.millis()));
    TEST_ASSERT_FALSE(act.getState());

    // Reset lockout clears state and restores relay
    TEST_ASSERT_TRUE(ctrl.resetLockout(true, cfg, plat.millis()));
    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());
    TEST_ASSERT_TRUE(act.getState());
}

void test_pump_auto_cooldown_and_overcurrent_lockout() {
    NativePlatform plat;
    NativeActuator act;
    NativeLogger logger;
    RecordingPumpListener listener;
    DeviceConfig cfg{};
    cfg.start_debounce_ms = 0;
    cfg.max_run_minutes = 1.0f;
    cfg.lockout_mode = LockoutMode::AutoCooldown;
    cfg.cooldown_minutes = 5.0f;
    cfg.max_amps = 13.5f;
    cfg.overcurrent_ms = 3000;
    act.begin(true);

    PumpController ctrl(plat, act, logger, &listener);
    // Trigger max-runtime auto-shutoff
    ctrl.update(makeSample(120.0f, 6.0f, 700.0f), cfg, plat.millis());
    plat.advanceMs(60000);
    ctrl.tick(cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::LockoutAutoShutoff, ctrl.state());
    TEST_ASSERT_FALSE(act.getState());

    // After 5 min cooldown -> auto-recovers to IDLE and restores relay ON
    plat.advanceMs(300000);
    ctrl.tick(cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Idle, ctrl.state());
    TEST_ASSERT_TRUE(act.getState());

    // Now test sustained overcurrent (>= 13.5 A for 3000 ms)
    ctrl.update(makeSample(120.0f, 14.2f, 1650.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::Running, ctrl.state());
    plat.advanceMs(3000);
    ctrl.update(makeSample(120.0f, 14.5f, 1700.0f), cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::LockoutOvercurrent, ctrl.state());
    TEST_ASSERT_FALSE(act.getState());
    TEST_ASSERT_EQUAL(StopReason::Overcurrent, listener.sessions.back().stop_reason);
    TEST_ASSERT_EQUAL(AlertType::Overcurrent, listener.alerts.back().type);

    // Overcurrent lockout must NEVER auto-reclose even after cooldown elapses!
    plat.advanceMs(600000);
    ctrl.tick(cfg, plat.millis());
    TEST_ASSERT_EQUAL(PumpState::LockoutOvercurrent, ctrl.state());
    TEST_ASSERT_FALSE(act.getState());
}

// ============================================================================
// 4. Offline Ring-Buffer Queue Eviction, Backoff Flush & Inline Commands
// ============================================================================
void test_offline_session_queue_ring_eviction_and_flush() {
    NativePlatform plat;
    NativeStorage storage;
    NativeNetwork net;
    NativeLogger logger;
    storage.begin();
    SessionLogger sl(storage, logger);
    TEST_ASSERT_TRUE(sl.begin());

    // Push 505 sessions into 500-capacity queue -> oldest 5 evicted!
    for (int i = 1; i <= 505; ++i) {
        SessionRecord rec{};
        std::snprintf(rec.event_id, sizeof(rec.event_id), "ev-%03d", i);
        rec.duration_sec = 30.0f;
        rec.energy_wh = 5.0;
        rec.stop_reason = StopReason::Normal;
        TEST_ASSERT_TRUE(sl.recordSession(rec));
    }
    TEST_ASSERT_EQUAL_UINT16(500, sl.queuedCount());

    // Oldest remaining item MUST be ev-006
    char buf[320];
    TEST_ASSERT_TRUE(sl.peekNextUnsent(plat.millis(), buf, sizeof(buf)));
    TEST_ASSERT_NOT_NULL(std::strstr(buf, "\"ev-006\""));

    // Simulate HTTP 500 failure -> exponential backoff blocks immediate retry for 5s
    sl.markDeliveryFailed(plat.millis());
    plat.advanceMs(2000);
    TEST_ASSERT_FALSE(sl.peekNextUnsent(plat.millis(), buf, sizeof(buf)));

    // After 5s -> eligible again, HTTP 200 pops ev-006 and advances to ev-007
    plat.advanceMs(3000);
    TEST_ASSERT_TRUE(sl.peekNextUnsent(plat.millis(), buf, sizeof(buf)));
    sl.markHeadDelivered();
    TEST_ASSERT_EQUAL_UINT16(499, sl.queuedCount());
    TEST_ASSERT_TRUE(sl.peekNextUnsent(plat.millis(), buf, sizeof(buf)));
    TEST_ASSERT_NOT_NULL(std::strstr(buf, "\"ev-007\""));
}

void test_app_controller_telemetry_commands_and_ack() {
    NativeTestHarness h;
    // Seed config with Wi-Fi + backend credentials
    const char* init_cfg =
        "{\"device_id\":\"s31-pump-01\",\"wifi_ssid\":\"HomeNet\","
        "\"backend_url\":\"http://192.168.1.50:3000\",\"api_key\":\"secret-key\"}";
    h.storage.writeTextAtomic("config", init_cfg, std::strlen(init_cfg));

    AppController app(h.ctx);
    app.begin();
    TEST_ASSERT_FALSE(app.isSafeMode());
    TEST_ASSERT_TRUE(h.actuator.getState());

    // Queue telemetry response containing server_epoch + 2 inline commands
    h.network.next_responses.push_back({
        200,
        "{\"ok\":true,\"server_epoch\":1764195000,\"commands\":["
        "{\"id\":\"cmd_1\",\"type\":\"UPDATE_CONFIG\",\"payload\":{\"max_run_minutes\":15.0}},"
        "{\"id\":\"cmd_2\",\"type\":\"RELAY_OFF\",\"payload\":{}}"
        "]}",
        true,
    });
    // Responses for the 2 command ACKs
    h.network.next_responses.push_back({200, "{\"ok\":true}", true});
    h.network.next_responses.push_back({200, "{\"ok\":true}", true});

    app.tick();

    TEST_ASSERT_EQUAL_UINT64(1764195000ULL, h.platform.utcEpochSec());
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 15.0f, app.config().max_run_minutes);
    TEST_ASSERT_FALSE(h.actuator.getState());

    // Expect 3 HTTP requests: 1 telemetry POST + 2 command ACKs
    TEST_ASSERT_EQUAL_UINT32(3, h.network.requests.size());
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.requests[0].url.c_str(), "/api/v1/devices/s31-pump-01/telemetry"));
    TEST_ASSERT_EQUAL_STRING("secret-key", h.network.requests[0].bearer_token.c_str());
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.requests[1].url.c_str(), "/commands/cmd_1/ack"));
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.requests[1].body.c_str(), "\"SUCCESS\""));
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.requests[2].url.c_str(), "/commands/cmd_2/ack"));
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.requests[2].body.c_str(), "\"SUCCESS\""));
}

// ============================================================================
// 5. Crash-Loop Safe Mode Detection & Recovery
// ============================================================================
void test_safe_mode_crash_loop_detection() {
    NativePlatform plat;
    NativeLogger logger;

    // Cold boot: crash count = 0
    plat.setResetReason(ResetReason::PowerOn);
    {
        SafeModeManager sm(plat, logger);
        TEST_ASSERT_FALSE(sm.evaluateAtBoot());
        TEST_ASSERT_EQUAL_UINT32(0, sm.crashCount());
    }

    // Abnormal crash #1 & #2 (< 30s uptime)
    plat.setResetReason(ResetReason::Exception);
    for (uint32_t c = 1; c <= 2; ++c) {
        SafeModeManager sm(plat, logger);
        TEST_ASSERT_FALSE(sm.evaluateAtBoot());
        TEST_ASSERT_EQUAL_UINT32(c, sm.crashCount());
    }

    // Abnormal crash #3 -> MUST enter Safe Mode!
    {
        SafeModeManager sm(plat, logger);
        TEST_ASSERT_TRUE(sm.evaluateAtBoot());
        TEST_ASSERT_TRUE(sm.isSafeMode());
        TEST_ASSERT_EQUAL_UINT32(3, sm.crashCount());

        // Clear Safe Mode before user recovery reboot
        sm.clearSafeMode();
    }

    // Next clean software restart boots normally
    plat.setResetReason(ResetReason::SoftwareRestart);
    {
        SafeModeManager sm(plat, logger);
        TEST_ASSERT_FALSE(sm.evaluateAtBoot());
        // Survive 30s -> crash counter stays cleared
        sm.tick(31000);
        TEST_ASSERT_EQUAL_UINT32(0, sm.crashCount());
    }
}

void test_energy_weekly_yearly_rollover_and_history_stream() {
    NativePlatform plat;
    NativeStorage storage;
    NativeLogger logger;
    storage.begin();
    plat.setUtcEpoch(1764192000ULL);
    // Thu 2026-11-26, week Monday = 20261123
    plat.setLocalDate(20261126, 202611, 20261123);

    EnergyMeter em(plat, storage, logger);
    em.begin();
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 1500000000ULL), plat.millis());  // 1.5 kWh
    em.onPumpCycleCompleted(90, plat.millis());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 1.5, em.totals().dailyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 1.5, em.totals().weeklyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 1.5, em.totals().yearlyKwh());
    TEST_ASSERT_EQUAL_UINT32(1, em.totals().daily_cycles);

    // Roll over to next Monday (new day + new week, same month/year)
    plat.setLocalDate(20261130, 202611, 20261130);
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 500000000ULL), plat.millis());  // 0.5 kWh
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 0.5, em.totals().dailyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 0.5, em.totals().weeklyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 2.0, em.totals().monthlyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 2.0, em.totals().yearlyKwh());
    TEST_ASSERT_EQUAL_UINT16(1, storage.queueCount(EnergyMeter::kDailyHistoryQueue));

    // Roll over to new year (2027-01-01)
    plat.setLocalDate(20270101, 202701, 20261228);
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 250000000ULL), plat.millis());  // 0.25 kWh
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 0.25, em.totals().yearlyKwh());
    TEST_ASSERT_DOUBLE_WITHIN(0.001, 2.25, em.totals().lifetimeKwh());
    TEST_ASSERT_EQUAL_UINT16(2, storage.queueCount(EnergyMeter::kDailyHistoryQueue));

    // Stream energy history JSON and verify both archived days appear newest-first
    std::string streamed;
    em.streamEnergyHistory(
        [](const char* data, size_t len, void* raw) {
            static_cast<std::string*>(raw)->append(data, len);
        },
        &streamed);
    TEST_ASSERT_NOT_NULL(std::strstr(streamed.c_str(), "\"d\":20270101"));
    const char* p_nov30 = std::strstr(streamed.c_str(), "\"d\":20261130");
    const char* p_nov26 = std::strstr(streamed.c_str(), "\"d\":20261126");
    TEST_ASSERT_NOT_NULL(p_nov30);
    TEST_ASSERT_NOT_NULL(p_nov26);
    TEST_ASSERT_TRUE(p_nov30 < p_nov26);
}

void test_logs_and_sessions_newest_first_after_reload() {
    NativeTestHarness h;
    h.platform.setUtcEpoch(1764192000ULL);

    // Seed 3 sessions, then create a fresh SessionLogger simulating reboot reload
    {
        SessionLogger sl1(h.storage, h.logger);
        sl1.begin();
        for (int i = 1; i <= 3; ++i) {
            SessionRecord r{};
            std::snprintf(r.event_id, sizeof(r.event_id), "run-%d", i);
            r.start_epoch = 1764192000ULL + static_cast<uint64_t>(i) * 100ULL;
            r.end_epoch = r.start_epoch + 30ULL;
            r.duration_sec = 30.0f;
            sl1.recordSession(r);
        }
    }
    SessionLogger sl2(h.storage, h.logger);
    sl2.begin();
    char sbuf[1024] = {};
    sl2.serializeRecentJsonArray(sbuf, sizeof(sbuf));
    const char* p3 = std::strstr(sbuf, "\"run-3\"");
    const char* p1 = std::strstr(sbuf, "\"run-1\"");
    TEST_ASSERT_NOT_NULL(p3);
    TEST_ASSERT_NOT_NULL(p1);
    TEST_ASSERT_TRUE(p3 < p1);

    // Logs must return newest event on line 1
    AppController app(h.ctx);
    app.begin();
    h.logger.clearRingBuffer();
    SPM_LOGI(&h.logger, "TST", "event-oldest");
    SPM_LOGI(&h.logger, "TST", "event-middle");
    SPM_LOGI(&h.logger, "TST", "event-newest");
    char lbuf[512] = {};
    app.handleGetLogs(lbuf, sizeof(lbuf));
    const char* lnew = std::strstr(lbuf, "event-newest");
    const char* lold = std::strstr(lbuf, "event-oldest");
    TEST_ASSERT_NOT_NULL(lnew);
    TEST_ASSERT_NOT_NULL(lold);
    TEST_ASSERT_TRUE(lnew < lold);
}

void test_timer_schedules_direct_alert_and_mqtt() {
    NativeTestHarness h;
    const char* cfg_json =
        "{\"device_id\":\"s31-feat\",\"device_name\":\"Sump\",\"wifi_ssid\":\"Net\","
        "\"direct_alert_enabled\":true,\"direct_alert_url\":\"http://ntfy.sh/s31-test\","
        "\"mqtt_enabled\":true,\"mqtt_host\":\"192.168.1.20\",\"mqtt_port\":1883,"
        "\"schedules\":\"1,06:30,127,0;1,07:00,127,1;0,00:00,127,1;0,00:00,127,0\"}";
    h.storage.writeTextAtomic("config", cfg_json, std::strlen(cfg_json));
    h.platform.setUtcEpoch(1764192000ULL);
    h.platform.setLocalTimeParts(6, 29, 4, 20261126);

    AppController app(h.ctx);
    app.begin();
    TEST_ASSERT_TRUE(h.actuator.getState());

    // 1. Local daily schedule fires OFF at 06:30 once, then ON at 07:00
    h.platform.setLocalTimeParts(6, 30, 4, 20261126);
    app.tick();
    TEST_ASSERT_FALSE(h.actuator.getState());
    h.platform.setLocalTimeParts(7, 0, 4, 20261126);
    app.tick();
    TEST_ASSERT_TRUE(h.actuator.getState());

    // 2. Local countdown timer: turn ON for 1 minute -> turns OFF after 60s
    char resp[128] = {};
    const char* body = "{\"action\":\"timer_on\",\"minutes\":1}";
    TEST_ASSERT_TRUE(app.handlePostRelay(body, std::strlen(body), resp, sizeof(resp)));
    TEST_ASSERT_TRUE(h.actuator.getState());
    h.platform.advanceMs(60000);
    app.tick();
    TEST_ASSERT_FALSE(h.actuator.getState());

    // 3. MQTT incoming ON command & state publication
    h.network.injectMqttCommand("ON");
    TEST_ASSERT_TRUE(h.actuator.getState());
    app.tick();
    TEST_ASSERT_TRUE(!h.network.mqtt_publishes.empty());
    TEST_ASSERT_NOT_NULL(std::strstr(h.network.mqtt_publishes.back().c_str(), "\"relay_on\":true"));

    // 4. Standalone direct alert (no backend_url!) pushes directly to ntfy URL
    h.network.clearRecordedRequests();
    const char* ta = "{\"action\":\"test_alert\"}";
    TEST_ASSERT_TRUE(app.handlePostRelay(ta, std::strlen(ta), resp, sizeof(resp)));
    app.tick();
    TEST_ASSERT_EQUAL_UINT32(1, h.network.requests.size());
    TEST_ASSERT_EQUAL_STRING("http://ntfy.sh/s31-test", h.network.requests[0].url.c_str());
}

void test_cse7766_power_coef_lock_cf_jump_and_timeout_zeroing() {
    MockCse7766Transport uart;
    MeterCse7766 meter(uart);
    meter.begin();

    uint8_t frame[24];
    PowerSample s{};

    // Frame 1: Valid active pump frame (~400 W), locks power_coef = 5100000
    buildCse7766Frame(frame, 0x55, 1600000, 13400, 100000, 29000, 5100000, 12750, 0x70, 10);
    uart.pushBytes(frame, 24);
    meter.poll(100);
    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_TRUE(s.valid);
    TEST_ASSERT_TRUE(s.active_power_w > 100.0f);

    // Frame 2: Glitch where power_coef jumps >10% (7000000 vs locked 5100000) despite valid checksum
    buildCse7766Frame(frame, 0x55, 1600000, 13400, 100000, 29000, 7000000, 12750, 0x70, 11);
    uart.pushBytes(frame, 24);
    meter.poll(120);
    TEST_ASSERT_FALSE(meter.readSample(s));
    TEST_ASSERT_FALSE(s.valid);

    // Frame 3: Massive CF delta jump (+30000 pulses in 10ms) must be rejected by physical energy ceiling
    buildCse7766Frame(frame, 0x55, 1600000, 13400, 100000, 29000, 5100000, 12750, 0x70, 30010);
    uart.pushBytes(frame, 24);
    meter.poll(130);
    TEST_ASSERT_TRUE(meter.readSample(s));
    TEST_ASSERT_EQUAL_UINT64(0ULL, s.delta_uwh);
    TEST_ASSERT_GREATER_THAN_UINT32(0u, meter.rejectedCfJumpCount());

    // Comm timeout > kCommTimeoutMs (3000 ms) zeros stale voltage/current/power and marks invalid
    meter.poll(3500);
    TEST_ASSERT_FALSE(meter.latestSample().valid);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, meter.latestSample().voltage_v);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 0.0f, meter.latestSample().active_power_w);
}

void test_config_zero_copy_roundtrip_and_limits() {
    DeviceConfig cfg{};
    char err[96] = {};

    // Reject invalid device_id (spaces / symbols)
    char bad_id[] = "{\"device_id\":\"bad id!\"}";
    TEST_ASSERT_FALSE(codec::applyConfigJsonMutable(bad_id, std::strlen(bad_id), cfg, err, sizeof(err)));

    // Reject unsafe max_amps > 15A S31 limit
    char bad_amps[] = "{\"max_amps\":18.5}";
    TEST_ASSERT_FALSE(codec::applyConfigJsonMutable(bad_amps, std::strlen(bad_amps), cfg, err, sizeof(err)));

    // Valid full config serialized and parsed back identically
    copyStr(cfg.device_id, sizeof(cfg.device_id), "s31-well-01");
    copyStr(cfg.device_name, sizeof(cfg.device_name), "Well \"Main\" Pump");
    cfg.max_amps = 13.5f;
    cfg.mqtt_enabled = true;
    copyStr(cfg.mqtt_host, sizeof(cfg.mqtt_host), "192.168.1.50");
    cfg.schedules[0].enabled = true;
    cfg.schedules[0].hour = 6;
    cfg.schedules[0].minute = 45;
    cfg.schedules[0].days_mask = 0x7Fu;
    cfg.schedules[0].action_on = false;

    char json_buf[2048] = {};
    const size_t n = codec::serializeConfigJson(cfg, false, json_buf, sizeof(json_buf));
    TEST_ASSERT_GREATER_THAN(100u, n);

    DeviceConfig restored{};
    TEST_ASSERT_TRUE(codec::applyConfigJsonMutable(json_buf, n, restored, err, sizeof(err)));
    TEST_ASSERT_EQUAL_STRING("s31-well-01", restored.device_id);
    TEST_ASSERT_EQUAL_STRING("Well \"Main\" Pump", restored.device_name);
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 13.5f, restored.max_amps);
    TEST_ASSERT_TRUE(restored.mqtt_enabled);
    TEST_ASSERT_TRUE(restored.schedules[0].enabled);
    TEST_ASSERT_EQUAL_UINT8(6, restored.schedules[0].hour);
    TEST_ASSERT_EQUAL_UINT8(45, restored.schedules[0].minute);
}

void test_lockout_persistence_safe_mode_and_backward_rollover() {
    NativeTestHarness h;
    const char* cfg_json =
        "{\"device_id\":\"s31-lock\",\"wifi_ssid\":\"Net\","
        "\"backend_url\":\"http://srv.local:3000\",\"api_key\":\"k1\","
        "\"max_run_minutes\":1.0,\"max_amps\":10.0,\"overcurrent_ms\":3000}";
    h.storage.writeTextAtomic("config", cfg_json, std::strlen(cfg_json));
    h.platform.setUtcEpoch(1764200000ULL);
    h.platform.setLocalDate(20261126, 202611, 20261123);

    {
        AppController app(h.ctx);
        app.begin();
        // Trigger immediate overcurrent lockout -> persists "lockout" key
        for (int i = 0; i < 6; ++i) {
            h.platform.advanceMs(1000);
            h.meter.pushSample(makeSample(230.0f, 12.5f, 2800.0f, 0, true));
            app.tick();
        }
        TEST_ASSERT_EQUAL(PumpState::LockoutOvercurrent, app.pumpState());
        TEST_ASSERT_FALSE(h.actuator.getState());
        TEST_ASSERT_TRUE(h.storage.exists("lockout"));
    }

    // Simulated reboot: new AppController must restore lockout and keep relay OFF!
    {
        h.actuator.setState(true);
        AppController app2(h.ctx);
        app2.begin();
        TEST_ASSERT_EQUAL(PumpState::LockoutOvercurrent, app2.pumpState());
        TEST_ASSERT_FALSE(h.actuator.getState());

        // Safe Mode command rejection check on another harness
        NativeTestHarness sm_h;
        sm_h.storage.writeTextAtomic("config", cfg_json, std::strlen(cfg_json));
        sm_h.platform.setResetReason(ResetReason::HardwareWatchdog);
        for (int i = 0; i < 3; ++i) {
            AppController boot_app(sm_h.ctx);
            boot_app.begin();
        }
        AppController safe_app(sm_h.ctx);
        safe_app.begin();
        TEST_ASSERT_TRUE(safe_app.isSafeMode());
        RemoteCommand cmd{};
        copyStr(cmd.id, sizeof(cmd.id), "c-safe");
        cmd.type = CommandType::RelayOn;
        char msg[128] = {};
        TEST_ASSERT_EQUAL(CommandStatus::Failed, safe_app.executeCommand(cmd, msg, sizeof(msg)));
        TEST_ASSERT_FALSE(sm_h.actuator.getState());
    }

    // EnergyMeter backward date jump must NOT wipe daily/weekly counters
    EnergyMeter em(h.platform, h.storage, h.logger);
    h.platform.setLocalDate(20261126, 202611, 20261123);
    em.begin();
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 50000000ULL, true), 1000);
    const uint64_t saved_daily = em.totals().daily_uwh;
    TEST_ASSERT_GREATER_THAN_UINT64(0ULL, saved_daily);
    h.platform.setLocalDate(20261125, 202611, 20261123);  // Backward NTP jump
    em.ingestSample(makeSample(120.0f, 5.0f, 600.0f, 1000000ULL, true), 2000);
    TEST_ASSERT_GREATER_OR_EQUAL_UINT64(saved_daily, em.totals().daily_uwh);
}

void test_session_logger_history_requeue_and_ack_snapshot() {
    NativeTestHarness h;
    const char* cfg_json =
        "{\"device_id\":\"s31-hist\",\"wifi_ssid\":\"Net\","
        "\"backend_url\":\"http://old.local:3000\",\"api_key\":\"old-key\"}";
    h.storage.writeTextAtomic("config", cfg_json, std::strlen(cfg_json));
    h.network.setConnected(true);
    h.platform.setUtcEpoch(1764200100ULL);

    AppController app(h.ctx);
    app.begin();

    // Queue & verify ACK snapshot when UpdateConfig migrates backend URL/key
    h.network.queueHttpResponse(
        200,
        "{\"ok\":true,\"commands\":[{\"id\":\"mig-1\",\"type\":\"UPDATE_CONFIG\","
        "\"payload\":{\"backend_url\":\"http://new.local:3000\",\"api_key\":\"new-key\"}}]}");
    h.network.queueHttpResponse(200, "{\"ok\":true}");

    h.platform.advanceMs(5000);
    app.tick();

    TEST_ASSERT_EQUAL_STRING("http://new.local:3000", app.config().backend_url);
    // ACK must still be delivered using old credentials snapshotted before UpdateConfig
    bool found_old_ack = false;
    for (const auto& r : h.network.requests) {
        if (r.url.find("old.local:3000/api/v1/commands/mig-1/ack") != std::string::npos &&
            r.bearer_token == "old-key") {
            found_old_ack = true;
        }
    }
    TEST_ASSERT_TRUE(found_old_ack);

    // Record a session, allow flush, then verify reboot + requeueRecentHistory re-emits it cleanly
    SessionRecord rec{};
    copyStr(rec.event_id, sizeof(rec.event_id), "ev-hist-1");
    rec.start_epoch = 1764200100ULL;
    rec.end_epoch = 1764200125ULL;
    rec.duration_sec = 25.0f;
    rec.energy_wh = 5.0f;
    rec.stop_reason = StopReason::Normal;
    app.onSessionCompleted(rec);

    h.network.clearRecordedRequests();
    h.network.queueHttpResponse(200, "{\"ok\":true}");
    h.platform.advanceMs(500);
    app.tick();
    TEST_ASSERT_EQUAL_UINT16(0, app.queuedSessionCount());

    // Simulate new backend pairing calling requeueRecentHistory on standalone SessionLogger
    SessionLogger sl(h.storage, h.logger);
    sl.begin();
    const uint16_t requeued = sl.requeueRecentHistory();
    TEST_ASSERT_GREATER_OR_EQUAL_UINT16(1, requeued);
    TEST_ASSERT_GREATER_OR_EQUAL_UINT16(1, sl.queuedCount());
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_cse7766_valid_frame_and_calibration);
    RUN_TEST(test_cse7766_cf_pulse_wraparound_65535_to_0);
    RUN_TEST(test_cse7766_checksum_resync_and_zero_load_f2);
    RUN_TEST(test_cse7766_suppresses_boot_zero_load_power_spike);
    RUN_TEST(test_cse7766_power_coef_lock_cf_jump_and_timeout_zeroing);
    RUN_TEST(test_energy_meter_64bit_accumulation_and_wear_protection);
    RUN_TEST(test_energy_weekly_yearly_rollover_and_history_stream);
    RUN_TEST(test_pump_debounce_hysteresis_and_normal_session);
    RUN_TEST(test_pump_ntp_midrun_backfill_and_jump_immunity);
    RUN_TEST(test_pump_auto_shutoff_max_runtime_and_lockout);
    RUN_TEST(test_pump_auto_cooldown_and_overcurrent_lockout);
    RUN_TEST(test_offline_session_queue_ring_eviction_and_flush);
    RUN_TEST(test_app_controller_telemetry_commands_and_ack);
    RUN_TEST(test_safe_mode_crash_loop_detection);
    RUN_TEST(test_logs_and_sessions_newest_first_after_reload);
    RUN_TEST(test_timer_schedules_direct_alert_and_mqtt);
    RUN_TEST(test_config_zero_copy_roundtrip_and_limits);
    RUN_TEST(test_lockout_persistence_safe_mode_and_backward_rollover);
    RUN_TEST(test_session_logger_history_requeue_and_ack_snapshot);
    return UNITY_END();
}
