// The in-memory budget mirror (docs/03 §9, docs/05 §9.2, §9.3): health is served from memory, so
// the service keeps the last `BudgetState` any state store call returned (the holder feeds it
// after every call, refusals included) and derives the health `budget` field from it, never
// calling the store. The mirror never decides admission: the store's rules do (`createSession`,
// `admitTurn`), with the budget and the reservation passed as arguments.
//
// Rules:
// - one state per UTC day: a state of an older day than the one kept is ignored (a slow call
//   that crossed midnight), a newer day replaces it;
// - within a day the kill switch is sticky (S60): once a state of that day says `exhausted`,
//   health reports `exhausted` until 00:00 UTC, even if a later state of the same day does not;
// - a day whose total leaves no room for one more turn (`total + TURN_RESERVATION_USD` reaches
//   `ASKFOLIO_DAILY_BUDGET_USD`) is reported `exhausted`, since the day is closed and every
//   admission of that day is refused with `budget_exhausted` (`budgetStateCloses` of
//   `@askfolio/state`, the store's own rule, hence the same comparison, `spendReaches`, on the
//   same two numbers: health and the store's verdict on a lone turn cannot differ); this covers the manual kill switch
//   (`ASKFOLIO_DAILY_BUDGET_USD=0`) from the first request. The reservations of other turns in
//   flight never make health report `exhausted`: they refuse a request only for a few seconds
//   (`429 rate_limited`, task 63);
// - a state of a past UTC day says nothing about today: health is `ok` again at 00:00 UTC, unless
//   the budget is at or below one turn's reservation (then no day can serve anything);
// - provider exhaustion (an HTTP 402, or a 403 with the key-limit marker; tasks 18 and 27c) sets
//   an in-memory exhausted flag until the next 00:00 UTC, with the same effect as the kill
//   switch; a restart clears it (S94 (d)).
import { type BudgetLevel, type BudgetState, type HealthBudget, largerUsd } from "@askfolio/shared";
import { budgetLevelOf, budgetStateCloses } from "@askfolio/state";
import type { BudgetStateProvider } from "../health.js";
import { type Clock, nextUtcMidnight, secondsUntilUtcMidnight, utcDay } from "./clock.js";

export class BudgetMirror implements BudgetStateProvider {
  readonly #clock: Clock;
  readonly #budgetUsd: number;
  #last: BudgetState | null = null;
  /** Epoch ms until which the provider-402 flag refuses work; `null` when not set. */
  #providerExhaustedUntil: number | null = null;

  constructor(options: { clock: Clock; budgetUsd: number }) {
    this.#clock = options.clock;
    this.#budgetUsd = options.budgetUsd;
  }

  /** Records a `BudgetState` returned by the state store. */
  observe(state: BudgetState): void {
    const last = this.#last;
    if (last !== null && state.day < last.day) return;
    if (last !== null && state.day === last.day) {
      this.#last = {
        day: state.day,
        // The day's total only grows; a late answer never lowers it. A selection of one of the
        // two totals as the store returned it (`largerUsd`), never a computed amount: the closing
        // rule rounds the kept total exactly as it would have rounded it on arrival.
        totalUsd: largerUsd(last.totalUsd, state.totalUsd),
        exhausted: last.exhausted || state.exhausted,
      };
      return;
    }
    this.#last = { ...state };
  }

  /** The last state seen, of any day; `null` before the first one. */
  latest(): BudgetState | null {
    return this.#last === null ? null : { ...this.#last };
  }

  /** The last state seen of `day`; `null` when the state kept is of another day. */
  stateOf(day: string): BudgetState | null {
    const last = this.#last;
    return last !== null && last.day === day ? { ...last } : null;
  }

  /** The last state seen, when it is of the current UTC day. */
  today(): BudgetState | null {
    return this.stateOf(utcDay(this.#clock()));
  }

  /** Provider exhaustion: every request is refused with `budget_exhausted` until 00:00 UTC. */
  setProviderExhausted(): void {
    this.#providerExhaustedUntil = nextUtcMidnight(this.#clock());
  }

  /** `Retry-After` of the provider-402 refusal, or `null` when the flag is not set. */
  providerRefusal(): { retryAfterSeconds: number } | null {
    const now = this.#clock();
    const until = this.#providerExhaustedUntil;
    if (until === null || now >= until) return null;
    return { retryAfterSeconds: secondsUntilUtcMidnight(now) };
  }

  /** The health `budget` field: state only, never amounts. */
  current(): HealthBudget {
    if (this.providerRefusal() !== null) return "exhausted";
    // No state seen today: nothing spent yet, but a budget at or below one turn's reservation
    // is closed from the day's first request (task 63).
    const day = utcDay(this.#clock());
    const today = this.today() ?? { day, totalUsd: 0, exhausted: false };
    return budgetStateCloses(today, this.#budgetUsd) ? "exhausted" : "ok";
  }

  /**
   * The budget level (docs/03 §2.2, D31): `exhausted` exactly when `current()` is, `near_limit`
   * once today's total reached `BUDGET_NEAR_LIMIT_FRACTION` of the budget (`budgetLevelOf`).
   */
  level(): BudgetLevel {
    if (this.current() === "exhausted") return "exhausted";
    const day = utcDay(this.#clock());
    return budgetLevelOf(this.today() ?? { day, totalUsd: 0, exhausted: false }, this.#budgetUsd);
  }
}
