export const IST_TIMEZONE = 'Asia/Kolkata';

let testClockOverride: Date | null = null;

/**
 * Allows unit tests to pin the clock deterministically without mutating env globally.
 */
export function setClockForTesting(date: Date | string | null) {
  if (date === null) {
    testClockOverride = null;
  } else {
    const parsed = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid test clock value: ${String(date)}`);
    }
    testClockOverride = parsed;
  }
}

/**
 * Returns the current time. Only honours TWIGGY_FIXED_CLOCK for tests and evals.
 */
export function getNow(): Date {
  if (testClockOverride) return new Date(testClockOverride.getTime());
  const fixed = process.env.TWIGGY_FIXED_CLOCK;
  if (fixed && fixed.trim().length > 0) {
    const parsed = new Date(fixed.trim());
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

/**
 * Converts a Date to minutes-since-midnight (0..1439) in Asia/Kolkata (IST, UTC+5:30).
 */
export function getIstMinutesSinceMidnight(date: Date): number {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return (hour % 24) * 60 + minute;
}

export function getIstHour(date: Date = getNow()): number {
  return Math.floor(getIstMinutesSinceMidnight(date) / 60);
}

function parseHm(value: string): number {
  const [hStr, mStr] = value.trim().split(':');
  const h = Number(hStr);
  const m = Number(mStr ?? '0');
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 24 || m < 0 || m > 59) {
    throw new Error(`Invalid time in open_hours: ${value}`);
  }
  return (h === 24 ? 0 : h) * 60 + m;
}

/**
 * Checks whether a restaurant is open right now in Asia/Kolkata time.
 * Supports same-day ranges (e.g. "10:00-23:00") and overnight ranges (e.g. "18:00-02:00").
 */
export function isWithinOpenHours(openHours: string, now: Date = getNow()): boolean {
  const parts = openHours.split('-');
  if (parts.length !== 2) return false;
  const start = parseHm(parts[0]);
  const end = parseHm(parts[1]);
  const cur = getIstMinutesSinceMidnight(now);

  if (start === end) {
    return true; // 24-hour range
  }
  if (start < end) {
    // Same-day window, e.g. 10:00-23:00
    return cur >= start && cur < end;
  }
  // Overnight window, e.g. 18:00-02:00
  return cur >= start || cur < end;
}

export function getRestaurantOpenStatus(
  isOpenFlag: boolean,
  openHours: string,
  now: Date = getNow()
): { open: boolean; reason?: string } {
  if (!isOpenFlag) {
    return {
      open: false,
      reason: 'Restaurant is marked closed by the operator.',
    };
  }
  if (!isWithinOpenHours(openHours, now)) {
    return {
      open: false,
      reason: `Restaurant is currently outside open hours (${openHours} IST).`,
    };
  }
  return { open: true };
}

export function formatIstTime(date: Date = getNow()): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}
