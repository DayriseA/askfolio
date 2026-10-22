// Degraded mode, recovery (docs/05 §8.5 "Recovery", D20; task 16 criteria 5 and 7). A probe
// pings Convex; when no turn is in flight on memory, one replay sends the memory ledger rows,
// counters and revocations, then the reference moves back. A failed replay stays degraded and
// tries again at the next probe. Each turn finishes on the store it was admitted on.
import type { MemoryStateStore } from "@askfolio/state";
import {
  admitInput,
  conversationId,
  createSessionInput,
  finishInput,
  sessionId,
  spendRow,
} from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { systemScheduler } from "../../src/state/recovery.js";
import { T0 } from "../helpers.js";
import { degradedSetup } from "./degraded-harness.js";

const TODAY = "2026-10-22";

type Setup = ReturnType<typeof degradedSetup>;

async function memoryTurn(setup: Setup, now: number, costUsd: number): Promise<void> {
  const { admission, turn } = await setup.state.holder.admitTurn(admitInput({ now }));
  expect(admission.ok).toBe(true);
  expect(turn?.kind).toBe("memory");
  await turn?.finish(finishInput({ now, spend: [spendRow(now, costUsd)] }));
}

async function remoteTotal(setup: Setup): Promise<number | undefined> {
  return (await setup.net.tables()).daily_spend.find((row) => row.day === TODAY)?.total_usd;
}

describe("recovery replays and switches back (criterion 5)", () => {
  it("replays the memory ledger rows, switches back, clears memory and logs state_recovered", async () => {
    const setup = degradedSetup();
    const { net, state, log, health, scheduler } = setup;
    await state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.25)] });
    net.down();
    await memoryTurn(setup, T0 + 1, 0.125);
    await memoryTurn(setup, T0 + 2, 0.0625);
    const memory = state.holder.store;
    expect(scheduler.run).not.toBeNull();
    expect(await state.holder.probe()).toBe("unreachable");
    expect(state.holder.degraded).toBe(true);
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(state.holder.degraded).toBe(false);
    expect(state.holder.kind).toBe("convex");
    expect(await health()).toMatchObject({ state: "ok", budget: "ok" });
    expect(await remoteTotal(setup)).toBe(0.4375);
    expect((await net.tables()).spend_ledger).toHaveLength(3);
    // Question-log rows written in memory are never replayed (D20).
    expect((await net.tables()).question_log).toEqual([]);
    expect(log.events("state_recovered")).toMatchObject([{ level: "info", replayedSpendRows: 2 }]);
    expect(scheduler.run).toBeNull();
    expect(state.budget.today()?.totalUsd).toBe(0.4375);
    // The next outage builds a fresh memory store: nothing of the old one is replayed twice.
    net.down();
    await state.holder.ping();
    expect(state.holder.store).not.toBe(memory);
    expect((state.holder.store as MemoryStateStore).exportForReplay().spend).toEqual([]);
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.4375);
  });

  it("the timer fires the probe every ASKFOLIO_STATE_RETRY_MS; the system timer never holds the process", async () => {
    const { net, state, scheduler } = degradedSetup({ ASKFOLIO_STATE_RETRY_MS: "1000" });
    net.down();
    await state.holder.ping();
    expect(scheduler.intervalMs).toBe(1000);
    net.up();
    scheduler.run?.();
    await expect.poll(() => state.holder.degraded).toBe(false);
    const handle = systemScheduler.setInterval(() => undefined, 60_000) as NodeJS.Timeout;
    expect(handle.hasRef()).toBe(false);
    systemScheduler.clearInterval(handle);
  });

  it("stops the probe and the memory retention on shutdown", async () => {
    const { net, state, scheduler } = degradedSetup();
    net.down();
    await state.holder.ping();
    const memory = state.holder.store as MemoryStateStore;
    let stopped = 0;
    const stop = memory.stopRetention.bind(memory);
    memory.stopRetention = () => {
      stopped += 1;
      stop();
    };
    state.stop();
    expect(scheduler.run).toBeNull();
    expect(stopped).toBe(1);
  });
});

