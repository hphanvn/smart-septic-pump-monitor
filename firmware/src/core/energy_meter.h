#pragma once

// 100% Portable C++17 Unlimited-Time Energy Accumulator (64-bit uint64_t uWh)
// - Zero float precision drift or 32-bit overflow across decades of runtime
// - Local midnight daily, Monday weekly, monthly, and yearly rollovers via IPlatform
// - Persistent 400-day daily energy ledger in IStorage queue ("energy_daily") for on-device charts
// - Flash-wear-safe atomic persistence ONLY on cycle stop, 30-min dirty interval, rollover, or reboot

#include <cstddef>
#include <cstdint>

#include "../hal/i_logger.h"
#include "../hal/i_network.h"
#include "../hal/i_platform.h"
#include "../hal/i_storage.h"
#include "types.h"

namespace spm {

class EnergyMeter {
public:
    static constexpr const char* kStorageKey = "energy";
    static constexpr const char* kDailyHistoryQueue = "energy_daily";
    static constexpr uint16_t kMaxDailyHistoryDays = 400;

    EnergyMeter(IPlatform& platform, IStorage& storage, ILogger& logger);

    // Load persisted 64-bit energy totals and initialize daily ledger queue.
    bool begin();

    // Ingest incremental energy from a PowerSample (valid sample.delta_uwh).
    // Performs local day/week/month/year rollover check if wall-clock time is synced.
    void ingestSample(const PowerSample& sample, uint32_t now_ms);

    // Periodic tick for 30-minute wear-safe persistence during continuous operation.
    void tick(uint32_t now_ms);

    // Call when a pump cycle finishes: updates cycle count + runtime and persists atomically.
    void onPumpCycleCompleted(uint32_t duration_sec, uint32_t now_ms);

    // Force immediate atomic persistence (call before clean reboot or OTA flash).
    bool persistNow(uint32_t now_ms);

    // Stream full daily energy history (today + up to 400 completed days) as JSON chunks (zero extra RAM).
    void streamEnergyHistory(HttpChunkWriter writer, void* ctx);

    // Reset daily/all totals if requested administratively.
    void resetDaily();
    void resetAll();

    const EnergyTotals& totals() const { return totals_; }
    bool isDirty() const { return dirty_; }
    uint32_t persistCount() const { return persist_count_; }

private:
    void checkCalendarRollover();
    void archiveCompletedDay(uint32_t yyyymmdd, uint64_t daily_uwh, uint32_t runtime_sec, uint32_t cycles);

    IPlatform& platform_;
    IStorage& storage_;
    ILogger& logger_;

    EnergyTotals totals_{};
    bool dirty_ = false;
    uint32_t last_persist_ms_ = 0;
    uint32_t persist_count_ = 0;
};

}  // namespace spm
