#include "energy_meter.h"

#include <cstdio>
#include <cstring>

#include "scratch_buffers.h"

namespace spm {

namespace {
constexpr const char* kTag = "NRG";
}  // namespace

EnergyMeter::EnergyMeter(IPlatform& platform, IStorage& storage, ILogger& logger)
    : platform_(platform), storage_(storage), logger_(logger) {}

bool EnergyMeter::begin() {
    last_persist_ms_ = platform_.millis();
    dirty_ = false;
    storage_.queueInit(kDailyHistoryQueue, kMaxDailyHistoryDays);

    char* buf = scratch::ioBuf();
    size_t len = 0;
    if (!storage_.readText(kStorageKey, buf, scratch::kIoBufSize, &len)) {
        SPM_LOGI(&logger_, kTag, "No persisted energy totals; starting at 0");
        totals_ = EnergyTotals{};
        return false;
    }

    auto& doc = scratch::jsonDoc();
    if (deserializeJson(doc, buf, len)) {
        SPM_LOGW(&logger_, kTag, "Energy JSON parse failed; starting clean");
        totals_ = EnergyTotals{};
        return false;
    }

    totals_.lifetime_uwh = doc["lifetime_uwh"] | 0ULL;
    totals_.daily_uwh = doc["daily_uwh"] | 0ULL;
    totals_.weekly_uwh = doc["weekly_uwh"] | totals_.daily_uwh;
    totals_.monthly_uwh = doc["monthly_uwh"] | 0ULL;
    totals_.yearly_uwh = doc["yearly_uwh"] | totals_.monthly_uwh;
    totals_.total_runtime_sec = doc["total_runtime_sec"] | 0ULL;
    totals_.total_cycles = doc["total_cycles"] | 0u;
    totals_.daily_runtime_sec = doc["daily_runtime_sec"] | 0u;
    totals_.daily_cycles = doc["daily_cycles"] | 0u;
    totals_.last_daily_key = doc["last_daily_key"] | 0u;
    totals_.last_weekly_key = doc["last_weekly_key"] | 0u;
    totals_.last_monthly_key = doc["last_monthly_key"] | 0u;
    totals_.last_yearly_key = doc["last_yearly_key"] | 0u;

    SPM_LOGI(&logger_, kTag, "Loaded energy totals: lifetime=%.4f kWh cycles=%lu hist_days=%u",
             totals_.lifetimeKwh(),
             static_cast<unsigned long>(totals_.total_cycles),
             static_cast<unsigned>(storage_.queueCount(kDailyHistoryQueue)));
    return true;
}

void EnergyMeter::archiveCompletedDay(uint32_t yyyymmdd,
                                      uint64_t daily_uwh,
                                      uint32_t runtime_sec,
                                      uint32_t cycles) {
    if (yyyymmdd < 20200101u) {
        return;
    }
    // Compact single-line JSON (~48 B): {"d":20261126,"wh":125.43,"r":184,"c":10}
    char rec[96];
    const double wh = static_cast<double>(daily_uwh) / 1.0e6;
    const int n = std::snprintf(rec, sizeof(rec),
                                "{\"d\":%lu,\"wh\":%.3f,\"r\":%lu,\"c\":%lu}",
                                static_cast<unsigned long>(yyyymmdd),
                                wh,
                                static_cast<unsigned long>(runtime_sec),
                                static_cast<unsigned long>(cycles));
    if (n > 0) {
        const size_t wlen = (static_cast<size_t>(n) < sizeof(rec))
                                ? static_cast<size_t>(n)
                                : (sizeof(rec) - 1u);
        storage_.queuePush(kDailyHistoryQueue, rec, wlen);
    }
}

void EnergyMeter::checkCalendarRollover() {
    uint32_t yyyymmdd = 0;
    uint32_t yyyymm = 0;
    if (!platform_.getLocalDateKeys(yyyymmdd, yyyymm)) {
        return;
    }
    const uint32_t week_key = platform_.getLocalWeekKey();
    const uint32_t year_key = yyyymmdd / 10000u;

    bool rolled_day = false;
    if (totals_.last_daily_key == 0 || yyyymmdd < totals_.last_daily_key) {
        // Initial sync or clock/timezone step backward: update anchor without archiving/zeroing.
        if (totals_.last_daily_key != yyyymmdd) {
            totals_.last_daily_key = yyyymmdd;
            dirty_ = true;
        }
    } else if (yyyymmdd > totals_.last_daily_key) {
        SPM_LOGI(&logger_, kTag, "Daily energy rollover (%lu -> %lu, prev=%.4f kWh, cycles=%lu)",
                 static_cast<unsigned long>(totals_.last_daily_key),
                 static_cast<unsigned long>(yyyymmdd),
                 totals_.dailyKwh(),
                 static_cast<unsigned long>(totals_.daily_cycles));
        archiveCompletedDay(totals_.last_daily_key,
                            totals_.daily_uwh,
                            totals_.daily_runtime_sec,
                            totals_.daily_cycles);
        totals_.daily_uwh = 0;
        totals_.daily_runtime_sec = 0;
        totals_.daily_cycles = 0;
        totals_.last_daily_key = yyyymmdd;
        dirty_ = true;
        rolled_day = true;
    }

    if (week_key > 0) {
        if (totals_.last_weekly_key == 0 || week_key < totals_.last_weekly_key) {
            if (totals_.last_weekly_key != week_key) {
                totals_.last_weekly_key = week_key;
                dirty_ = true;
            }
        } else if (week_key > totals_.last_weekly_key) {
            SPM_LOGI(&logger_, kTag, "Weekly energy rollover (%lu -> %lu, prev=%.4f kWh)",
                     static_cast<unsigned long>(totals_.last_weekly_key),
                     static_cast<unsigned long>(week_key),
                     totals_.weeklyKwh());
            totals_.weekly_uwh = 0;
            totals_.last_weekly_key = week_key;
            dirty_ = true;
        }
    }

    if (totals_.last_monthly_key == 0 || yyyymm < totals_.last_monthly_key) {
        if (totals_.last_monthly_key != yyyymm) {
            totals_.last_monthly_key = yyyymm;
            dirty_ = true;
        }
    } else if (yyyymm > totals_.last_monthly_key) {
        SPM_LOGI(&logger_, kTag, "Monthly energy rollover (%lu -> %lu, prev=%.4f kWh)",
                 static_cast<unsigned long>(totals_.last_monthly_key),
                 static_cast<unsigned long>(yyyymm),
                 totals_.monthlyKwh());
        totals_.monthly_uwh = 0;
        totals_.last_monthly_key = yyyymm;
        dirty_ = true;
    }

    if (year_key >= 2020u) {
        if (totals_.last_yearly_key == 0 || year_key < totals_.last_yearly_key) {
            if (totals_.last_yearly_key != year_key) {
                totals_.last_yearly_key = year_key;
                dirty_ = true;
            }
        } else if (year_key > totals_.last_yearly_key) {
            SPM_LOGI(&logger_, kTag, "Yearly energy rollover (%lu -> %lu, prev=%.4f kWh)",
                     static_cast<unsigned long>(totals_.last_yearly_key),
                     static_cast<unsigned long>(year_key),
                     totals_.yearlyKwh());
            totals_.yearly_uwh = 0;
            totals_.last_yearly_key = year_key;
            dirty_ = true;
        }
    }

    if (rolled_day) {
        persistNow(platform_.millis());
    }
}

void EnergyMeter::ingestSample(const PowerSample& sample, uint32_t /*now_ms*/) {
    checkCalendarRollover();
    if (!sample.valid || sample.delta_uwh == 0) {
        return;
    }
    totals_.lifetime_uwh += sample.delta_uwh;
    totals_.daily_uwh += sample.delta_uwh;
    totals_.weekly_uwh += sample.delta_uwh;
    totals_.monthly_uwh += sample.delta_uwh;
    totals_.yearly_uwh += sample.delta_uwh;
    dirty_ = true;
}

void EnergyMeter::tick(uint32_t now_ms) {
    checkCalendarRollover();
    if (!dirty_) {
        return;
    }
    const uint32_t interval_ms = defaults::kEnergyPersistIntervalSec * 1000u;
    if (static_cast<uint32_t>(now_ms - last_persist_ms_) >= interval_ms) {
        persistNow(now_ms);
    }
}

void EnergyMeter::onPumpCycleCompleted(uint32_t duration_sec, uint32_t now_ms) {
    checkCalendarRollover();
    totals_.total_runtime_sec += duration_sec;
    ++totals_.total_cycles;
    totals_.daily_runtime_sec += duration_sec;
    ++totals_.daily_cycles;
    dirty_ = true;
    persistNow(now_ms);
}

bool EnergyMeter::persistNow(uint32_t now_ms) {
    auto& doc = scratch::jsonDoc();
    doc["lifetime_uwh"] = totals_.lifetime_uwh;
    doc["daily_uwh"] = totals_.daily_uwh;
    doc["weekly_uwh"] = totals_.weekly_uwh;
    doc["monthly_uwh"] = totals_.monthly_uwh;
    doc["yearly_uwh"] = totals_.yearly_uwh;
    doc["total_runtime_sec"] = totals_.total_runtime_sec;
    doc["total_cycles"] = totals_.total_cycles;
    doc["daily_runtime_sec"] = totals_.daily_runtime_sec;
    doc["daily_cycles"] = totals_.daily_cycles;
    doc["last_daily_key"] = totals_.last_daily_key;
    doc["last_weekly_key"] = totals_.last_weekly_key;
    doc["last_monthly_key"] = totals_.last_monthly_key;
    doc["last_yearly_key"] = totals_.last_yearly_key;

    char* buf = scratch::ioBuf();
    const size_t len = serializeJson(doc, buf, scratch::kIoBufSize);
    if (len == 0) {
        return false;
    }

    const bool ok = storage_.writeTextAtomic(kStorageKey, buf, len);
    if (ok) {
        dirty_ = false;
        last_persist_ms_ = now_ms;
        ++persist_count_;
    } else {
        SPM_LOGE(&logger_, kTag, "Failed atomic persist of energy totals");
    }
    return ok;
}

void EnergyMeter::streamEnergyHistory(HttpChunkWriter writer, void* ctx) {
    if (writer == nullptr) {
        return;
    }
    uint32_t today_key = totals_.last_daily_key;
    uint32_t yyyymm = 0;
    if (platform_.getLocalDateKeys(today_key, yyyymm)) {
        // today_key refreshed to current local YYYYMMDD
    }

    char hdr[320];
    const double today_wh = static_cast<double>(totals_.daily_uwh) / 1.0e6;
    const int n = std::snprintf(
        hdr, sizeof(hdr),
        "{\"today\":{\"d\":%lu,\"wh\":%.3f,\"r\":%lu,\"c\":%lu},"
        "\"totals\":{\"daily_kwh\":%.6f,\"weekly_kwh\":%.6f,\"monthly_kwh\":%.6f,"
        "\"yearly_kwh\":%.6f,\"lifetime_kwh\":%.6f,"
        "\"total_runtime_sec\":%llu,\"total_cycles\":%lu},\"days\":[",
        static_cast<unsigned long>(today_key),
        today_wh,
        static_cast<unsigned long>(totals_.daily_runtime_sec),
        static_cast<unsigned long>(totals_.daily_cycles),
        totals_.dailyKwh(),
        totals_.weeklyKwh(),
        totals_.monthlyKwh(),
        totals_.yearlyKwh(),
        totals_.lifetimeKwh(),
        static_cast<unsigned long long>(totals_.total_runtime_sec),
        static_cast<unsigned long>(totals_.total_cycles));
    if (n > 0) {
        const size_t wlen = (static_cast<size_t>(n) < sizeof(hdr))
                                ? static_cast<size_t>(n)
                                : (sizeof(hdr) - 1u);
        writer(hdr, wlen, ctx);
    }

    struct StreamCtx {
        HttpChunkWriter writer;
        void* user_ctx;
        bool first;
    } sctx{writer, ctx, true};

    storage_.queueReadRecent(
        kDailyHistoryQueue,
        kMaxDailyHistoryDays,
        [](const char* rec, size_t len, void* raw) {
            auto* s = static_cast<StreamCtx*>(raw);
            if (!rec || len == 0) return;
            if (!s->first) {
                s->writer(",", 1, s->user_ctx);
            }
            s->writer(rec, len, s->user_ctx);
            s->first = false;
        },
        &sctx);

    writer("]}", 2, ctx);
}

void EnergyMeter::resetDaily() {
    totals_.daily_uwh = 0;
    totals_.daily_runtime_sec = 0;
    totals_.daily_cycles = 0;
    dirty_ = true;
}

void EnergyMeter::resetAll() {
    totals_ = EnergyTotals{};
    dirty_ = true;
}

}  // namespace spm
