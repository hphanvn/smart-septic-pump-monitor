#include "meter_cse7766.h"

#include <cmath>
#include <cstring>

namespace spm {

MeterCse7766::MeterCse7766(ICse7766Transport& transport) : transport_(transport) {}

bool MeterCse7766::begin() {
    rx_pos_ = 0;
    pending_delta_uwh_ = 0;
    frac_uwh_ = 0.0;
    has_unread_sample_ = false;
    has_prev_cf_ = false;
    prev_cf_ = 0;
    last_cf_change_ms_ = 0;
    last_valid_frame_ms_ = 0;
    last_sample_ms_ = 0;
    last_timeout_emit_ms_ = 0;
    locked_power_coef_ = 0;
    candidate_power_coef_ = 0;
    candidate_coef_hits_ = 0;
    rejected_cf_jumps_ = 0;
    latest_ = PowerSample{};
    return transport_.begin(kDefaultBaud);
}

void MeterCse7766::setCalibration(const CalibrationData& cal) {
    if (cal.isValid()) {
        cal_ = cal;
    }
}

bool MeterCse7766::isValidHeader0(uint8_t b) {
    return b == 0x55 || b == 0xAA || (b & 0xF0u) == 0xF0u;
}

uint32_t MeterCse7766::readU24Be(const uint8_t* p) {
    return (static_cast<uint32_t>(p[0]) << 16) |
           (static_cast<uint32_t>(p[1]) << 8) |
           static_cast<uint32_t>(p[2]);
}

uint16_t MeterCse7766::readU16Be(const uint8_t* p) {
    return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}

void MeterCse7766::poll(uint32_t now_ms) {
    // Drain bounded number of bytes per loop tick to guarantee non-blocking behavior.
    int budget = 96;
    while (budget-- > 0 && transport_.available() > 0) {
        int b = transport_.readByte();
        if (b < 0) {
            break;
        }
        feedByte(static_cast<uint8_t>(b & 0xFF), now_ms);
    }

    // Detect communication silence from CSE7766: zero stale live telemetry and re-seed CF counter.
    if (last_valid_frame_ms_ == 0) {
        last_valid_frame_ms_ = now_ms;
    } else if (static_cast<uint32_t>(now_ms - last_valid_frame_ms_) >= kCommTimeoutMs) {
        if (static_cast<uint32_t>(now_ms - last_timeout_emit_ms_) >= 1000u) {
            last_timeout_emit_ms_ = now_ms;
            latest_.valid = false;
            latest_.faults = kMeterFaultCommTimeout;
            latest_.voltage_v = 0.0f;
            latest_.current_a = 0.0f;
            latest_.active_power_w = 0.0f;
            latest_.apparent_power_va = 0.0f;
            latest_.power_factor = 0.0f;
            latest_.sample_ms = now_ms;
            latest_.delta_uwh = 0;
            has_prev_cf_ = false;
            has_unread_sample_ = true;
        }
    }
}

void MeterCse7766::feedByte(uint8_t byte, uint32_t now_ms) {
    if (rx_pos_ == 0) {
        if (!isValidHeader0(byte)) {
            return;
        }
        rx_buf_[rx_pos_++] = byte;
        return;
    }

    if (rx_pos_ == 1) {
        if (byte == 0x5A) {
            rx_buf_[rx_pos_++] = byte;
        } else if (isValidHeader0(byte)) {
            // Re-anchor header0 if consecutive header bytes appear.
            rx_buf_[0] = byte;
            rx_pos_ = 1;
        } else {
            rx_pos_ = 0;
        }
        return;
    }

    rx_buf_[rx_pos_++] = byte;
    if (rx_pos_ < kFrameSize) {
        return;
    }

    // Verify checksum: low 8 bits of sum(rx_buf_[2..22]) == rx_buf_[23]
    uint8_t sum = 0;
    for (size_t i = 2; i <= 22; ++i) {
        sum = static_cast<uint8_t>(sum + rx_buf_[i]);
    }

    if (sum != rx_buf_[23]) {
        ++checksum_errors_;
        latest_.faults |= kMeterFaultChecksumError;
        resyncBuffer();
        return;
    }

    processFrame(rx_buf_, now_ms);
    rx_pos_ = 0;
}

void MeterCse7766::resyncBuffer() {
    // Search rx_buf_[1..kFrameSize-1] for the next candidate header sequence.
    for (size_t i = 1; i < kFrameSize; ++i) {
        if (isValidHeader0(rx_buf_[i])) {
            if (i + 1 < kFrameSize) {
                if (rx_buf_[i + 1] != 0x5A) {
                    continue;
                }
            }
            const size_t remaining = kFrameSize - i;
            std::memmove(rx_buf_, rx_buf_ + i, remaining);
            rx_pos_ = remaining;
            return;
        }
    }
    rx_pos_ = 0;
}

void MeterCse7766::updatePowerCoefLock(uint32_t power_coef) {
    if (locked_power_coef_ > 0 || power_coef <= 1000u) {
        return;
    }
    if (candidate_power_coef_ == 0) {
        candidate_power_coef_ = power_coef;
        candidate_coef_hits_ = 1;
        return;
    }
    const uint32_t diff = (power_coef > candidate_power_coef_)
                              ? (power_coef - candidate_power_coef_)
                              : (candidate_power_coef_ - power_coef);
    if (diff * 20u <= candidate_power_coef_) {
        if (++candidate_coef_hits_ >= 3u) {
            locked_power_coef_ = candidate_power_coef_;
        }
    } else {
        candidate_power_coef_ = power_coef;
        candidate_coef_hits_ = 1;
    }
}

void MeterCse7766::processFrame(const uint8_t* pkt, uint32_t now_ms) {
    const uint8_t header0 = pkt[0];
    const uint32_t voltage_coef = readU24Be(pkt + 2);
    const uint32_t voltage_cycle = readU24Be(pkt + 5);
    const uint32_t current_coef = readU24Be(pkt + 8);
    const uint32_t current_cycle = readU24Be(pkt + 11);
    const uint32_t power_coef = readU24Be(pkt + 14);
    const uint32_t power_cycle = readU24Be(pkt + 17);
    const uint8_t adj_flags = pkt[20];
    const uint16_t cf_pulses = readU16Be(pkt + 21);

    PowerSample s{};
    s.sample_ms = now_ms;
    s.faults = kMeterFaultNone;

    // 0xAA or abnormal bit 0 means chip internal calibration registers are corrupted/unavailable.
    if (header0 == 0xAA || ((header0 & 0xF0u) == 0xF0u && (header0 & 0x01u) != 0)) {
        s.valid = false;
        s.faults = static_cast<uint16_t>(kMeterFaultAbnormalPacket | kMeterFaultCalibrationInvalid);
        latest_ = s;
        has_prev_cf_ = false;
        has_unread_sample_ = true;
        last_valid_frame_ms_ = now_ms;
        return;
    }

    const bool abnormal = (header0 & 0xF0u) == 0xF0u;
    const bool v_overflow = abnormal && ((header0 & 0x08u) != 0);
    const bool c_overflow = abnormal && ((header0 & 0x04u) != 0);
    const bool p_overflow = abnormal && ((header0 & 0x02u) != 0);

    // Voltage
    if (v_overflow) {
        s.voltage_v = 0.0f;
        s.faults |= kMeterFaultVoltageInvalid;
    } else if ((adj_flags & 0x40u) != 0 && voltage_cycle > 0) {
        s.voltage_v = (static_cast<float>(voltage_coef) / static_cast<float>(voltage_cycle)) *
                      cal_.voltage_cal;
    } else {
        // Hold last voltage if update flag momentarily cleared.
        s.voltage_v = latest_.voltage_v;
    }

    // Active Power (p_overflow on S31 indicates zero / negligible load — valid 0 W reading)
    if (p_overflow) {
        s.active_power_w = 0.0f;
    } else if ((adj_flags & 0x10u) != 0 && power_cycle > 0) {
        s.active_power_w = (static_cast<float>(power_coef) / static_cast<float>(power_cycle)) *
                           cal_.power_cal;
    } else {
        s.active_power_w = 0.0f;
    }

    // Current (c_overflow or p_overflow with no load yields 0 A)
    if (c_overflow || (p_overflow && (adj_flags & 0x20u) == 0)) {
        s.current_a = 0.0f;
    } else if ((adj_flags & 0x20u) != 0 && current_cycle > 0) {
        s.current_a = (static_cast<float>(current_coef) / static_cast<float>(current_cycle)) *
                      cal_.current_cal;
    } else if (p_overflow) {
        s.current_a = 0.0f;
    } else {
        s.current_a = latest_.current_a;
    }

    // Apparent power & physics-based CSE7766 startup/no-load glitch suppression:
    // On real SONOFF S31 hardware, CSE7766 can emit a transient power_cycle spike (>1000 W)
    // right after boot while load current is still at no-load noise (~0.04-0.07 A / <10 VA).
    s.apparent_power_va = s.voltage_v * s.current_a;
    if (s.active_power_w > (s.apparent_power_va * 1.25f + 2.0f)) {
        if (s.current_a < 0.08f) {
            s.active_power_w = 0.0f;
        } else {
            s.active_power_w = s.apparent_power_va;
        }
    }

    // Suppress CSE7766 idle shunt noise (~0.04-0.07 A) when active power is zero.
    if (s.active_power_w == 0.0f && s.current_a < 0.08f) {
        s.current_a = 0.0f;
        s.apparent_power_va = 0.0f;
    }

    if (s.apparent_power_va > 0.05f && s.active_power_w > 0.0f) {
        float pf = s.active_power_w / s.apparent_power_va;
        if (pf > 1.0f) pf = 1.0f;
        if (pf < 0.0f) pf = 0.0f;
        s.power_factor = pf;
    } else {
        s.power_factor = 0.0f;
    }

    s.valid = !v_overflow;
    s.delta_uwh = 0;

    if (s.valid && power_coef > 0) {
        updatePowerCoefLock(power_coef);
    }

    const bool coef_plausible =
        (locked_power_coef_ == 0) ||
        (power_coef > 0 &&
         ((power_coef > locked_power_coef_ ? power_coef - locked_power_coef_
                                             : locked_power_coef_ - power_coef) *
              10u <=
          locked_power_coef_));

    // Incremental energy accumulation in micro-watt-hours (uWh) with glitch/reset protection:
    // 1 CF pulse = (power_coef / 3600.0) * power_cal uWh.
    double frame_uwh = 0.0;
    const uint32_t dt_ms = (last_sample_ms_ > 0)
                               ? static_cast<uint32_t>(now_ms - last_sample_ms_)
                               : 0u;

    if (!s.valid || !coef_plausible) {
        // Invalid voltage or corrupted power_coef frame: re-anchor CF only without adding energy.
        if (s.valid && !coef_plausible) {
            ++rejected_cf_jumps_;
        }
        has_prev_cf_ = false;
    } else if (!has_prev_cf_) {
        has_prev_cf_ = true;
        prev_cf_ = cf_pulses;
        last_cf_change_ms_ = now_ms;
    } else {
        const uint16_t delta_cf = static_cast<uint16_t>(cf_pulses - prev_cf_);
        const double single_pulse_uwh =
            (static_cast<double>(power_coef) * static_cast<double>(cal_.power_cal)) / 3600.0;

        if (p_overflow || s.active_power_w < 1.0f) {
            // Zero/negligible load: accept at most 1 trailing pulse and re-anchor any large CF reset/glitch.
            if (delta_cf > 1) {
                ++rejected_cf_jumps_;
            } else if (delta_cf == 1 && power_coef > 0) {
                frame_uwh = single_pulse_uwh;
                last_cf_change_ms_ = now_ms;
            }
            prev_cf_ = cf_pulses;
        } else if (delta_cf > 0 && power_coef > 0) {
            const double raw_uwh = static_cast<double>(delta_cf) * single_pulse_uwh;
            const uint32_t eff_dt = (dt_ms > 200u) ? dt_ms : 200u;
            const double max_uwh =
                ((static_cast<double>(s.active_power_w) * 1.5 + 50.0) *
                 static_cast<double>(eff_dt)) /
                    3.6 +
                (2.0 * single_pulse_uwh);

            if (raw_uwh <= max_uwh) {
                frame_uwh = raw_uwh;
                last_cf_change_ms_ = now_ms;
            } else {
                // Reject physically impossible CF pulse burst / UART glitch-recovery wrap.
                ++rejected_cf_jumps_;
            }
            prev_cf_ = cf_pulses;
        } else if (s.active_power_w > 10.0f &&
                   dt_ms > 0 &&
                   dt_ms < 10000u &&
                   (power_coef == 0 ||
                    static_cast<uint32_t>(now_ms - last_cf_change_ms_) >= kCfStuckFallbackMs)) {
            frame_uwh = (static_cast<double>(s.active_power_w) * static_cast<double>(dt_ms)) / 3.6;
        }
    }

    if (s.valid && frame_uwh > 0.0 && std::isfinite(frame_uwh)) {
        frac_uwh_ += frame_uwh;
        const uint64_t whole_uwh = static_cast<uint64_t>(frac_uwh_);
        if (whole_uwh > 0) {
            pending_delta_uwh_ += whole_uwh;
            frac_uwh_ -= static_cast<double>(whole_uwh);
        }
    }

    latest_ = s;
    has_unread_sample_ = true;
    last_valid_frame_ms_ = now_ms;
    last_sample_ms_ = now_ms;
    ++valid_frames_;
}

bool MeterCse7766::readSample(PowerSample& out_sample) {
    if (!has_unread_sample_) {
        return false;
    }
    out_sample = latest_;
    out_sample.delta_uwh = pending_delta_uwh_;
    pending_delta_uwh_ = 0;
    has_unread_sample_ = false;
    return true;
}

}  // namespace spm
