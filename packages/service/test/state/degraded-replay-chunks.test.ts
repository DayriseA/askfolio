// Chunked replay of degraded mode (docs/05 §8.5 "Recovery"). Recovery sends what memory
// recorded as a sequence of `replayDegraded` calls, each within the replay ceilings of
// `@askfolio/shared`, ledger rows first; each chunk that committed is marked replayed in memory, so
// the next probe resumes after it. The convex-test deployment enforces the per-mutation limits of
// Convex (16 000 documents written, 4096 index ranges read), and every call's arrays are checked
// against the 8192-element limit, so a chunk past the limits fails as it would live. Faults:
// a failure at chunk k, a chunk that commits and then times out, calls and a lease finished on
// memory between two chunks.
import {
  CONVEX_MAX_ARRAY_ELEMENTS,
  type CounterValue,
  REPLAY_CHUNK_MAX_ELEMENTS,
  REPLAY_CHUNK_MAX_HALVINGS,
  REPLAY_CHUNK_MAX_READS,
  REPLAY_CHUNK_MAX_WRITES,
  REPLAY_COSTS,
  type SpendRow,
} from "@askfolio/shared";
import type { MemoryStateStore, ReplayExport, StateTables } from "@askfolio/state";
import {
  admitInput,
  createSessionInput,
  finishInput,
  ipHash,
  readTables,
  sessionId,
  spendRow,
} from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { replayCeilings, replayChunks } from "../../src/state/recovery.js";
import { T0 } from "../helpers.js";
import { degradedSetup, type Fault, type FaultyNetworkOptions, TODAY } from "./degraded-harness.js";

const HOUR_MS = 3_600_000;
const HOUR_START = T0 - (T0 % HOUR_MS);
/** A dyadic cost: sums of thousands of rows stay exact, and far under the budget. */
const COST = 2 ** -20;
const SLOW = 180_000;
/**
 * Timeout of a test that replays at least a full chunk through convex-test: a few seconds alone,
 * past the 5 s default when every package suite runs in parallel.
 */
const LARGE_REPLAY = 60_000;

/** The most ledger rows one chunk holds. */
const ROWS_PER_CHUNK = Math.min(
  REPLAY_CHUNK_MAX_ELEMENTS,
  Math.floor((REPLAY_CHUNK_MAX_WRITES - REPLAY_COSTS.call.writes) / REPLAY_COSTS.spend.writes),
  Math.floor((REPLAY_CHUNK_MAX_READS - REPLAY_COSTS.call.reads) / REPLAY_COSTS.spend.reads),
);

type Setup = ReturnType<typeof degradedSetup>;

const rows = (n: number, from = 0): SpendRow[] =>
  Array.from({ length: n }, (_, i) => spendRow(T0, COST, { request_id: `req-${from + i}` }));

const ipCounters = (n: number): CounterValue[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `ip:${ipHash(i + 1)}:msg`,
    window: "hour",
    windowStart: HOUR_START,
    count: (i % 7) + 1,
  }));

const sessionCounters = (n: number): CounterValue[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `session:${sessionId(i + 1)}:msg`,
    window: "life",
    windowStart: 0,
    count: (i % 5) + 1,
  }));

/** Convex with its per-mutation limits enforced; degraded, memory holding `content`. */
async function degradedWith(
  content: { spend?: SpendRow[]; counters?: CounterValue[]; revokedSessions?: string[] },
  convex: FaultyNetworkOptions = {},
): Promise<{ setup: Setup; memory: MemoryStateStore }> {
  const setup = degradedSetup({}, { convex: { transactionLimits: true, ...convex } });
  setup.net.down();
  await setup.state.holder.ping();
  const memory = setup.state.holder.store as MemoryStateStore;
  if (content.spend !== undefined) {
    await setup.state.holder.recordSpend({ now: T0, rows: content.spend });
  }
  await memory.replayDegraded({
    now: T0,
    spend: [],
    counters: content.counters ?? [],
    revokedSessions: content.revokedSessions ?? [],
  });
  setup.net.up();
  return { setup, memory };
}

