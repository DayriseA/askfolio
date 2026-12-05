// MemoryStateStore: the conformance suite, plus what only the memory store offers (degraded-mode
// seed and export, the hourly retention timer, `inspect`).
import { readdirSync, readFileSync } from "node:fs";
import { LIMIT_DEFAULTS, RETENTION_INTERVAL_MS, utcDayOf } from "@askfolio/shared";
import { describe, expect, test, vi } from "vitest";
import { StateFunctionError } from "../src/errors.js";
import { MemoryStateStore } from "../src/memory.js";
import {
  admitInput,
  createSessionInput,
  DAY,
  finishInput,
  HOUR,
  ipHash,
  sessionId,
  spendRow,
  T0,
  T0_DAY,
  T0_HOUR,
} from "./conformance/harness.js";
import { describeStateStoreConformance } from "./conformance/index.js";

describeStateStoreConformance("MemoryStateStore", () => {
  const store = new MemoryStateStore();
  return {
    store,
    runRetention: async (now) => {
      store.runRetention(now);
    },
    tables: async () => store.inspect(),
  };
});

describe("the conformance suite", () => {
  test("takes a store factory and never names MemoryStateStore", () => {
    const dir = new URL("./conformance/", import.meta.url);
    const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(5);
    for (const name of files) {
      const text = readFileSync(new URL(name, dir), "utf8");
      expect(text, name).not.toMatch(/MemoryStateStore|memory\.js/);
    }
  });
});

describe("MemoryStateStore: degraded-mode seed", () => {
  const msgLife = `session:${sessionId(1)}:msg`;

  test("starts from known counter values, so a quota one short refuses after one message", async () => {
    const store = new MemoryStateStore({
      seed: {
        now: T0,
        counters: [{ key: msgLife, window: "life", windowStart: 0, count: 119 }],
        revokedSessions: [],
      },
    });
    const limits = { sessionMaxMessages: 120 };
    expect((await store.admitTurn(admitInput({ now: T0 + 1, limits }))).ok).toBe(true);
    const refused = await store.admitTurn(admitInput({ now: T0 + 2, limits }));
    expect(refused.ok === false && refused.code).toBe("rate_limited");
  });

  test("starts from known revocations", async () => {
    const store = new MemoryStateStore({
      seed: { now: T0, counters: [], revokedSessions: [sessionId(4)] },
    });
    const refused = await store.admitTurn(admitInput({ now: T0 + 1, session: 4 }));
    expect(refused.ok === false && refused.code).toBe("unauthorized");
  });

  test("an invalid seed or retention option is refused", () => {
    expect(
      () =>
        new MemoryStateStore({
          seed: {
            now: T0,
            counters: [{ key: msgLife, window: "hour", windowStart: 1, count: 1 }],
            revokedSessions: [],
          },
        }),
    ).toThrow(StateFunctionError);
    expect(() => new MemoryStateStore({ logRetentionDays: 0 })).toThrow(StateFunctionError);
    expect(() => new MemoryStateStore({ logRetentionDays: 1.5 })).toThrow(StateFunctionError);
  });
});

describe("MemoryStateStore: exportForReplay", () => {
  test("returns the ledger rows, counters and revocations recorded since creation", async () => {
    const store = new MemoryStateStore({
      seed: { now: T0, counters: [], revokedSessions: [sessionId(5)] },
    });
    await store.admitTurn(admitInput({ now: T0, ip: 3 }));
    const rows = [spendRow(T0 + 1, 0.25), spendRow(T0 + 2, 0.125, { kind: "judge" })];
    await store.finishTurn(
      finishInput({ now: T0 + 3, spend: rows, offTopic: true, maxOffTopicPerSession: 1 }),
    );
    await store.recordSpend({ now: T0 + 4, rows: [spendRow(T0 + 4, 0.5)] });

    const exported = store.exportForReplay();
    expect(exported.spend).toEqual([...rows, spendRow(T0 + 4, 0.5)]);
    expect(exported.counters).toEqual(
      expect.arrayContaining([
        { key: `session:${sessionId(1)}:msg`, window: "life", windowStart: 0, count: 1 },
        { key: `session:${sessionId(1)}:msg`, window: "hour", windowStart: T0_HOUR, count: 1 },
        { key: `ip:${ipHash(3)}:msg`, window: "hour", windowStart: T0_HOUR, count: 1 },
        { key: `ip:${ipHash(3)}:msg`, window: "day", windowStart: T0_DAY, count: 1 },
        { key: `session:${sessionId(1)}:off_topic`, window: "life", windowStart: 0, count: 1 },
        // The visitor of the question-log row (`ipHash(1)`), 0.375 USD in micro-dollars (D31).
        { key: `ip:${ipHash(1)}:spend`, window: "day", windowStart: T0_DAY, count: 375_000 },
      ]),
    );
    expect(exported.counters).toHaveLength(6);
    expect(exported.revokedSessions.sort()).toEqual([sessionId(1), sessionId(5)]);

    // Replayed into another store, the export reproduces the spend, the quotas and the revocations.
    const remote = new MemoryStateStore();
    const budget = await remote.replayDegraded({ now: T0 + 5, ...exported });
    expect(budget).toEqual({ day: utcDayOf(T0), totalUsd: 0.875, exhausted: false });
    const refused = await remote.admitTurn(admitInput({ now: T0 + 6 }));
    expect(refused.ok === false && refused.code).toBe("unauthorized");
    const ipLimited = await remote.admitTurn(
      admitInput({ now: T0 + 6, session: 7, ip: 3, limits: { rateIpPerHour: 1 } }),
    );
    expect(ipLimited.ok === false && ipLimited.code).toBe("rate_limited");
  });

  test("the export is a copy", async () => {
    const store = new MemoryStateStore();
    await store.recordSpend({ now: T0, rows: [spendRow(T0, 0.25)] });
    const exported = store.exportForReplay();
    (exported.spend[0] as { cost_usd: number }).cost_usd = 99;
    expect(store.exportForReplay().spend[0]?.cost_usd).toBe(0.25);
  });
});

