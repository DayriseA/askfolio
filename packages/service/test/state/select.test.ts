// Store selection (docs/10 §2.7, §7; docs/05 §8). The Convex caller is a fake factory: no test
// reaches a real deployment.
import { STATE_REPLAY_TIMEOUT_MS } from "@askfolio/shared";
import {
  ConvexStateStore,
  type HttpCallerOptions,
  MemoryStateStore,
  operationOf,
  type StateCaller,
} from "@askfolio/state";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/logger.js";
import { selectStateStore } from "../../src/state/select.js";
import { devConfig, devEnv, fakeClock, LogCapture, send, startedService } from "../helpers.js";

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
