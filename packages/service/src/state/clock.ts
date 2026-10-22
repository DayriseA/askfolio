// The service clock (docs/05 §8.2): UTC epoch milliseconds, injectable so that tests drive the
// UTC windows, the session expiry and the budget day with a fake clock. Every state store call
// receives `now` from it, and the `day` arguments of `dailySalt` and `budgetState` derive from the
// same reading (`utcDayOf`), so the service, both store implementations and the tests share one
// clock. UTC everywhere: no local time zone is ever read.
import { utcDayOf } from "@askfolio/shared";
import { nextUtcMidnight, retryAfterSeconds } from "@askfolio/state";

/** Current time in UTC epoch milliseconds. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();

/** The UTC day of `now`, `YYYY-MM-DD`. */
export function utcDay(now: number): string {
  return utcDayOf(now);
}

/** Whole seconds since the epoch at `now` (token `iat` and `exp`). */
export function epochSeconds(now: number): number {
  return Math.floor(now / 1000);
}

/** `Retry-After` until the next 00:00 UTC: whole seconds, rounded up, at least 1. */
export function secondsUntilUtcMidnight(now: number): number {
  return retryAfterSeconds(nextUtcMidnight(now), now);
}

export { nextUtcMidnight, retryAfterSeconds };