/** What the replay calls made since call number `from` carried (without `now` and the secret). */
function replayCalls(setup: Setup, from = 0): ReplayExport[] {
  return setup.net.calls.flatMap((operation, i) => {
    if (operation !== "replayDegraded" || i < from) return [];
    const { spend, counters, revokedSessions } = setup.net.args[i] as ReplayExport;
    return [{ spend, counters, revokedSessions }];
  });
}

/** Chunk `i` of `plan`. */
function chunkAt(plan: readonly ReplayExport[], i: number): ReplayExport {
  const chunk = plan[i];
  if (chunk === undefined) throw new Error(`no chunk ${i}`);
  return chunk;
}

type Sizes = { spend: number; counters: number; revokedSessions: number };

const sizesOf = (call: ReplayExport): Sizes => ({
  spend: call.spend.length,
  counters: call.counters.length,
  revokedSessions: call.revokedSessions.length,
});

/** Every array within the replay ceilings, the worst-case cost within the write and read ceilings. */
function withinCeilings(sizes: Sizes): boolean {
  const cost = (key: "writes" | "reads") =>
    REPLAY_COSTS.call[key] +
    sizes.spend * REPLAY_COSTS.spend[key] +
    sizes.counters * REPLAY_COSTS.counter[key] +
    sizes.revokedSessions * REPLAY_COSTS.revocation[key];
  return (
    [sizes.spend, sizes.counters, sizes.revokedSessions].every(
      (length) => length <= REPLAY_CHUNK_MAX_ELEMENTS && length < CONVEX_MAX_ARRAY_ELEMENTS,
    ) &&
    cost("writes") <= REPLAY_CHUNK_MAX_WRITES &&
    cost("reads") <= REPLAY_CHUNK_MAX_READS
  );
}

function expectWithinCeilings(call: ReplayExport): void {
  expect(withinCeilings(sizesOf(call)), JSON.stringify(sizesOf(call))).toBe(true);
}

/** Whether one more element in the array `field` would still fit `chunk`. */
function fits(chunk: ReplayExport, field: keyof Sizes): boolean {
  const sizes = sizesOf(chunk);
  return withinCeilings({ ...sizes, [field]: sizes[field] + 1 });
}

/** The day's total in Convex (summed over the shards, when the replay ran on shards). */
async function remoteTotal(setup: Setup): Promise<number> {
  return (await remoteTables(setup)).daily_spend
    .filter((row) => row.day === TODAY)
    .reduce((total, row) => total + row.total_usd, 0);
}

async function memoryTotal(memory: MemoryStateStore): Promise<number> {
  return (await memory.budgetState(TODAY)).totalUsd;
}

const spendOf = (chunk: ReplayExport): number =>
  chunk.spend.reduce((total, row) => total + row.cost_usd, 0);

/** Every table of the deployment, or of every shard when the replay calls ran on shards. */
async function remoteTables(setup: Setup): Promise<StateTables> {
  const all = [await setup.net.tables(), ...(await Promise.all(setup.net.shards.map(readTables)))];
  const merged = <T extends keyof StateTables>(table: T) =>
    all.flatMap((tables) => tables[table] as readonly unknown[]) as StateTables[T];
  return {
    daily_salts: merged("daily_salts"),
    sessions: merged("sessions"),
    conversations: merged("conversations"),
    conversation_messages: merged("conversation_messages"),
    rate_counters: merged("rate_counters"),
    spend_ledger: merged("spend_ledger"),
    daily_spend: merged("daily_spend"),
    question_log: merged("question_log"),
  };
}