describe("MemoryStateStore: pendingReplay and markReplayed (chunked replay)", () => {
  const msgLife = `session:${sessionId(1)}:msg`;
  const lifeOf = (counters: { key: string; window: string; count: number }[]) =>
    counters.find((counter) => counter.key === msgLife && counter.window === "life")?.count;

  async function recorded() {
    const store = new MemoryStateStore({
      seed: { now: T0, counters: [], revokedSessions: [sessionId(5), sessionId(6)] },
    });
    await store.admitTurn(admitInput({ now: T0 }));
    const rows = [spendRow(T0 + 1, 0.25), spendRow(T0 + 2, 0.125), spendRow(T0 + 3, 0.5)];
    await store.recordSpend({ now: T0 + 3, rows });
    return { store, rows };
  }

  test("before any mark, what is pending is the export", async () => {
    const { store } = await recorded();
    expect(store.pendingReplay()).toEqual(store.exportForReplay());
  });

  test("a marked chunk leaves the pending part; the export and the day total stay whole", async () => {
    const { store, rows } = await recorded();
    const exported = store.exportForReplay();
    const counter = exported.counters.find((c) => c.key === msgLife && c.window === "life");
    store.markReplayed({
      spend: rows.slice(0, 2),
      counters: counter === undefined ? [] : [counter],
      revokedSessions: [sessionId(5)],
    });
    const pending = store.pendingReplay();
    expect(pending.spend).toEqual([rows[2]]);
    expect(lifeOf(pending.counters)).toBeUndefined();
    expect(pending.counters).toHaveLength(exported.counters.length - 1);
    expect(pending.revokedSessions).toEqual([sessionId(6)]);
    expect(store.exportForReplay()).toEqual(exported);
    expect((await store.budgetState(utcDayOf(T0))).totalUsd).toBe(0.875);
  });

  test("a counter raised after its chunk committed is pending again, with its new value", async () => {
    const { store } = await recorded();
    store.markReplayed(store.pendingReplay());
    expect(store.pendingReplay()).toEqual({ spend: [], counters: [], revokedSessions: [] });
    await store.admitTurn(admitInput({ now: T0 + 10 }));
    expect(lifeOf(store.pendingReplay().counters)).toBe(2);
    // A chunk carrying an older value does not lower what was marked.
    store.markReplayed({
      spend: [],
      counters: [{ key: msgLife, window: "life", windowStart: 0, count: 1 }],
      revokedSessions: [],
    });
    expect(lifeOf(store.pendingReplay().counters)).toBe(2);
  });

  test("rows written after a mark stay pending; a row never sent is never marked", async () => {
    const { store, rows } = await recorded();
    store.markReplayed({ spend: rows.slice(0, 1), counters: [], revokedSessions: [] });
    await store.recordSpend({ now: T0 + 4, rows: [spendRow(T0 + 4, 1)] });
    // A chunk row with no equal pending row marks nothing.
    store.markReplayed({
      spend: [spendRow(T0 + 9, 9)],
      counters: [],
      revokedSessions: [],
    });
    expect(store.pendingReplay().spend).toEqual([rows[1], rows[2], spendRow(T0 + 4, 1)]);
  });

  test("a chunk row with no equal pending row does not stop the rows after it", async () => {
    const { store, rows } = await recorded();
    store.markReplayed({
      spend: [spendRow(T0 + 9, 9), ...rows.slice(1)],
      counters: [],
      revokedSessions: [],
    });
    expect(store.pendingReplay().spend).toEqual([rows[0]]);
  });

  test("of two equal rows, one chunk row marks one", async () => {
    const store = new MemoryStateStore();
    const row = spendRow(T0, 0.25);
    await store.recordSpend({ now: T0, rows: [row, row] });
    store.markReplayed({ spend: [row], counters: [], revokedSessions: [] });
    expect(store.pendingReplay().spend).toEqual([row]);
  });

  test("retention drops the marks of deleted documents", async () => {
    const store = new MemoryStateStore();
    const hourly = { key: `ip:${ipHash(1)}:msg`, window: "hour" as const, windowStart: T0_HOUR };
    await store.replayDegraded({
      now: T0,
      spend: [],
      counters: [{ ...hourly, count: 4 }],
      revokedSessions: [sessionId(2)],
    });
    store.markReplayed(store.pendingReplay());
    store.runRetention(T0 + 3 * DAY);
    expect(store.inspect().rate_counters).toEqual([]);
    expect(store.inspect().sessions).toEqual([]);
    // The same documents written again are new: pending again.
    await store.replayDegraded({
      now: T0 + 3 * DAY,
      spend: [],
      counters: [{ ...hourly, count: 1 }],
      revokedSessions: [sessionId(2)],
    });
    expect(store.pendingReplay()).toEqual({
      spend: [],
      counters: [{ ...hourly, count: 1 }],
      revokedSessions: [sessionId(2)],
    });
  });
});

