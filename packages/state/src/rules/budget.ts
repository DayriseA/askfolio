// Daily budget and kill switch (docs/05 §9.2, §9.3). Pure: also used by the Convex functions.
import type { BudgetState } from "@askfolio/shared";
import type { DailySpendDoc } from "./records.js";

/** The `BudgetState` of `day` from its `daily_spend` row (none yet: nothing spent). */
export function budgetStateOf(day: string, row: DailySpendDoc | null): BudgetState {
  return { day, totalUsd: row?.total_usd ?? 0, exhausted: (row?.exhausted_at ?? null) !== null };
}

/**
 * Whether the daily budget refuses new work: the kill switch already tripped that day (it stays
 * tripped until 00:00 UTC, docs/05 §9.3), or `total_usd + reservedUsd >= budgetUsd`.
 */
export function budgetRefuses(
  row: DailySpendDoc | null,
  budgetUsd: number,
  reservedUsd: number,
): boolean {
  if ((row?.exhausted_at ?? null) !== null) return true;
  return (row?.total_usd ?? 0) + reservedUsd >= budgetUsd;
}

/** `daily_spend` of `day` after adding `costUsd` (a row is created on the first spend). */
export function addSpend(day: string, row: DailySpendDoc | null, costUsd: number): DailySpendDoc {
  return {
    day,
    total_usd: (row?.total_usd ?? 0) + costUsd,
    exhausted_at: row?.exhausted_at ?? null,
  };
}
