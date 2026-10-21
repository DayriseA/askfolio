// UTC windows of the rate counters (docs/06 §4.4: fixed UTC hours and days) and `Retry-After`
// arithmetic (docs/03 §10). Pure: also used by the Convex functions (task 06).
import type { CounterWindow } from "@askfolio/shared";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Start of the UTC hour that contains `now`. */
export function hourStart(now: number): number {
  return now - (now % HOUR_MS);
}

/** Start of the UTC day that contains `now` (00:00 UTC). */
export function dayStart(now: number): number {
  return now - (now % DAY_MS);
}

/** `window_start` of a counter: the start of the UTC hour or day, `0` for `life`. */
export function windowStartOf(window: CounterWindow, now: number): number {
  switch (window) {
    case "hour":
      return hourStart(now);
    case "day":
      return dayStart(now);
    case "life":
      return 0;
  }
}

/** End of the hour or day window that contains `now`; `null` for `life` (it never ends). */
export function windowEndOf(window: CounterWindow, now: number): number | null {
  switch (window) {
    case "hour":
      return hourStart(now) + HOUR_MS;
    case "day":
      return dayStart(now) + DAY_MS;
    case "life":
      return null;
  }
}

/** The next 00:00 UTC after `now`, when the day's budget starts again (docs/05 §9.3). */
export function nextUtcMidnight(now: number): number {
  return dayStart(now) + DAY_MS;
}

/** Whole seconds from `now` until `until`, rounded up, at least 1 (`Retry-After`). */
export function retryAfterSeconds(until: number, now: number): number {
  return Math.max(1, Math.ceil((until - now) / 1000));
}