/** Every memory counter has exactly its memory value in Convex. */
async function expectCountersEqual(setup: Setup, memory: MemoryStateStore): Promise<void> {
  const remote = new Map(
    (await remoteTables(setup)).rate_counters.map((c) => [
      `${c.key}|${c.window}|${c.window_start}`,
      c.count,
    ]),
  );
  for (const counter of memory.exportForReplay().counters) {
    expect(remote.get(`${counter.key}|${counter.window}|${counter.windowStart}`)).toBe(
      counter.count,
    );
  }
}

describe("the chunk plan", () => {
  it("halved ceilings, down to the floor, still hold one element of each kind at its worst case", () => {
    expect(replayCeilings(0)).toEqual({
      elements: REPLAY_CHUNK_MAX_ELEMENTS,
      writes: REPLAY_CHUNK_MAX_WRITES,
      reads: REPLAY_CHUNK_MAX_READS,
    });
    expect(replayCeilings(1).elements).toBe(REPLAY_CHUNK_MAX_ELEMENTS / 2);
    const floor = replayCeilings(REPLAY_CHUNK_MAX_HALVINGS);
    expect(replayCeilings(REPLAY_CHUNK_MAX_HALVINGS + 3)).toEqual(floor);
    for (const cost of [REPLAY_COSTS.spend, REPLAY_COSTS.counter, REPLAY_COSTS.revocation]) {
      expect(floor.elements).toBeGreaterThanOrEqual(1);
      expect(REPLAY_COSTS.call.writes + cost.writes).toBeLessThanOrEqual(floor.writes);
      expect(REPLAY_COSTS.call.reads + cost.reads).toBeLessThanOrEqual(floor.reads);
    }
    const pending = { spend: rows(100), counters: sessionCounters(20), revokedSessions: [] };
    const chunks = replayChunks(pending, floor);
    expect(chunks.every((chunk) => chunk.spend.length + chunk.counters.length > 0)).toBe(true);
    expect(chunks.flatMap((chunk) => chunk.spend)).toEqual(pending.spend);
  });

  it("nothing pending is one empty chunk", () => {
    expect(replayChunks({ spend: [], counters: [], revokedSessions: [] })).toEqual([
      { spend: [], counters: [], revokedSessions: [] },
    ]);
  });

  it("one chunk's worth of ledger rows is one chunk; one row more is two", () => {
    expect(ROWS_PER_CHUNK).toBe(REPLAY_CHUNK_MAX_ELEMENTS);
    const full = rows(ROWS_PER_CHUNK);
    expect(replayChunks({ spend: full, counters: [], revokedSessions: [] })).toHaveLength(1);
    const more = replayChunks({
      spend: rows(ROWS_PER_CHUNK + 1),
      counters: [],
      revokedSessions: [],
    });
    expect(more.map((chunk) => chunk.spend.length)).toEqual([ROWS_PER_CHUNK, 1]);
  });

  it("keeps the order, ledger rows first, every chunk within the ceilings", () => {
    const pending: ReplayExport = {
      spend: rows(4321),
      counters: [...sessionCounters(700), ...ipCounters(900)],
      revokedSessions: Array.from({ length: 2500 }, (_, i) => sessionId(10_000 + i)),
    };
    const chunks = replayChunks(pending);
    for (const chunk of chunks) expectWithinCeilings(chunk);
    expect(chunks.flatMap((chunk) => chunk.spend)).toEqual(pending.spend);
    expect(chunks.flatMap((chunk) => chunk.counters)).toEqual(pending.counters);
    expect(chunks.flatMap((chunk) => chunk.revokedSessions)).toEqual(pending.revokedSessions);
    // No chunk carries a counter or a revocation while a later chunk still carries ledger rows.
    const lastWithRows = chunks.findLastIndex((chunk) => chunk.spend.length > 0);
    const firstWithOthers = chunks.findIndex(
      (chunk) => chunk.counters.length > 0 || chunk.revokedSessions.length > 0,
    );
    expect(firstWithOthers).toBeGreaterThanOrEqual(lastWithRows);
    // Chunks are filled: none but the last could have taken the next element.
    for (let i = 0; i + 1 < chunks.length; i += 1) {
      const next = chunkAt(chunks, i + 1);
      const field =
        next.spend.length > 0 ? "spend" : next.counters.length > 0 ? "counters" : "revokedSessions";
      expect(fits(chunkAt(chunks, i), field)).toBe(false);
    }
    expect(chunks.length).toBeGreaterThan(6);
  });
});

