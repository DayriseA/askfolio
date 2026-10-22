// Daily budget and kill switch (docs/05 §9.2, §9.3). Pure: also used by the Convex functions.
import type { BudgetState } from "@askfolio/shared";
import type { DailySpendDoc } from "./records.js";

/** The `BudgetState` of `day` from its `daily_spend` row (none yet: nothing spent). */
export function budgetStateOf(day: string, row: DailySpendDoc | null): BudgetState {
  return { day, totalUsd: row?.total_usd ?? 0, exhausted: (row?.exhausted_at ?? null) !== null };
}

/**
 * Whether a day's budget state refuses new work: the kill switch already tripped that day (it
 * stays tripped until 00:00 UTC, docs/05 §9.3), or `totalUsd + reservedUsd >= budgetUsd`. The
 * service's health mirror applies the same rule to the last `BudgetState` it saw.
 */
export function budgetStateRefuses(
  state: BudgetState,
  budgetUsd: number,
  reservedUsd: number,
): boolean {
  return state.exhausted || state.totalUsd + reservedUsd >= budgetUsd;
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
