// The degraded budget (docs/05 §8.5, §9.2; docs/06 §4.2; D20; AGENTS.md rule 12). While the
// service answers from memory, the day's remote spend is unknown, so every memory admission gets,
// as its budget argument, the allowance of its UTC day:
//
//   min(ASKFOLIO_DAILY_BUDGET_USD × ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION,
//       ASKFOLIO_DAILY_BUDGET_USD − T)
//
// where `T` is the last `total_usd` of that day seen from Convex (the fraction alone when none was
// seen). The memory store's own rule then refuses when the memory spend of the day plus the
// reservation reaches it. An outage lowers the budget, never lifts it:
// - the allowance is never negative and never more than what remained of the day's budget;
// - a day whose kill switch already tripped in Convex (`exhausted`, sticky until 00:00 UTC, S60)
//   gets 0, since Convex itself refuses every admission of that day;
// - a day older than the last remote state kept is over: 0.
// - the allowance is rounded DOWN to the micro-dollar and never exceeds the one the code before
//   task 63 computed (see `degradedAllowanceUsd`).
// Health reports `budget: "exhausted"` when the day is closed (`budgetStateCloses`): the memory
// spend of the current UTC day plus one turn's reservation reached the allowance, or the memory
// kill switch tripped. When the reservations of other turns in flight make the sum reach the
// allowance, the memory store refuses with a temporary `rate_limited` and health stays `ok`
// (task 63). The provider-402 flag still applies.
import {
  type BudgetLevel,
  type BudgetState,
  ceilingMicroUsd,
  fromMicroUsd,
  type HealthBudget,
  smallerUsd,
  spendMicroUsd,
  withinMicroUsdRange,
} from "@askfolio/shared";
import { budgetLevelOf, budgetStateCloses } from "@askfolio/state";
import type { BudgetStateProvider } from "../health.js";
import { BudgetMirror } from "./budget-mirror.js";
import { type Clock, utcDay } from "./clock.js";

/** The allowance as the code before task 63 computed it, in binary floating point. */
export function formerDegradedAllowanceUsd(
  budgetUsd: number,
  fraction: number,
  remote: BudgetState | null,
): number {
  const share = budgetUsd * fraction;
  if (remote === null) return Math.max(0, share);
  if (remote.exhausted) return 0;
  return Math.max(0, Math.min(share, budgetUsd - remote.totalUsd));
}

/**
 * The allowance of a day in degraded mode, in USD. `remote` is the last `BudgetState` of that day
 * seen from Convex, `null` when none was seen. Rounded against the visitor with the shared money
 * helper (task 63), from the unrounded budget and fraction:
 *
 *   min( floor(budget × fraction),  floor(budget) − ceil(T) − 1 µ$ )      in micro-dollars
 *
 * and never more than the former allowance (`formerDegradedAllowanceUsd`), which it returns
 * unchanged when the budget or the total is too large for micro-dollars. Two properties follow.
 * - Rule 12: the memory store compares with `spendReaches`, which refuses whenever the binary sum
 *   reaches its budget argument; that argument is at most the former allowance, so whatever the
 *   code before the task refused in degraded mode is refused, a process that starts degraded
 *   included.
 * - Never more permissive than Convex: when the memory store admits, `ceil(M) + reserved` is below
 *   `floor(budget) − ceil(T) − 1`. Once the memory spend `M` is replayed, Convex holds `T + M`,
 *   and `ceil(T + M) <= ceil(T) + ceil(M) + 1` (two totals rounded apart are at least the total
 *   rounded once, except that each rounding's tolerance can hide a fraction that the sum shows:
 *   the micro-dollar of margin covers it), so Convex admits too. The degraded mode is therefore
 *   stricter than Convex by up to one rounding step plus that micro-dollar, never looser.
 */
export function degradedAllowanceUsd(
  budgetUsd: number,
  fraction: number,
  remote: BudgetState | null,
): number {
  const former = formerDegradedAllowanceUsd(budgetUsd, fraction, remote);
  if (!withinMicroUsdRange(budgetUsd, remote?.totalUsd ?? 0)) return former;
  const share = ceilingMicroUsd(former);
  const allowance =
    remote === null
      ? share
      : Math.min(share, ceilingMicroUsd(budgetUsd) - spendMicroUsd(remote.totalUsd) - 1);
  return smallerUsd(former, fromMicroUsd(Math.max(0, allowance)));
}