describe("replay in chunks", { timeout: LARGE_REPLAY }, () => {
  it("exactly one chunk's worth of ledger rows replays in one call", async () => {
    const { setup, memory } = await degradedWith({ spend: rows(ROWS_PER_CHUNK) });
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(replayCalls(setup)).toHaveLength(1);
    expect((await setup.net.tables()).spend_ledger).toHaveLength(ROWS_PER_CHUNK);
    expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
  });

  it("one row more replays in two calls", async () => {
    const { setup, memory } = await degradedWith({ spend: rows(ROWS_PER_CHUNK + 1) });
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(replayCalls(setup).map((call) => call.spend.length)).toEqual([ROWS_PER_CHUNK, 1]);
    expect((await setup.net.tables()).spend_ledger).toHaveLength(ROWS_PER_CHUNK + 1);
    expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
  });

  it(
    "20 000 ledger rows and 9 000 counters replay completely, no call past the limits",
    async () => {
      const spend = rows(20_000);
      const counters = [...ipCounters(8500), ...sessionCounters(500)];
      // Each replay call on a deployment of its own (the limits are per mutation; convex-test
      // would take minutes to replay this into one deployment).
      const { setup, memory } = await degradedWith(
        { spend, counters },
        { shardOperations: ["replayDegraded"] },
      );
      // The same content in one call exceeds the limits of Convex: a single mutation would fail at
      // every probe.
      await expect(
        setup.store.replayDegraded({ now: T0, ...memory.exportForReplay() }),
      ).rejects.toThrow();
      expect((await remoteTables(setup)).spend_ledger).toEqual([]);
      const from = setup.net.calls.length;
      const plan = replayChunks(memory.pendingReplay());

      expect(await setup.state.holder.probe()).toBe("recovered");
      const calls = replayCalls(setup, from);
      expect(calls).toEqual(plan);
      expect(calls.length).toBeGreaterThan(20);
      for (const call of calls) expectWithinCeilings(call);
      expect(calls.some((call) => call.spend.length > 0 && call.counters.length > 0)).toBe(false);
      const tables = await remoteTables(setup);
      expect(tables.spend_ledger).toHaveLength(20_000);
      expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
      expect(tables.rate_counters).toHaveLength(9000);
      await expectCountersEqual(setup, memory);
      expect(setup.log.events("state_recovered")).toMatchObject([{ replayedSpendRows: 20_000 }]);
    },
    SLOW,
  );
});

