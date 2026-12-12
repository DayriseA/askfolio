// Degraded mode, the switch (docs/05 §8.5, D15; docs/06 §13 "Degraded mode" and "Input to the
// store"; task 16 criteria 1 and 2). Only an outage of Convex switches: a transport failure, an
// HTTP 5xx, a timeout, a refusal by the deployment, `state_unauthorized`. What visitor input could
// provoke (a validator or handler error, an invalid input, a lone surrogate) never does.
import {
  classifyStateError,
  MemoryStateStore,
  StateFunctionError,
  StateUnavailableError,
  TransportFailure,
} from "@askfolio/state";
import { admitInput, createSessionInput, finishInput, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { StoreSide, switchesToDegraded } from "../../src/state/degraded.js";
import { T0 } from "../helpers.js";
import { degradedSetup, type Fault, OUTAGES } from "./degraded-harness.js";

/** A `ConvexError` as the client receives it (name and `data`), without depending on `convex`. */
function convexError(data: unknown): Error {
  return Object.assign(new Error("ConvexError"), { name: "ConvexError", data });
}

const REASONS: Record<string, string> = {
  connection: "transport",
  http503: "transport",
  timeout: "timeout",
  refused: "refused",
  unauthorized: "unauthorized",
};

describe("the switch decision (classification of docs/05 §8.5, in isolation)", () => {
  const convex = new StoreSide("convex", new MemoryStateStore(), false);
  const http = { requested: true, functionFailed: true };

  it.each([
    ["a connection error", new TransportFailure("transport", "TypeError"), undefined],
    ["an HTTP 5xx", new TransportFailure("transport", "HttpStatus"), undefined],
    ["a timeout", new TransportFailure("timeout", "TimeoutError"), undefined],
    ["an HTTP 4xx refusal", new TransportFailure("refused", "HttpStatus"), undefined],
    [
      "an unreadable answer",
      new SyntaxError("bad JSON"),
      { requested: true, functionFailed: false },
    ],
    ["a function the deployment lacks", new Error("Could not find public function for 'x'"), http],
    ["the guard's state_unauthorized", convexError({ code: "state_unauthorized" }), http],
  ])("switches on %s", (_, error, outcome) => {
    const classified = classifyStateError("admitTurn", error, outcome);
    expect(classified).toBeInstanceOf(StateUnavailableError);
    expect(switchesToDegraded(convex, classified)).toBe(true);
  });

  it.each([
    ["a validator error", new Error("ArgumentValidationError: Object is missing field"), http],
    ["a convex-test validator error", new Error("Validator error: Missing required field"), http],
    ["invalid_argument from a handler", convexError({ code: "invalid_argument" }), http],
    ["not_found from a handler", convexError({ code: "not_found" }), http],
    ["conflict from a handler", convexError({ code: "conflict" }), http],
    ["a ConvexError without a code", convexError("plain"), http],
    ["a handler exception", new Error("Uncaught TypeError: x is undefined"), http],
    [
      "an argument that cannot be encoded",
      new TypeError("cannot encode"),
      { requested: false, functionFailed: false },
    ],
  ])("never switches on %s", (_, error, outcome) => {
    const classified = classifyStateError("admitTurn", error, outcome);
    expect(classified).toBeInstanceOf(StateFunctionError);
    expect(switchesToDegraded(convex, classified)).toBe(false);
  });

  it("never switches on an unclassified error, nor on any error of a memory store", () => {
    const outage = new StateUnavailableError("ping", "transport", "TypeError");
    expect(switchesToDegraded(convex, new TypeError("boom"))).toBe(false);
    expect(switchesToDegraded(convex, "a string")).toBe(false);
    const development = new StoreSide("memory", new MemoryStateStore(), false);
    const degradedMemory = new StoreSide("memory", new MemoryStateStore(), true);
    expect(switchesToDegraded(development, outage)).toBe(false);
    expect(switchesToDegraded(degradedMemory, outage)).toBe(false);
  });
});

describe("switching on an outage (criterion 1)", () => {
  it.each(OUTAGES)("a %s switches to memory and the request still succeeds", async (fault) => {
    const { net, state, log, health } = degradedSetup();
    await state.holder.budgetState("2026-10-22");
    net.down(fault);
    const admission = await state.holder.createSession(createSessionInput({ now: T0 }));
    expect(admission.ok).toBe(true);
    expect(state.holder.degraded).toBe(true);
    expect(state.holder.kind).toBe("memory");
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    const [line, ...others] = log.events("state_degraded");
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      level: "error",
      operation: "createSession",
      reason: REASONS[fault],
    });
    expect(Object.keys(line ?? {}).sort()).toEqual(
      ["errorClass", "event", "level", "msg", "operation", "reason", "service", "time"].sort(),
    );
    // The arguments (session id, IP hash) and the secret never appear in the logs.
    const input = createSessionInput({ now: T0 });
    expect(log.text()).not.toContain(input.sessionId);
    expect(log.text()).not.toContain(input.ipHash);
    expect(log.text()).not.toContain("a-wrong-state-secret");
    // The memory store has the session; Convex has none.
    expect((await net.tables()).sessions).toEqual([]);
    expect(state.holder.store).toBeInstanceOf(MemoryStateStore);
  });

  it("switches once: later failures while degraded neither log again nor rebuild memory", async () => {
    const { net, state, log } = degradedSetup();
    net.down("timeout");
    await state.holder.ping();
    const memory = state.holder.store;
    await state.holder.createSession(createSessionInput({ now: T0 }));
    await state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.01)] });
    expect(state.holder.store).toBe(memory);
    expect(log.events("state_degraded")).toHaveLength(1);
  });

  it("starts the recovery probe on the switch, at ASKFOLIO_STATE_RETRY_MS", async () => {
    const { net, state, scheduler } = degradedSetup({ ASKFOLIO_STATE_RETRY_MS: "4321" });
    expect(scheduler.run).toBeNull();
    net.down();
    await state.holder.ping();
    expect(scheduler.intervalMs).toBe(4321);
    expect(state.holder.probing).toBe(true);
  });
});

