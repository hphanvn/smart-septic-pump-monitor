// Plain-English translators and shared chart theme tokens for Light & Obsidian Dark modes.

export const CHART_TOOLTIP_STYLE = {
  backgroundColor: 'var(--surface-card)',
  borderColor: 'var(--surface-border)',
  borderRadius: '0.75rem',
  fontSize: '12px',
  color: 'var(--text-primary)',
  boxShadow: '0 12px 30px -10px rgba(0,0,0,0.45)',
};

export function friendlyPumpState(state: string): {
  label: string;
  headline: string;
  tone: 'emerald' | 'sky' | 'amber' | 'red' | 'zinc';
} {
  switch (state) {
    case 'RUNNING':
    case 'STOPPING_DEBOUNCE':
      return {
        label: 'Running Now',
        headline: 'Your pump is actively running right now.',
        tone: 'emerald',
      };
    case 'STARTING_DEBOUNCE':
      return {
        label: 'Starting Up',
        headline: 'Power detected — confirming pump startup.',
        tone: 'sky',
      };
    case 'LOCKOUT_AUTO_SHUTOFF':
      return {
        label: 'Safety Shutoff (Ran Too Long)',
        headline: 'Power was automatically cut off because the pump ran past its max-time safety limit.',
        tone: 'red',
      };
    case 'LOCKOUT_OVERCURRENT':
      return {
        label: 'Safety Shutoff (Overload)',
        headline: 'Power was automatically cut off because electrical current exceeded your safe amps limit.',
        tone: 'red',
      };
    case 'SAFE_MODE':
      return {
        label: 'Safe Recovery Mode',
        headline: 'Device paused pump control after repeated unexpected restarts to keep your home safe.',
        tone: 'amber',
      };
    case 'IDLE':
    default:
      return {
        label: 'Standing By',
        headline: 'Everything looks normal — outlet is ready and monitoring.',
        tone: 'zinc',
      };
  }
}

export function friendlyStopReason(reason: string): { label: string; color: string; pill: string } {
  switch (reason) {
    case 'NORMAL':
      return {
        label: 'Normal Cycle',
        color: '#10b981',
        pill: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      };
    case 'AUTO_SHUTOFF_MAX_TIME':
      return {
        label: 'Safety Cutoff (Max Time)',
        color: '#ef4444',
        pill: 'bg-red-500/15 text-red-700 dark:text-red-300',
      };
    case 'OVERCURRENT':
      return {
        label: 'Overload Protection',
        color: '#f97316',
        pill: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
      };
    case 'MANUAL_OFF':
      return {
        label: 'Turned Off Manually',
        color: '#71717a',
        pill: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300',
      };
    case 'POWER_LOSS':
      return {
        label: 'Power Outage',
        color: '#f59e0b',
        pill: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    default:
      return {
        label: reason,
        color: '#0ea5e9',
        pill: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      };
  }
}

export function friendlyCommandType(type: string): string {
  const map: Record<string, string> = {
    RELAY_ON: 'Turn Outlet ON',
    RELAY_OFF: 'Turn Outlet OFF',
    RESET_LOCKOUT: 'Reset Safety Shutoff',
    UPDATE_CONFIG: 'Update Device Settings',
    UPDATE_CALIBRATION: 'Update Meter Calibration',
    TRIGGER_OTA: 'Wireless Firmware Update',
    REBOOT: 'Clean Restart',
    SET_TIMER: 'Quick Countdown Timer',
  };
  return map[type] || type;
}

export function friendlyWifiQuality(rssi: number | null | undefined): {
  label: string;
  pct: number;
  tone: string;
  tip: string;
} {
  if (rssi == null || rssi >= 0) {
    return {
      label: 'No Signal',
      pct: 0,
      tone: 'text-zinc-400',
      tip: 'Wi-Fi signal strength has not been reported yet.',
    };
  }
  const pct = Math.max(0, Math.min(100, Math.round((rssi + 95) * 1.8)));
  if (rssi >= -60) {
    return {
      label: 'Excellent Wi-Fi',
      pct,
      tone: 'text-emerald-600 dark:text-emerald-400',
      tip: `Strong signal (${rssi} dBm). Ideal for reliable remote monitoring.`,
    };
  }
  if (rssi >= -72) {
    return {
      label: 'Good Wi-Fi',
      pct,
      tone: 'text-emerald-600 dark:text-emerald-400',
      tip: `Good, stable signal (${rssi} dBm). Plenty strong for normal operation.`,
    };
  }
  if (rssi >= -80) {
    return {
      label: 'Fair Wi-Fi',
      pct,
      tone: 'text-amber-600 dark:text-amber-400',
      tip: `Moderate signal (${rssi} dBm). Works, though a nearby Wi-Fi extender would add margin.`,
    };
  }
  return {
    label: 'Weak Wi-Fi',
    pct,
    tone: 'text-red-600 dark:text-red-400',
    tip: `Weak signal (${rssi} dBm). Consider moving the plug out from behind metal boxes or adding a 2.4 GHz extender.`,
  };
}

export function friendlyAlertType(type: string): string {
  const map: Record<string, string> = {
    AUTO_SHUTOFF_MAX_TIME: 'Safety Shutoff — Pump Ran Too Long',
    OVERCURRENT: 'Safety Shutoff — Electrical Overload',
    DRY_RUN: 'Dry-Run Warning (Low Load)',
    SAFE_MODE: 'Device Entered Safe Recovery Mode',
    BOOT_RECOVERY: 'Device Restarted Unexpectedly',
    DEVICE_OFFLINE: 'Plug Lost Connection',
    DEVICE_ONLINE: 'Plug Back Online',
    VOLTAGE_OUT_OF_RANGE: 'Wall Voltage Out of Safe Range',
    DAILY_BUDGET_EXCEEDED: 'Daily Energy Budget Reached',
    CYCLE_ANOMALY: 'Frequent Short-Cycling Detected',
    PUMP_INACTIVITY: 'Pump Has Not Run Recently',
    MOTOR_WEAR_DRIFT: 'Motor Power/Current Drift Warning',
    MAINTENANCE_DUE: 'Scheduled Maintenance Reminder',
  };
  return map[type] || type;
}