describe("a replay failing at chunk k of n", { timeout: LARGE_REPLAY }, () => {
  const FAILURES: Fault[] = ["connection", "http503", "timeout", "validator", "handler"];

  it.each(FAILURES)(
    "%s at chunk 3 of 4 stays degraded; the next probe sends chunks 3 and 4 only",
    async (fault) => {
      const { setup, memory } = await degradedWith({
        spend: rows(2 * ROWS_PER_CHUNK + 10),
        counters: ipCounters(600),
      });
      const plan = replayChunks(memory.pendingReplay());
      expect(plan).toHaveLength(4);
      setup.net.failNth("replayDegraded", 3, fault);

      expect(await setup.state.holder.probe()).toBe("replay_failed");
      expect(setup.state.holder.degraded).toBe(true);
      // A function error is not an outage; either way the process switched once.
      const unavailable = fault !== "validator" && fault !== "handler";
      expect(setup.log.events("state_recovery_failed")).toMatchObject([
        { level: "warn", committedChunks: 2, chunks: 4, unavailable },
      ]);
      expect(setup.log.events("state_degraded")).toHaveLength(1);
      const committed = spendOf(chunkAt(plan, 0)) + spendOf(chunkAt(plan, 1));
      expect(await remoteTotal(setup)).toBe(committed);
      // The remote mirror saw the committed chunks: a higher `T` lowers the degraded allowance.
      expect(setup.state.budget.today()?.totalUsd).toBe(committed);
      expect(chunkAt(plan, 2).spend).toHaveLength(10);
      expect(memory.pendingReplay()).toEqual({
        spend: chunkAt(plan, 2).spend,
        counters: [...chunkAt(plan, 2).counters, ...chunkAt(plan, 3).counters],
        revokedSessions: [],
      });

      // A timeout halves the ceilings for the next probe; any other failure keeps them.
      const pending = memory.pendingReplay();
      const from = setup.net.calls.length;
      expect(await setup.state.holder.probe()).toBe("recovered");
      expect(replayCalls(setup, from)).toEqual(
        fault === "timeout"
          ? replayChunks(pending, replayCeilings(1))
          : [chunkAt(plan, 2), chunkAt(plan, 3)],
      );
      // No chunk committed and then failed: the day's total is the memory spend, exactly.
      expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
      expect((await setup.net.tables()).spend_ledger).toHaveLength(2 * ROWS_PER_CHUNK + 10);
      await expectCountersEqual(setup, memory);
    },
  );

  it("a failure at the first chunk sends nothing twice and replays everything later", async () => {
    const { setup, memory } = await degradedWith({
      spend: rows(ROWS_PER_CHUNK + 5),
      counters: ipCounters(30),
    });
    setup.net.failNth("replayDegraded", 1, "timeout");
    expect(await setup.state.holder.probe()).toBe("replay_failed");
    expect(await setup.health()).toMatchObject({ state: "degraded" });
    expect(setup.log.events("state_recovery_failed")).toMatchObject([
      { level: "warn", errorClass: "TimeoutError", unavailable: true },
    ]);
    expect(await remoteTotal(setup)).toBe(0);
    expect(memory.pendingReplay()).toEqual(memory.exportForReplay());
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
    await expectCountersEqual(setup, memory);
  });
});

describe("a chunk that commits and then times out", { timeout: LARGE_REPLAY }, () => {
  it("is sent again: the total is at most one chunk above the memory spend, never below; counters equal", async () => {
    const revoked = Array.from({ length: 20 }, (_, i) => sessionId(500 + i));
    const { setup, memory } = await degradedWith({
      spend: rows(2 * ROWS_PER_CHUNK + 100),
      counters: [...ipCounters(40), ...sessionCounters(10)],
      revokedSessions: revoked,
    });
    const plan = replayChunks(memory.pendingReplay());
    expect(plan).toHaveLength(3);
    expect(chunkAt(plan, 2).spend).toHaveLength(100);
    expect(chunkAt(plan, 2).counters).toHaveLength(50);
    setup.net.failNth("replayDegraded", 3, "commit-then-timeout");

    expect(await setup.state.holder.probe()).toBe("replay_failed");
    expect(setup.state.holder.degraded).toBe(true);
    const from = setup.net.calls.length;
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(replayCalls(setup, from)).toEqual([chunkAt(plan, 2)]);

    const total = await remoteTotal(setup);
    const spent = await memoryTotal(memory);
    expect(total).toBeGreaterThanOrEqual(spent);
    expect(total - spent).toBeLessThanOrEqual(spendOf(chunkAt(plan, 2)));
    expect(total).toBe(spent + spendOf(chunkAt(plan, 2)));
    await expectCountersEqual(setup, memory);
    const sessions = (await setup.net.tables()).sessions;
    for (const id of revoked) {
      expect(sessions.filter((session) => session.session_id === id)).toMatchObject([
        { revoked: true },
      ]);
    }
  });
});

