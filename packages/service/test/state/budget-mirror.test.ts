// The in-memory budget mirror behind health (docs/03 §9, docs/05 §9.2, §9.3, S60).
import { describe, expect, it } from "vitest";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { secondsUntilUtcMidnight } from "../../src/state/clock.js";
import { fakeClock, T0 } from "../helpers.js";

const DAY = "2026-10-22";
const DAY_MS = 86_400_000;

function mirror(budgetUsd = 2) {
  const clock = fakeClock();
  return { clock, budget: new BudgetMirror({ clock, budgetUsd }) };
}

describe("budget mirror", () => {
  it("is ok before any state was seen", () => {
    expect(mirror().budget.current()).toBe("ok");
  });

  it("reports the last state of today: exhausted when the kill switch tripped", () => {
    const { budget } = mirror();
    budget.observe({ day: DAY, totalUsd: 0.5, exhausted: false });
    expect(budget.current()).toBe("ok");
    budget.observe({ day: DAY, totalUsd: 0.5, exhausted: true });
    expect(budget.current()).toBe("exhausted");
  });

  it("keeps the kill switch sticky for the rest of the day (S60)", () => {
    const { budget } = mirror();
    budget.observe({ day: DAY, totalUsd: 1, exhausted: true });
    budget.observe({ day: DAY, totalUsd: 1, exhausted: false });
    expect(budget.current()).toBe("exhausted");
    expect(budget.today()).toEqual({ day: DAY, totalUsd: 1, exhausted: true });
  });

  it("reports exhausted once the day's total reached the budget", () => {
    const { budget } = mirror(2);
    budget.observe({ day: DAY, totalUsd: 2, exhausted: false });
    expect(budget.current()).toBe("exhausted");
    const zero = mirror(0);
    zero.budget.observe({ day: DAY, totalUsd: 0, exhausted: false });
    expect(zero.budget.current()).toBe("exhausted");
  });

  it("reports exhausted once one more turn no longer fits, ok while it does (task 63)", () => {
    const { budget } = mirror(2);
    // The state a temporary refusal returns: room for one more turn, kill switch not tripped.
    budget.observe({ day: DAY, totalUsd: 1.94, exhausted: false });
    expect(budget.current()).toBe("ok");
    // 1.95 + 0.05 is exactly 2: no turn can be admitted, the day is closed.
    budget.observe({ day: DAY, totalUsd: 1.95, exhausted: false });
    expect(budget.current()).toBe("exhausted");
    // A budget at or below one turn's reservation serves nothing.
    const tiny = mirror(0.05);
    tiny.budget.observe({ day: DAY, totalUsd: 0, exhausted: false });
    expect(tiny.budget.current()).toBe("exhausted");
  });

  it("reports exhausted with a budget at or below one turn's reservation, even without a state (task 63)", () => {
    // No state seen yet: zero spend, and a turn of 0.05 does not fit a budget of 0.05.
    const tiny = mirror(0.05);
    expect(tiny.budget.current()).toBe("exhausted");
    // After midnight the mirror has no state of the new day: still closed, as its first turn is.
    tiny.budget.observe({ day: DAY, totalUsd: 0, exhausted: true });
    tiny.clock.set(T0 + DAY_MS);
    expect(tiny.budget.today()).toBeNull();
    expect(tiny.budget.current()).toBe("exhausted");
    // A budget with room for one turn is ok on a day with no state.
    expect(mirror(0.06).budget.current()).toBe("ok");
  });

  it("is ok again on the next UTC day", () => {
    const { clock, budget } = mirror();
    budget.observe({ day: DAY, totalUsd: 3, exhausted: true });
    clock.set(T0 + DAY_MS);
    expect(budget.current()).toBe("ok");
    expect(budget.today()).toBeNull();
  });

  it("ignores a state of an older day and never lowers the day's total", () => {
    const { clock, budget } = mirror();
    clock.set(T0 + DAY_MS);
    budget.observe({ day: "2026-10-23", totalUsd: 0.4, exhausted: false });
    budget.observe({ day: DAY, totalUsd: 5, exhausted: true });
    expect(budget.current()).toBe("ok");
    budget.observe({ day: "2026-10-23", totalUsd: 0.1, exhausted: false });
    expect(budget.today()?.totalUsd).toBe(0.4);
  });

  it("holds the provider-402 flag until 00:00 UTC", () => {
    const { clock, budget } = mirror();
    expect(budget.providerRefusal()).toBeNull();
    budget.setProviderExhausted();
    expect(budget.current()).toBe("exhausted");
    expect(budget.providerRefusal()).toEqual({ retryAfterSeconds: secondsUntilUtcMidnight(T0) });
    clock.set(Date.UTC(2026, 9, 22, 23, 59, 59, 500));
    expect(budget.providerRefusal()).toEqual({ retryAfterSeconds: 1 });
    clock.set(Date.UTC(2026, 9, 23));
    expect(budget.providerRefusal()).toBeNull();
    expect(budget.current()).toBe("ok");
  });

  it("computes Retry-After until 00:00 UTC in whole seconds", () => {
    expect(secondsUntilUtcMidnight(T0)).toBe(13 * 3600 + 44 * 60 + 30);
    expect(secondsUntilUtcMidnight(Date.UTC(2026, 9, 23))).toBe(86_400);
  });
});

describe("budget level (docs/03 §2.2, D31)", () => {
  it("ok, then near_limit from 75 % of the budget, exhausted exactly when health says so", () => {
    const { budget } = mirror(4);
    expect(budget.level()).toBe("ok");
    budget.observe({ day: DAY, totalUsd: 2.999999, exhausted: false });
    expect(budget.level()).toBe("ok");
    budget.observe({ day: DAY, totalUsd: 3, exhausted: false });
    expect(budget.level()).toBe("near_limit");
    expect(budget.current()).toBe("ok");
    budget.observe({ day: DAY, totalUsd: 3.95, exhausted: false });
    expect(budget.current()).toBe("exhausted");
    expect(budget.level()).toBe("exhausted");
  });

  it("the provider's refusal and a past day follow health", () => {
    const { budget, clock } = mirror(4);
    budget.observe({ day: DAY, totalUsd: 3.5, exhausted: false });
    budget.setProviderExhausted();
    expect(budget.level()).toBe("exhausted");
    clock.advance(DAY_MS);
    expect(budget.level()).toBe("ok");
  });
});
