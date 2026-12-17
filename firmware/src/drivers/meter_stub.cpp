#include "meter_stub.h"

namespace spm {

bool MeterStub::begin() {
    last_poll_ms_ = 0;
    pending_uwh_ = 0;
    frac_uwh_ = 0.0;
    has_sample_ = false;
    latest_ = PowerSample{};
    return true;
}

void MeterStub::setCalibration(const CalibrationData& cal) {
    if (cal.isValid()) {
        cal_ = cal;
    }
}

void MeterStub::setSimulatedLoad(float voltage_v, float current_a, float power_w) {
    sim_v_ = voltage_v;
    sim_a_ = current_a;
    sim_w_ = power_w;
}

void MeterStub::poll(uint32_t now_ms) {
    if (last_poll_ms_ == 0) {
        last_poll_ms_ = now_ms;
        return;
    }
    const uint32_t dt_ms = static_cast<uint32_t>(now_ms - last_poll_ms_);
    if (dt_ms < 500u) {
        return;
    }
    last_poll_ms_ = now_ms;

    PowerSample s{};
    s.voltage_v = sim_v_ * cal_.voltage_cal;
    s.current_a = sim_a_ * cal_.current_cal;
    s.active_power_w = sim_w_ * cal_.power_cal;
    s.apparent_power_va = s.voltage_v * s.current_a;
    s.power_factor = (s.apparent_power_va > 0.05f)
                         ? (s.active_power_w / s.apparent_power_va)
                         : 0.0f;
    if (s.power_factor > 1.0f) s.power_factor = 1.0f;
    s.sample_ms = now_ms;
    s.valid = true;

    frac_uwh_ += (static_cast<double>(s.active_power_w) * static_cast<double>(dt_ms)) / 3.6;
    const uint64_t whole = static_cast<uint64_t>(frac_uwh_);
    if (whole > 0) {
        pending_uwh_ += whole;
        frac_uwh_ -= static_cast<double>(whole);
    }

    latest_ = s;
    has_sample_ = true;
}

bool MeterStub::readSample(PowerSample& out_sample) {
    if (!has_sample_) {
        return false;
    }
    out_sample = latest_;
    out_sample.delta_uwh = pending_uwh_;
    pending_uwh_ = 0;
    has_sample_ = false;
    return true;
}

}  // namespace spm