describe("a chunk too large to commit within the deadline", {
  timeout: LARGE_REPLAY,
}, () => {
  it(
    "commits then times out at every size above an eighth of a chunk: the replay completes through smaller chunks",
    async () => {
      const { setup, memory } = await degradedWith({
        spend: rows(2 * ROWS_PER_CHUNK),
        counters: ipCounters(100),
      });
      const eighth = ROWS_PER_CHUNK / 8;
      setup.net.faultWhen("replayDegraded", (args) =>
        (args.spend as unknown[]).length > eighth ? "commit-then-timeout" : null,
      );
      for (let probe = 0; probe < 3; probe += 1) {
        expect(await setup.state.holder.probe()).toBe("replay_failed");
      }
      expect(setup.log.events("state_recovery_failed").map((event) => event.halvings)).toEqual([
        1, 2, 3,
      ]);
      const from = setup.net.calls.length;
      expect(await setup.state.holder.probe()).toBe("recovered");
      for (const call of replayCalls(setup, from)) {
        expect(withinCeilings({ ...sizesOf(call) })).toBe(true);
        expect(call.spend.length).toBeLessThanOrEqual(eighth);
      }
      // The first chunk of each failed probe committed: 2000, then 1000, then 500 rows twice. Only
      // ever above the memory spend, and less than two full chunks above it.
      const extra = (await remoteTotal(setup)) - (await memoryTotal(memory));
      expect(extra).toBe((ROWS_PER_CHUNK + ROWS_PER_CHUNK / 2 + ROWS_PER_CHUNK / 4) * COST);
      expect(extra).toBeGreaterThan(0);
      expect(extra).toBeLessThan(2 * ROWS_PER_CHUNK * COST);
      await expectCountersEqual(setup, memory);
      expect(setup.log.events("state_recovered")).toMatchObject([
        { replayedSpendRows: 2 * ROWS_PER_CHUNK },
      ]);

      // The full ceilings are back: the next outage's full chunk is one call again.
      setup.net.faultWhen("replayDegraded", null);
      setup.net.down();
      await setup.state.holder.ping();
      await setup.state.holder.recordSpend({ now: T0, rows: rows(ROWS_PER_CHUNK, 10_000) });
      setup.net.up();
      const next = setup.net.calls.length;
      expect(await setup.state.holder.probe()).toBe("recovered");
      // (The memory store of that outage starts from the counters seen, sent after the rows.)
      expect(replayCalls(setup, next)[0]?.spend).toHaveLength(ROWS_PER_CHUNK);
      // `replayedSpendRows` counts the rows of that probe only.
      expect(setup.log.events("state_recovered").at(-1)).toMatchObject({
        replayedSpendRows: ROWS_PER_CHUNK,
      });
    },
    SLOW,
  );

  it("timeouts at every size stop halving at the floor; the floor's chunks replay once Convex answers in time", async () => {
    const { setup, memory } = await degradedWith({ spend: rows(10) });
    setup.net.faultWhen("replayDegraded", () => "timeout");
    for (let probe = 0; probe < REPLAY_CHUNK_MAX_HALVINGS + 2; probe += 1) {
      expect(await setup.state.holder.probe()).toBe("replay_failed");
    }
    expect(setup.log.events("state_recovery_failed").map((event) => event.halvings)).toEqual([
      1, 2, 3, 4, 5, 6, 6, 6,
    ]);
    expect(await remoteTotal(setup)).toBe(0);
    setup.net.faultWhen("replayDegraded", null);
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
  });

  it("an outage other than a timeout keeps the ceilings", async () => {
    const { setup } = await degradedWith({ spend: rows(ROWS_PER_CHUNK) });
    setup.net.failNth("replayDegraded", 1, "connection");
    expect(await setup.state.holder.probe()).toBe("replay_failed");
    expect(setup.log.events("state_recovery_failed")).toMatchObject([{ halvings: 0 }]);
    const from = setup.net.calls.length;
    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(replayCalls(setup, from)).toHaveLength(1);
  });
});

