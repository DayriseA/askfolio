// UTC time helpers, without zod so that the widget can use them without bundling the schemas
// (docs/08-widget.md §12 size budget). UTC everywhere: no local time zone is ever read.

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** The UTC day of an epoch-millisecond time, as `YYYY-MM-DD`. */
export function utcDayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** A time as UTC ISO 8601 without milliseconds: `YYYY-MM-DDTHH:MM:SSZ`. */
export function isoSeconds(at: Date | number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The next 00:00 UTC after `now`, in epoch milliseconds (when the day's budget starts again). */
export function nextUtcMidnight(now: number): number {
  return now - (now % DAY_MS) + DAY_MS;
}
