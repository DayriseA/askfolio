// The state holder (docs/05 §8, §8.5): every returned budget state reaches the mirror, calls are
// logged without their arguments, and a development memory store never switches.
import type { BudgetState, StateStore } from "@askfolio/shared";
import { MemoryStateStore, StateUnavailableError } from "@askfolio/state";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/logger.js";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { StateHolder } from "../../src/state/holder.js";
import { fakeClock, LogCapture, T0 } from "../helpers.js";

describe("state holder", () => {
  function holder(store: StateStore, log = new LogCapture()) {
    const budgets: BudgetState[] = [];
    const clock = fakeClock();
    const budget = new BudgetMirror({ clock, budgetUsd: 2 });
    const observe = budget.observe.bind(budget);
    budget.observe = (state) => {
      budgets.push(state);
      observe(state);
    };
    return {
      budgets,
      log,
      holder: new StateHolder({
        store,
        kind: "memory",
        logger: createLogger("debug", log),
        clock,
        budget,
        budgetUsd: 2,
        degradedBudgetFraction: 0.25,
        retryMs: 30_000,
      }),
    };
  }

  it("feeds every returned BudgetState to the mirror, refusals included", async () => {
    const clock = fakeClock();
    const inner = new MemoryStateStore({ clock });
    const { holder: h, budgets } = holder(inner);
    await h.budgetState("2026-10-22");
    const refused = await h.createSession({
      now: T0,
      sessionId: "AAAAAAAAAAAAAAAAAAAAAA",
      ipHash: "0".repeat(32) as never,
      expiresAt: T0 + 1000,
      limits: { rateSessionsPerIpPerHour: 20 },
      budgetUsd: 0,
      reservedUsd: 0,
      visitorBudgetUsd: 1000,
    });
    expect(refused.ok).toBe(false);
    await h.recordSpend({ now: T0, rows: [] });
    expect(budgets.map((state) => state.exhausted)).toEqual([false, true, true]);
  });

  it("logs the operation, duration and error class only, never the arguments", async () => {
    const inner = new MemoryStateStore();
    vi.spyOn(inner, "dailySalt").mockRejectedValue(
      new StateUnavailableError("dailySalt", "transport", "TypeError"),
    );
    const { holder: h, log } = holder(inner);
    await expect(h.dailySalt("2026-10-24", new Uint8Array(32).fill(9))).rejects.toBeInstanceOf(
      StateUnavailableError,
    );
    await h.ping();
    const [failed] = log.events("state_call_failed");
    expect(failed).toMatchObject({
      level: "warn",
      operation: "dailySalt",
      store: "memory",
      errorClass: "StateUnavailableError",
      unavailable: true,
    });
    expect(typeof failed?.durationMs).toBe("number");
    expect(log.events("state_call")).toMatchObject([{ operation: "ping" }]);
    expect(log.text()).not.toContain("2026-10-24");
  });

  it("never switches a development memory store: degraded mode applies to Convex only", async () => {
    const inner = new MemoryStateStore();
    vi.spyOn(inner, "ping").mockRejectedValue(
      new StateUnavailableError("ping", "transport", "TypeError"),
    );
    const { holder: h, log } = holder(inner);
    await expect(h.ping()).rejects.toBeInstanceOf(StateUnavailableError);
    expect(h.degraded).toBe(false);
    expect(h.store).toBe(inner);
    expect(h.status.current()).toBe("ok");
    expect(log.events("state_degraded")).toEqual([]);
  });
});