describe("calls between two chunks", { timeout: LARGE_REPLAY }, () => {
  async function heldBetweenChunks(setup: Setup) {
    const first = setup.net.hold("replayDegraded");
    const second = setup.net.hold("replayDegraded");
    const from = setup.net.calls.length;
    const probing = setup.state.holder.probe();
    first();
    await expect.poll(() => replayCalls(setup, from).length).toBe(2);
    return { probing, release: second, from };
  }

  const settles = async (promise: Promise<unknown>): Promise<boolean> => {
    let settled = false;
    void promise.finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    return settled;
  };

  it("wait for the gate and run on Convex once the last chunk committed", async () => {
    const { setup, memory } = await degradedWith({ spend: rows(ROWS_PER_CHUNK + 1) });
    const { probing, release } = await heldBetweenChunks(setup);
    const created = setup.state.holder.createSession(createSessionInput({ now: T0, session: 9 }));
    const spent = setup.state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.125)] });
    expect(await settles(created)).toBe(false);
    expect(await settles(spent)).toBe(false);
    release();
    expect(await probing).toBe("recovered");
    expect((await created).ok).toBe(true);
    await spent;
    const tables = await setup.net.tables();
    expect(tables.sessions.map((s) => s.session_id)).toContain(sessionId(9));
    expect(memory.inspect().sessions.map((s) => s.session_id)).not.toContain(sessionId(9));
    expect(await remoteTotal(setup)).toBe((await memoryTotal(memory)) + 0.125);
  });

  it("a lease finished on memory between two chunks is not lost: the next probe replays it", async () => {
    const setup = degradedSetup({}, { convex: { transactionLimits: true } });
    setup.net.down();
    const { turn } = await setup.state.holder.admitTurn(admitInput({ now: T0, ip: 3 }));
    expect(turn?.kind).toBe("memory");
    // A route's `finally` released the lease before the turn's rows were written.
    turn?.release();
    await setup.state.holder.recordSpend({ now: T0, rows: rows(ROWS_PER_CHUNK + 1) });
    const memory = setup.state.holder.store as MemoryStateStore;
    setup.net.up();

    const { probing, release, from } = await heldBetweenChunks(setup);
    // The finish is bound to memory: it lands at once, after the chunks were built.
    await turn?.finish(
      finishInput({
        now: T0,
        spend: [spendRow(T0, 0.125, { request_id: "late" })],
        offTopic: true,
        maxOffTopicPerSession: 1,
      }),
    );
    const created = setup.state.holder.createSession(
      createSessionInput({ now: T0, session: 7, ip: 4 }),
    );
    expect(await settles(created)).toBe(false);
    release();
    expect(await probing).toBe("busy");
    expect(setup.state.holder.degraded).toBe(true);
    expect(setup.log.events("state_recovery_deferred")).toMatchObject([{ chunks: 2 }]);
    // No chunk carried what memory received after the gate closed.
    const sent = replayCalls(setup, from).flatMap((call) => call.spend);
    expect(sent.some((row) => row.request_id === "late")).toBe(false);
    // The waiting call ran on memory, the store in use once the replay settled.
    expect((await created).ok).toBe(true);
    expect(memory.inspect().sessions.map((s) => s.session_id)).toContain(sessionId(7));

    expect(await setup.state.holder.probe()).toBe("recovered");
    expect(await remoteTotal(setup)).toBe(await memoryTotal(memory));
    expect((await setup.net.tables()).spend_ledger).toHaveLength(ROWS_PER_CHUNK + 2);
    await expectCountersEqual(setup, memory);
    const session = (await setup.net.tables()).sessions.find((s) => s.session_id === sessionId(1));
    expect(session?.revoked).toBe(true);
  });
});
