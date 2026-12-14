// The startup budget read of the service state (docs/05 §8.2, §8.5): read once before the first
// request, degraded on an outage, logged on a function error. The store is a `MemoryStateStore`
// or the convex-test deployment of `@askfolio/state`: no test reaches a real deployment.
import { MemoryStateStore, StateFunctionError, StateUnavailableError } from "@askfolio/state";
import { makeConvex, SECRET, testCaller } from "@askfolio/state/testing";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/logger.js";
import { createServiceState, readStartupBudget } from "../../src/state/wiring.js";
import {
  devConfig,
  devEnv,
  fakeClock,
  LogCapture,
  selectedStore,
  send,
  startedService,
  T0,
} from "../helpers.js";

const STATE_URL = "https://happy-otter-123.convex.cloud";

describe("startup budget read", () => {
  it("reads the day's budget once, so health is right from the first request", async () => {
    const clock = fakeClock();
    const store = new MemoryStateStore({ clock });
    await store.recordSpend({
      now: T0,
      rows: [
        {
          at: T0,
          day: "2026-10-22",
          kind: "agent",
          request_id: "r",
          model: "m",
          input_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          output_tokens: 1,
          // At the default budget (4.00): no room for one more turn, the day is closed.
          cost_usd: 3.96,
          cost_source: "provider",
        },
      ],
    });
    const budgetState = vi.spyOn(store, "budgetState");
    const { service } = await startedService(devEnv(), {
      stateDeps: { clock, store: selectedStore(store) },
    });
    expect(budgetState).toHaveBeenCalledTimes(1);
    expect(budgetState).toHaveBeenCalledWith("2026-10-22");
    const health = JSON.parse((await send(service.port)).body) as Record<string, unknown>;
    expect(health.budget).toBe("exhausted");
    expect(budgetState).toHaveBeenCalledTimes(1);
  });

  it("starts degraded when the store is unreachable, logged at error with the class only", async () => {
    const store = new MemoryStateStore();
    vi.spyOn(store, "budgetState").mockRejectedValue(
      new StateUnavailableError("budgetState", "timeout", "TimeoutError"),
    );
    const { service, log } = await startedService(devEnv(), {
      stateDeps: { clock: fakeClock(), store: selectedStore(store, "convex") },
    });
    expect(log.events("startup_budget_failed")).toEqual([]);
    expect(log.events("state_degraded")).toMatchObject([
      { level: "error", operation: "budgetState", reason: "timeout", errorClass: "TimeoutError" },
    ]);
    const health = JSON.parse((await send(service.port)).body) as Record<string, unknown>;
    expect(health).toMatchObject({ state: "degraded", budget: "ok" });
  });

  it("logs a function error of the startup read at error, class only, and starts on Convex", async () => {
    const store = new MemoryStateStore();
    vi.spyOn(store, "budgetState").mockRejectedValue(
      new StateFunctionError("budgetState", "handler_error", "Error"),
    );
    const { service, log } = await startedService(devEnv(), {
      stateDeps: { clock: fakeClock(), store: selectedStore(store, "convex") },
    });
    expect(log.events("startup_budget_failed")).toMatchObject([
      { level: "error", errorClass: "StateFunctionError", unavailable: false },
    ]);
    expect(service.serviceState.holder.degraded).toBe(false);
    const health = JSON.parse((await send(service.port)).body) as Record<string, unknown>;
    expect(health).toMatchObject({ state: "ok" });
  });

  it("reads the budget through the Convex functions (convex-test caller)", async () => {
    const t = makeConvex();
    const caller = testCaller(t);
    const config = devConfig({ ASKFOLIO_STATE_URL: STATE_URL, ASKFOLIO_STATE_SECRET: SECRET });
    const log = new LogCapture();
    const state = createServiceState(config, createLogger("debug", log), {
      clock: fakeClock(),
      createCaller: () => caller,
    });
    await readStartupBudget(state, createLogger("debug", log));
    expect(log.events("startup_budget_failed")).toEqual([]);
    expect(state.budget.today()).toEqual({ day: "2026-10-22", totalUsd: 0, exhausted: false });
  });
});
