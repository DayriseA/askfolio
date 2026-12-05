// Daily budget and kill switch (docs/05 §9.2, §9.3). Pure: also used by the Convex functions.
import {
  BUDGET_NEAR_LIMIT_FRACTION,
  type BudgetLevel,
  type BudgetState,
  spendReaches,
  TURN_RESERVATION_USD,
} from "@askfolio/shared";
import type { DailySpendDoc } from "./records.js";

/** The `BudgetState` of `day` from its `daily_spend` row (none yet: nothing spent). */
export function budgetStateOf(day: string, row: DailySpendDoc | null): BudgetState {
  return { day, totalUsd: row?.total_usd ?? 0, exhausted: (row?.exhausted_at ?? null) !== null };
}

/**
 * Whether a day is closed (docs/05 §9.2, §9.3; task 63): the kill switch already tripped that day
 * (it stays tripped until 00:00 UTC), or a single turn alone can no longer be admitted:
 * `totalUsd + TURN_RESERVATION_USD >= budgetUsd` (which includes `totalUsd >= budgetUsd`). A
 * closed day refuses every admission with `budget_exhausted` until 00:00 UTC. The service's health
 * mirrors apply this rule to the last `BudgetState` they saw (zero spend when they saw none of the
 * day): health reports `exhausted` exactly when the day is closed, never because of the
 * reservations of other turns in flight.
 *
 * The comparison is `spendReaches` of `@askfolio/shared`, the only one on these paths: the binary
 * comparison of the code before task 63, or the micro-dollar amounts rounded against the visitor
 * (spend and reservation up, budget down). The reservation of one turn is the constant of
 * `@askfolio/shared`, not an argument, so the functions' argument shapes stay those of the image
 * before task 63.
 */
export function budgetStateCloses(state: BudgetState, budgetUsd: number): boolean {
  return state.exhausted || spendReaches(state.totalUsd, TURN_RESERVATION_USD, budgetUsd);
}

/**
 * Whether a day's budget state refuses new work: the day is closed (`budgetStateCloses`), or
 * `totalUsd + reservedUsd >= budgetUsd` (`spendReaches`). `reservedUsd` arrives as the service
 * computes it, `TURN_RESERVATION_USD` × turns: for a turn alone it is `TURN_RESERVATION_USD`
 * itself, so this check and the closing check are the same call, and a lone turn is never refused
 * by its own reservation without the day being closed. The second case alone, while one more turn
 * could still be admitted, is temporary: the reservations of other turns in flight make the sum
 * reach the budget, and their end can free it (task 63).
 */
export function budgetStateRefuses(
  state: BudgetState,
  budgetUsd: number,
  reservedUsd: number,
): boolean {
  return (
    budgetStateCloses(state, budgetUsd) || spendReaches(state.totalUsd, reservedUsd, budgetUsd)
  );
}

/**
 * The `budget` of a day for clients (docs/03 §2.2, §9, D31): `exhausted` when the day is closed
 * (`budgetStateCloses`, so exactly when health says `exhausted`), `near_limit` once the recorded
 * spend reaches `BUDGET_NEAR_LIMIT_FRACTION` of `budgetUsd` (compared by `spendReaches`, with no
 * reservation), `ok` otherwise. The service's health mirrors apply it with the budget in use: the
 * configured one, or the degraded allowance.
 */
export function clientBudgetOf(state: BudgetState, budgetUsd: number): BudgetLevel {
  if (budgetStateCloses(state, budgetUsd)) return "exhausted";
  return spendReaches(state.totalUsd, 0, budgetUsd * BUDGET_NEAR_LIMIT_FRACTION)
    ? "near_limit"
    : "ok";
}

/** `budgetStateCloses` on the `daily_spend` row of a day (none yet: nothing spent). */
export function budgetCloses(row: DailySpendDoc | null, budgetUsd: number): boolean {
  return budgetStateCloses(budgetStateOf(row?.day ?? "", row), budgetUsd);
}

/** `budgetStateRefuses` on the `daily_spend` row of a day (none yet: nothing spent). */
export function budgetRefuses(
  row: DailySpendDoc | null,
  budgetUsd: number,
  reservedUsd: number,
): boolean {
  return budgetStateRefuses(budgetStateOf(row?.day ?? "", row), budgetUsd, reservedUsd);
}

/** `daily_spend` of `day` after adding `costUsd` (a row is created on the first spend). */
export function addSpend(day: string, row: DailySpendDoc | null, costUsd: number): DailySpendDoc {
  return {
    day,
    total_usd: (row?.total_usd ?? 0) + costUsd,
    exhausted_at: row?.exhausted_at ?? null,
  };
}
