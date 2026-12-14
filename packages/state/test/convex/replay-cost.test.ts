// @vitest-environment edge-runtime
// The cost model of the chunked replay (docs/05 §8.5 "Recovery"): `REPLAY_COSTS` bounds
// what `spend.replayDegraded` writes and reads per element, so a chunk planned within the replay
// ceilings of `@askfolio/shared` stays within them on the real handler. convex-test enforces the
// ceilings as its transaction limits; each chunk holds the most elements of one kind, each one at
// its worst case (a new session for every counter and revocation, a `life` counter mirrored in
// its session record).
import {
  CONVEX_MAX_ARRAY_ELEMENTS,
  CONVEX_MAX_DOCUMENTS_WRITTEN,
  CONVEX_MAX_INDEX_RANGES_READ,
  type CounterValue,
  REPLAY_CHUNK_MAX_ELEMENTS,
  REPLAY_CHUNK_MAX_READS,
  REPLAY_CHUNK_MAX_WRITES,
  REPLAY_COSTS,
  type SpendRow,
} from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { ipHash, sessionId, spendRow, T0, T0_HOUR } from "../conformance/harness.js";
import { makeConvex, makeStore, readTables } from "./harness.js";

/** The most elements of one kind a chunk holds under the replay ceilings. */
function capacity(cost: { writes: number; reads: number }): number {
  return Math.min(
    REPLAY_CHUNK_MAX_ELEMENTS,
    Math.floor((REPLAY_CHUNK_MAX_WRITES - REPLAY_COSTS.call.writes) / cost.writes),
    Math.floor((REPLAY_CHUNK_MAX_READS - REPLAY_COSTS.call.reads) / cost.reads),
  );
}

/** A deployment whose transaction limits are the replay ceilings. */
function atTheCeilings() {
  const t = makeConvex({
    transactionLimits: {
      documentsWritten: REPLAY_CHUNK_MAX_WRITES,
      databaseQueries: REPLAY_CHUNK_MAX_READS,
    },
  });
  return { t, store: makeStore(t) };
}

const rows = (n: number): SpendRow[] =>
  Array.from({ length: n }, (_, i) => spendRow(T0 + i, 0.001, { request_id: `req-${i}` }));

/** `life` message counters of `n` sessions without a record: placeholder, counter and mirror. */
const sessionCounters = (n: number): CounterValue[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `session:${sessionId(i + 1)}:msg`,
    window: "life",
    windowStart: 0,
    count: 3,
  }));

const revocations = (n: number): string[] => Array.from({ length: n }, (_, i) => sessionId(i + 1));

describe("the replay ceilings", () => {
  test("keep a margin of at least half under the per-mutation limits of Convex", () => {
    expect(REPLAY_CHUNK_MAX_ELEMENTS * 2).toBeLessThanOrEqual(CONVEX_MAX_ARRAY_ELEMENTS);
    expect(REPLAY_CHUNK_MAX_WRITES * 2).toBeLessThanOrEqual(CONVEX_MAX_DOCUMENTS_WRITTEN);
    expect(REPLAY_CHUNK_MAX_READS * 2).toBeLessThanOrEqual(CONVEX_MAX_INDEX_RANGES_READ);
  });
});

describe("REPLAY_COSTS bounds spend.replayDegraded", () => {
  test("a full chunk of ledger rows stays within the ceilings", async () => {
    const { t, store } = atTheCeilings();
    const n = capacity(REPLAY_COSTS.spend);
    expect(n).toBe(REPLAY_CHUNK_MAX_ELEMENTS);
    const budget = await store.replayDegraded({
      now: T0 + n,
      spend: rows(n),
      counters: [],
      revokedSessions: [],
    });
    expect(budget.totalUsd).toBeCloseTo(n * 0.001, 9);
    expect((await readTables(t)).spend_ledger).toHaveLength(n);
  });

  test("a full chunk of worst-case counters stays within the ceilings", async () => {
    const { t, store } = atTheCeilings();
    const n = capacity(REPLAY_COSTS.counter);
    await store.replayDegraded({
      now: T0,
      spend: [],
      counters: sessionCounters(n),
      revokedSessions: [],
    });
    const tables = await readTables(t);
    expect(tables.rate_counters).toHaveLength(n);
    expect(tables.sessions).toHaveLength(n);
    expect(tables.sessions.every((session) => session.messages === 3)).toBe(true);
  });

  test("a full chunk of worst-case revocations stays within the ceilings", async () => {
    const { t, store } = atTheCeilings();
    const n = capacity(REPLAY_COSTS.revocation);
    await store.replayDegraded({
      now: T0,
      spend: [],
      counters: [],
      revokedSessions: revocations(n),
    });
    const sessions = (await readTables(t)).sessions;
    expect(sessions).toHaveLength(n);
    expect(sessions.every((session) => session.revoked)).toBe(true);
  });

  test("a mixed chunk at its worst case stays within the ceilings", async () => {
    const { t, store } = atTheCeilings();
    // 1000 rows, 150 session counters, 100 revocations of other sessions: 2650 writes and 1951
    // index ranges by the cost model.
    const ipCounters: CounterValue[] = [
      { key: `ip:${ipHash(1)}:msg`, window: "hour", windowStart: T0_HOUR, count: 2 },
    ];
    await store.replayDegraded({
      now: T0 + 1000,
      spend: rows(1000),
      counters: [...sessionCounters(149), ...ipCounters],
      revokedSessions: revocations(250).slice(150),
    });
    const tables = await readTables(t);
    expect(tables.spend_ledger).toHaveLength(1000);
    expect(tables.rate_counters).toHaveLength(150);
    expect(tables.sessions.filter((session) => session.revoked)).toHaveLength(100);
  });

  test("the same content in one unbounded call exceeds the limits of Convex", async () => {
    const t = makeConvex({ transactionLimits: true });
    const store = makeStore(t);
    await expect(
      store.replayDegraded({
        now: T0,
        spend: rows(CONVEX_MAX_INDEX_RANGES_READ + 1),
        counters: [],
        revokedSessions: [],
      }),
    ).rejects.toThrow();
    // The mutation is atomic: nothing of it was written.
    expect((await readTables(t)).spend_ledger).toEqual([]);
  });
});