describe("turns in flight across a recovery (criterion 5)", () => {
  it("waits while a turn is in flight on memory; the turn finishes on memory and is replayed", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    expect(turn?.kind).toBe("memory");
    net.up();
    expect(await state.holder.probe()).toBe("busy");
    expect(state.holder.degraded).toBe(true);
    await turn?.finish(finishInput({ now: T0 + 1, spend: [spendRow(T0 + 1, 0.5)] }));
    expect(await remoteTotal(setup)).toBeUndefined();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.5);
  });

  it("a turn admitted while the probe's ping is answering counts before the probe looks", async () => {
    const { net, state } = degradedSetup();
    net.down();
    await state.holder.ping();
    net.up();
    const release = net.hold("ping");
    const probing = state.holder.probe();
    release();
    const admitting = state.holder.admitTurn(admitInput({ now: T0 }));
    // Counted in flight from before the store call, synchronously.
    expect(state.holder.inFlightTurns()).toBe(1);
    expect(await probing).toBe("busy");
    const { turn } = await admitting;
    expect(turn?.kind).toBe("memory");
    await turn?.finish(finishInput({ now: T0, spend: [spendRow(T0, 0.25)] }));
    expect(await state.holder.probe()).toBe("recovered");
  });

  it("a finish after release counts in flight again until its rows landed", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    turn?.release();
    expect(state.holder.inFlightTurns()).toBe(0);
    const finishing = turn?.finish(finishInput({ now: T0, spend: [spendRow(T0, 0.125)] }));
    expect(state.holder.inFlightTurns()).toBe(1);
    await finishing;
    expect(state.holder.inFlightTurns()).toBe(0);
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.125);
  });

  it("a lease finished after release and after recovery finishes on Convex, not on the dropped memory store", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    expect(turn?.kind).toBe("memory");
    turn?.release();
    const dropped = state.holder.store as MemoryStateStore;
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    await turn?.finish(finishInput({ now: T0 + 1, spend: [spendRow(T0 + 1, 0.125)] }));
    expect(await remoteTotal(setup)).toBe(0.125);
    expect(dropped.inspect().spend_ledger).toEqual([]);
  });

  it("a release during a finish leaves the count to the finish", async () => {
    const { net, state } = degradedSetup();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    const release = net.hold("finishTurn");
    const finishing = turn?.finish(finishInput({ now: T0 }));
    turn?.release();
    expect(state.holder.inFlightTurns()).toBe(1);
    release();
    await finishing;
    expect(state.holder.inFlightTurns()).toBe(0);
  });

  it("a released lease (a route's finally) unblocks recovery, once", async () => {
    const { net, state } = degradedSetup();
    net.down();
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    turn?.release();
    turn?.release();
    expect(state.holder.inFlightTurns()).toBe(0);
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
  });

  it("a turn admitted on Convex never blocks recovery and finishes on Convex", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    expect(turn?.kind).toBe("convex");
    net.down();
    await state.holder.ping();
    expect(state.holder.degraded).toBe(true);
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    await turn?.finish(
      finishInput({
        now: T0 + 1,
        conversation: 1,
        messages: { user: "q", assistant: "a" },
        spend: [spendRow(T0 + 1, 0.25)],
      }),
    );
    expect(await remoteTotal(setup)).toBe(0.25);
    expect((await setup.net.tables()).conversations).toHaveLength(1);
  });

  it("a Convex turn finishing during the outage falls over to memory and its spend is replayed", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    const { turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    net.down();
    await turn?.finish(finishInput({ now: T0 + 1, spend: [spendRow(T0 + 1, 0.125)] }));
    expect(state.holder.degraded).toBe(true);
    expect(await remoteTotal(setup)).toBeUndefined();
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.125);
  });
});

describe("a replay that fails (criterion 5)", () => {
  it("stays degraded on a failed replay and replays at the next probe, once", async () => {
    const setup = degradedSetup();
    const { net, state, log, health } = setup;
    net.down();
    await memoryTurn(setup, T0, 0.25);
    net.up();
    net.failNext("replayDegraded", "connection");
    expect(await state.holder.probe()).toBe("replay_failed");
    expect(state.holder.degraded).toBe(true);
    expect(await health()).toMatchObject({ state: "degraded" });
    expect(log.events("state_recovery_failed")).toMatchObject([
      { level: "warn", errorClass: "TypeError", unavailable: true },
    ]);
    expect(await remoteTotal(setup)).toBeUndefined();
    await memoryTurn(setup, T0 + 1, 0.125);
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.375);
  });

  it("a replay that commits and then times out errs on the safe side: spend twice, counters once", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    await memoryTurn(setup, T0, 0.25);
    net.up();
    net.failNext("replayDegraded", "commit-then-timeout");
    expect(await state.holder.probe()).toBe("replay_failed");
    expect(state.holder.degraded).toBe(true);
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.5);
    const life = (await net.tables()).rate_counters.find(
      (c) => c.key === `session:${sessionId(1)}:msg` && c.window === "life",
    );
    expect(life?.count).toBe(1);
  });

  it("a replay refused as a function error stays degraded and does not switch twice", async () => {
    const { net, state, log } = degradedSetup();
    net.down();
    await state.holder.ping();
    net.up();
    net.failNext("replayDegraded", "validator");
    expect(await state.holder.probe()).toBe("replay_failed");
    expect(log.events("state_recovery_failed")).toMatchObject([{ unavailable: false }]);
    expect(log.events("state_degraded")).toHaveLength(1);
    expect(await state.holder.probe()).toBe("recovered");
  });

  it("probes never overlap", async () => {
    const { net, state } = degradedSetup();
    net.down();
    await state.holder.ping();
    net.up();
    const release = net.hold("ping");
    const first = state.holder.probe();
    expect(await state.holder.probe()).toBe("idle");
    release();
    expect(await first).toBe("recovered");
    expect(await state.holder.probe()).toBe("idle");
  });
});

