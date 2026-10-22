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