describe("function errors never switch (criterion 2, visitor input)", () => {
  it.each<Fault>(["validator", "handler"])(
    "a %s error from turns.admit reaches the caller, without switching",
    async (fault) => {
      const { net, state, log, health } = degradedSetup();
      net.failNext("admitTurn", fault);
      const error = await state.holder.admitTurn(admitInput({ now: T0 })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StateFunctionError);
      expect(state.holder.degraded).toBe(false);
      expect(state.holder.inFlightTurns()).toBe(0);
      expect(await health()).toMatchObject({ state: "ok" });
      expect(log.events("state_degraded")).toEqual([]);
    },
  );

  it("an input the schemas refuse never leaves the process and never switches", async () => {
    const { net, state } = degradedSetup();
    const input = { ...admitInput({ now: T0 }), ipHash: "203.0.113.7" as never };
    await expect(state.holder.admitTurn(input)).rejects.toBeInstanceOf(StateFunctionError);
    expect(net.calls).toEqual([]);
    expect(state.holder.degraded).toBe(false);
  });

  it("a session id created twice is a handler error (conflict), not an outage", async () => {
    const { state } = degradedSetup();
    await state.holder.createSession(createSessionInput({ now: T0 }));
    await expect(
      state.holder.createSession(createSessionInput({ now: T0 + 1 })),
    ).rejects.toBeInstanceOf(StateFunctionError);
    expect(state.holder.degraded).toBe(false);
  });

  it("a lone surrogate in visitor text is stored as U+FFFD, never malformed, and switches nothing", async () => {
    const { net, state } = degradedSetup();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    await turn?.finish(
      finishInput({
        now: T0,
        conversation: 1,
        messages: { user: "Lone \uD800 high and \uDFFF low", assistant: "Answer \uDBFF." },
      }),
    );
    const tables = await net.tables();
    expect(tables.conversation_messages.map((message) => message.content)).toEqual([
      "Lone � high and � low",
      "Answer �.",
    ]);
    expect(tables.question_log[0]?.question).toBe("Lone � high and � low");
    expect(state.holder.degraded).toBe(false);
  });

  it("a validator error from turns.finish still records the ledger rows through spend.record", async () => {
    const { net, state, log } = degradedSetup();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    net.failNext("finishTurn", "validator");
    const spend = [spendRow(T0, 0.012), spendRow(T0, 0.003, { kind: "judge" })];
    await expect(turn?.finish(finishInput({ now: T0, spend }))).rejects.toBeInstanceOf(
      StateFunctionError,
    );
    const tables = await net.tables();
    expect(tables.spend_ledger).toHaveLength(2);
    expect(tables.daily_spend[0]?.total_usd).toBeCloseTo(0.015, 10);
    expect(tables.question_log).toEqual([]);
    expect(net.calls.slice(-2)).toEqual(["finishTurn", "recordSpend"]);
    expect(state.holder.degraded).toBe(false);
    expect(state.holder.inFlightTurns()).toBe(0);
    expect(log.events("turn_spend_recorded_alone")).toMatchObject([{ rows: 2 }]);
  });

  it("a handler error from turns.finish (a conversation of another session) keeps the spend", async () => {
    const { net, state } = degradedSetup();
    const first = await state.holder.admitTurn(admitInput({ now: T0, session: 1 }));
    await first.turn?.finish(
      finishInput({
        now: T0,
        session: 1,
        conversation: 1,
        messages: { user: "q", assistant: "a" },
      }),
    );
    const second = await state.holder.admitTurn(admitInput({ now: T0, session: 2 }));
    const error = await second.turn
      ?.finish(finishInput({ now: T0, session: 2, conversation: 1, spend: [spendRow(T0, 0.02)] }))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("invalid_argument");
    expect((await net.tables()).spend_ledger.map((row) => row.cost_usd)).toEqual([0.02]);
    expect(state.holder.degraded).toBe(false);
  });

  it("when the spend.record retry hits an outage, it switches and the rows land in memory", async () => {
    const { net, state } = degradedSetup();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    net.failNext("finishTurn", "validator");
    net.failNext("recordSpend", "connection");
    await expect(
      turn?.finish(finishInput({ now: T0, spend: [spendRow(T0, 0.04)] })),
    ).rejects.toBeInstanceOf(StateFunctionError);
    expect(state.holder.degraded).toBe(true);
    const memory = state.holder.store as MemoryStateStore;
    expect(memory.exportForReplay().spend.map((row) => row.cost_usd)).toEqual([0.04]);
    expect((await net.tables()).spend_ledger).toEqual([]);
  });
});