describe("calls during the replay", () => {
  it("wait for the replay and run on Convex once it succeeded", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    await memoryTurn(setup, T0, 0.25);
    net.up();
    const release = net.hold("replayDegraded");
    const probing = state.holder.probe();
    await expect.poll(() => net.calls.at(-1)).toBe("replayDegraded");
    const memory = state.holder.store as MemoryStateStore;
    let settled = false;
    const created = state.holder
      .createSession(createSessionInput({ now: T0 + 1, session: 9 }))
      .finally(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    expect(await probing).toBe("recovered");
    expect((await created).ok).toBe(true);
    const sessions = (await net.tables()).sessions.map((s) => s.session_id);
    expect(sessions).toContain(sessionId(9));
    expect(memory.inspect().sessions.map((s) => s.session_id)).not.toContain(sessionId(9));
  });

  it("run on memory when the replay failed, and are replayed at the next probe", async () => {
    const setup = degradedSetup();
    const { net, state } = setup;
    net.down();
    await state.holder.ping();
    net.up();
    const release = net.hold("replayDegraded");
    net.failNext("replayDegraded", "timeout");
    const probing = state.holder.probe();
    await expect.poll(() => net.calls.at(-1)).toBe("replayDegraded");
    const spent = state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.125)] });
    release();
    expect(await probing).toBe("replay_failed");
    await spent;
    expect(await remoteTotal(setup)).toBeUndefined();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(0.125);
  });
});

describe("conversations and sessions across the switch (criterion 7)", () => {
  it("a conversation started before the switch is not_found in degraded mode", async () => {
    const { net, state } = degradedSetup();
    const first = await state.holder.admitTurn(admitInput({ now: T0 }));
    await first.turn?.finish(
      finishInput({ now: T0, conversation: 1, messages: { user: "q", assistant: "a" } }),
    );
    net.down();
    const next = await state.holder.admitTurn(admitInput({ now: T0 + 1, conversation: 1 }));
    expect(next.admission).toMatchObject({ ok: false, code: "not_found" });
    expect(next.turn).toBeNull();
    expect(state.holder.degraded).toBe(true);
    expect(state.holder.inFlightTurns()).toBe(0);
  });

  it("a valid token's session gets a record on first use in memory", async () => {
    const { net, state } = degradedSetup();
    await state.holder.createSession(createSessionInput({ now: T0, session: 3, ip: 4 }));
    net.down();
    const { admission } = await state.holder.admitTurn(
      admitInput({ now: T0 + 1, session: 3, ip: 4 }),
    );
    expect(admission.ok).toBe(true);
    const memory = state.holder.store as MemoryStateStore;
    const record = memory.inspect().sessions.find((s) => s.session_id === sessionId(3));
    expect(record).toMatchObject({ revoked: false, messages: 1 });
    expect(record?.ip_hash).not.toBe("");
  });

  it("conversations started during the outage are lost at recovery (not_found on Convex)", async () => {
    const { net, state } = degradedSetup();
    net.down();
    const first = await state.holder.admitTurn(admitInput({ now: T0 }));
    await first.turn?.finish(
      finishInput({ now: T0, conversation: 2, messages: { user: "q", assistant: "a" } }),
    );
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    const next = await state.holder.admitTurn(admitInput({ now: T0 + 1, conversation: 2 }));
    expect(next.admission).toMatchObject({ ok: false, code: "not_found" });
    expect((await net.tables()).conversations.map((c) => c.conversation_id)).not.toContain(
      conversationId(2),
    );
  });
});