/** The budget that applies to a day in the current mode, and what remains of it, in USD. */
export type BudgetHeadroom = { readonly budgetUsd: number; readonly remainingUsd: number };

export type DegradedBudgetOptions = {
  clock: Clock;
  /** `ASKFOLIO_DAILY_BUDGET_USD`. */
  budgetUsd: number;
  /** `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`. */
  fraction: number;
  /** The states seen from the configured store (Convex): `T`, the provider-402 flag. */
  remote: BudgetMirror;
  /** Whether the service currently answers from the degraded memory store. */
  isDegraded: () => boolean;
};

/** The allowance per UTC day, and the health `budget` field in every mode. */
export class DegradedBudget implements BudgetStateProvider {
  readonly #clock: Clock;
  readonly #budgetUsd: number;
  readonly #fraction: number;
  readonly #remote: BudgetMirror;
  readonly #isDegraded: () => boolean;
  /** The states returned by the current degraded memory store. */
  #memory: BudgetMirror;

  constructor(options: DegradedBudgetOptions) {
    this.#clock = options.clock;
    this.#budgetUsd = options.budgetUsd;
    this.#fraction = options.fraction;
    this.#remote = options.remote;
    this.#isDegraded = options.isDegraded;
    this.#memory = this.#newMemoryMirror();
  }

  /** The allowance of `day` in USD, from the last remote state of that day. */
  allowanceFor(day: string): number {
    const kept = this.#remote.latest();
    if (kept !== null && kept.day > day) return 0;
    return degradedAllowanceUsd(this.#budgetUsd, this.#fraction, this.#remote.stateOf(day));
  }

  /**
   * What remains of `day`'s budget in the current mode (observation mode, docs/05 §5.7, task 19):
   * `ASKFOLIO_DAILY_BUDGET_USD` minus the last remote total, or, while degraded, the day's
   * allowance minus the memory spend. A tripped kill switch or the provider-402 flag leaves 0.
   */
  headroomFor(day: string): BudgetHeadroom {
    if (this.#remote.providerRefusal() !== null)
      return { budgetUsd: this.#budgetUsd, remainingUsd: 0 };
    const [budgetUsd, spent] = this.#isDegraded()
      ? [this.allowanceFor(day), this.#memory.stateOf(day)]
      : [this.#budgetUsd, this.#remote.stateOf(day)];
    if (spent?.exhausted === true) return { budgetUsd, remainingUsd: 0 };
    return { budgetUsd, remainingUsd: Math.max(0, budgetUsd - (spent?.totalUsd ?? 0)) };
  }

  /** Records a `BudgetState` returned by the degraded memory store. */
  observe(state: BudgetState): void {
    this.#memory.observe(state);
  }

  /** Forgets the memory states: a new memory store starts (a switch) or none is used (recovery). */
  reset(): void {
    this.#memory = this.#newMemoryMirror();
  }

  /** The health `budget` field: state only, never amounts. */
  current(): HealthBudget {
    if (!this.#isDegraded()) return this.#remote.current();
    if (this.#remote.providerRefusal() !== null) return "exhausted";
    const day = utcDay(this.#clock());
    const spent = this.#memory.stateOf(day) ?? { day, totalUsd: 0, exhausted: false };
    return budgetStateCloses(spent, this.allowanceFor(day)) ? "exhausted" : "ok";
  }

  /**
   * The budget level in every mode (docs/03 §2.2): the remote mirror's, or while degraded the
   * memory spend against the day's allowance, `exhausted` exactly when `current()` is.
   */
  level(): BudgetLevel {
    if (!this.#isDegraded()) return this.#remote.level();
    if (this.current() === "exhausted") return "exhausted";
    const day = utcDay(this.#clock());
    const spent = this.#memory.stateOf(day) ?? { day, totalUsd: 0, exhausted: false };
    return budgetLevelOf(spent, this.allowanceFor(day));
  }

  #newMemoryMirror(): BudgetMirror {
    return new BudgetMirror({ clock: this.#clock, budgetUsd: this.#budgetUsd });
  }
}