describe("MemoryStateStore: retention", () => {
  test("runRetention reports what it deleted per table", async () => {
    const store = new MemoryStateStore();
    await store.finishTurn(
      finishInput({ now: T0, conversation: 1, messages: { user: "q", assistant: "a" } }),
    );
    expect(store.runRetention(T0 + 2 * DAY)).toEqual({
      daily_salts: 0,
      sessions: 0,
      conversations: 1,
      conversation_messages: 2,
      rate_counters: 0,
      spend_ledger: 0,
      daily_spend: 0,
      question_log: 0,
    });
  });

  test("uses ASKFOLIO_LOG_RETENTION_DAYS, by default 30", async () => {
    expect(LIMIT_DEFAULTS.ASKFOLIO_LOG_RETENTION_DAYS).toBe(30);
    const store = new MemoryStateStore({ logRetentionDays: 7 });
    await store.finishTurn(finishInput({ now: T0 }));
    expect(store.runRetention(T0 + 7 * DAY).question_log).toBe(0);
    expect(store.runRetention(T0 + 7 * DAY + 1).question_log).toBe(1);
  });

  test("an invalid time is a function error", () => {
    const store = new MemoryStateStore();
    expect(() => store.runRetention(Number.NaN)).toThrow(StateFunctionError);
  });

  test("startRetention runs runRetention every hour on its clock, with an unref'd timer", async () => {
    let now = T0;
    const store = new MemoryStateStore({ clock: () => now });
    await store.createSession(createSessionInput({ now: T0, ttl: 3 * DAY }));
    await store.finishTurn(
      finishInput({ now: T0, conversation: 1, messages: { user: "q", assistant: "a" } }),
    );
    const handle = { unref: vi.fn() };
    let tick: (() => void) | undefined;
    const setSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      callback: () => void,
      ms?: number,
    ) => {
      tick = callback;
      expect(ms).toBe(RETENTION_INTERVAL_MS);
      return handle;
    }) as never);
    const clearSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => undefined);
    try {
      expect(RETENTION_INTERVAL_MS).toBe(HOUR);
      store.startRetention();
      store.startRetention();
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(handle.unref).toHaveBeenCalledTimes(1);
      tick?.();
      expect(store.inspect().conversations).toHaveLength(1);
      now = T0 + DAY + 1;
      tick?.();
      expect(store.inspect().conversations).toHaveLength(0);
      store.stopRetention();
      store.stopRetention();
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy).toHaveBeenCalledWith(handle);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});

describe("MemoryStateStore: inspect", () => {
  test("returns copies", async () => {
    const store = new MemoryStateStore();
    await store.admitTurn(admitInput({ now: T0 }));
    const tables = store.inspect();
    (tables.sessions[0] as { revoked: boolean }).revoked = true;
    expect(store.inspect().sessions[0]?.revoked).toBe(false);
  });
});

describe("MemoryStateStore: atomic sections", () => {
  test("a function error leaves no partial write", async () => {
    const store = new MemoryStateStore();
    const before = store.inspect();
    const input = finishInput({ now: T0, spend: [spendRow(T0, 0.25)] });
    await expect(
      store.finishTurn({ ...input, questionLog: { ...input.questionLog, latency_ms: -1 } }),
    ).rejects.toBeInstanceOf(StateFunctionError);
    expect(store.inspect()).toEqual(before);
  });

  test("the error carries the operation and class, never an argument", async () => {
    const store = new MemoryStateStore();
    const secretLike = "visitor-secret-question";
    const input = finishInput({ now: T0, questionLog: { question: secretLike, latency_ms: -1 } });
    const error = (await store.finishTurn(input).catch((caught) => caught)) as StateFunctionError;
    expect(error).toMatchObject({
      name: "StateFunctionError",
      operation: "finishTurn",
      reason: "invalid_argument",
      errorClass: "ZodError",
    });
    expect(JSON.stringify({ ...error, message: error.message, stack: error.stack })).not.toContain(
      secretLike,
    );
    expect(error.cause).toBeUndefined();
  });
});
