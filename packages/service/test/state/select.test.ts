// Store selection, the holder and the startup budget read (docs/10 §2.7, §7; docs/05 §8, §8.2). The Convex caller is a fake factory or the convex-test deployment of
// `@askfolio/state`: no test reaches a real deployment.
import { type BudgetState, STATE_REPLAY_TIMEOUT_MS, type StateStore } from "@askfolio/shared";
import {
  ConvexStateStore,
  type HttpCallerOptions,
  MemoryStateStore,
  operationOf,
  type StateCaller,
  StateFunctionError,
  StateUnavailableError,
} from "@askfolio/state";
import { makeConvex, SECRET, testCaller } from "@askfolio/state/testing";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/logger.js";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { StateHolder } from "../../src/state/holder.js";
import { selectStateStore } from "../../src/state/select.js";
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

/** A fake caller factory: records its options and every call, answers `ping` and `budgetState`. */
function fakeFactory() {
  const options: HttpCallerOptions[] = [];
  const calls: { operation: string | null; args: Record<string, unknown> }[] = [];
  const answer = (reference: Parameters<typeof operationOf>[0], args: unknown) => {
    calls.push({ operation: operationOf(reference), args: args as Record<string, unknown> });
    const operation = operationOf(reference);
    if (operation === "budgetState") {
      return Promise.resolve({ day: "2026-10-22", totalUsd: 0, exhausted: false } as never);
    }
    return Promise.resolve(null as never);
  };
  const createCaller = (given: HttpCallerOptions): StateCaller => {
    options.push(given);
    return { query: answer, mutation: answer };
  };
  return { createCaller, options, calls };
}

describe("store selection", () => {
  it("uses a MemoryStateStore in development with an empty ASKFOLIO_STATE_URL, with a warning", async () => {
    const { service, log } = await startedService(devEnv({ ASKFOLIO_STATE_URL: "" }));
    expect(service.serviceState.holder.kind).toBe("memory");
    expect(service.serviceState.holder.store).toBeInstanceOf(MemoryStateStore);
    expect(log.events("config_warning").map((record) => record.code)).toContain(
      "memory_state_store",
    );
    expect(log.events("state_store")).toMatchObject([{ store: "memory" }]);
    const health = JSON.parse((await send(service.port)).body) as Record<string, unknown>;
    expect(health).toMatchObject({ state: "ok", budget: "ok" });
  });

  it("starts the memory store's hourly retention timer and stops it on shutdown", () => {
    const start = vi.spyOn(MemoryStateStore.prototype, "startRetention");
    const stop = vi.spyOn(MemoryStateStore.prototype, "stopRetention");
    const selected = selectStateStore(devConfig(), createLogger("debug", new LogCapture()), {
      clock: fakeClock(),
    });
    expect(start).toHaveBeenCalledTimes(1);
    selected.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    start.mockRestore();
    stop.mockRestore();
  });

  it("builds a ConvexStateStore with the configured timeout and secret when the URL is set", async () => {
    const secret = "configured-state-secret-0123456789-abcdef";
    const config = devConfig({
      ASKFOLIO_STATE_URL: STATE_URL,
      ASKFOLIO_STATE_SECRET: secret,
      ASKFOLIO_STATE_TIMEOUT_MS: "1234",
    });
    const factory = fakeFactory();
    const log = new LogCapture();
    const selected = selectStateStore(config, createLogger("debug", log), {
      clock: fakeClock(),
      createCaller: factory.createCaller,
    });
    expect(selected.kind).toBe("convex");
    expect(selected.store).toBeInstanceOf(ConvexStateStore);
    expect(factory.options).toEqual([
      {
        url: STATE_URL,
        timeoutMs: 1234,
        operationTimeoutsMs: { replayDegraded: STATE_REPLAY_TIMEOUT_MS },
      },
    ]);
    await selected.store.ping();
    expect(factory.calls).toEqual([{ operation: "ping", args: { secret } }]);
    expect(log.text()).not.toContain(secret);
  });

  it("never logs the state secret, at startup or on calls", async () => {
    const secret = "logged-never-state-secret-0123456789-abc";
    const factory = fakeFactory();
    const { service, log } = await startedService(
      devEnv({
        ASKFOLIO_STATE_URL: STATE_URL,
        ASKFOLIO_STATE_SECRET: secret,
        ASKFOLIO_LOG_LEVEL: "debug",
      }),
      { stateDeps: { createCaller: factory.createCaller, clock: fakeClock() } },
    );
    expect(service.serviceState.holder.kind).toBe("convex");
    expect(factory.calls.map((call) => call.operation)).toEqual(["budgetState"]);
    expect(log.events("state_store")).toMatchObject([{ store: "convex" }]);
    expect(log.text()).not.toContain(secret);
  });
});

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

  it("makes every string well formed before the store sees it", async () => {
    const inner = new MemoryStateStore();
    const budgetState = vi.spyOn(inner, "budgetState").mockResolvedValue({
      day: "2026-10-22",
      totalUsd: 0,
      exhausted: false,
    });
    const createSession = vi.spyOn(inner, "createSession");
    const { holder: h } = holder(inner);
    await h.budgetState("2026-10-2\uD800");
    expect(budgetState).toHaveBeenCalledWith("2026-10-2�");
    await h
      .createSession({
        now: T0,
        sessionId: "AAAAAAAAAAAAAAAAAAAA\uDC00A",
        ipHash: "0".repeat(32) as never,
        expiresAt: T0 + 1000,
        limits: { rateSessionsPerIpPerHour: 20 },
        budgetUsd: 2,
        reservedUsd: 0,
        visitorBudgetUsd: 1000,
      })
      .catch(() => undefined);
    expect(createSession.mock.calls[0]?.[0].sessionId).toBe("AAAAAAAAAAAAAAAAAAAA�A");
  });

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
