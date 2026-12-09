// `recordSpend`, `replayDegraded`, `recordObservation`, `budgetState`, `ping` (docs/05 §8.2,
// §8.5, §5.7).
import { utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { StateFunctionError } from "../../src/errors.js";
import {
  admitInput,
  DAY,
  expectFunctionError,
  finishInput,
  HOUR,
  ipHash,
  type MakeHarness,
  read,
  sessionId,
  spendRow,
  T0,
  T0_DAY,
  T0_HOUR,
} from "./harness.js";

export function spendScenarios(make: MakeHarness): void {
  describe("recordSpend", () => {
    test("inserts the rows, adds them to each day's total, returns the day of now", async () => {
      const harness = await make();
      const yesterday = T0 - DAY;
      const rows = [
        spendRow(T0, 0.25, { kind: "judge_observe", cost_source: "estimated" }),
        spendRow(yesterday, 0.5),
      ];
      expect(await harness.store.recordSpend({ now: T0, rows })).toEqual({
        day: utcDayOf(T0),
        totalUsd: 0.25,
        exhausted: false,
      });
      expect(
        await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.125)] }),
      ).toMatchObject({ totalUsd: 0.375 });
      const tables = await read(harness);
      expect(tables.spend_ledger).toHaveLength(3);
      expect(tables.daily_spend).toEqual([
        { day: utcDayOf(yesterday), total_usd: 0.5, exhausted_at: null },
        { day: utcDayOf(T0), total_usd: 0.375, exhausted_at: null },
      ]);
    });

    test("a row counts its cost times its budget weight; the ledger keeps the real cost (D34)", async () => {
      const harness = await make();
      const weighted = spendRow(T0, 1, { model: "claude-haiku-5-5", budget_weight: 0.15 });
      expect(await harness.store.recordSpend({ now: T0, rows: [weighted] })).toMatchObject({
        totalUsd: 0.15,
      });
      // A row without a weight, or with weight 1, counts its whole cost, as before the weight.
      expect(
        await harness.store.recordSpend({
          now: T0,
          rows: [spendRow(T0, 0.25), spendRow(T0, 0.5, { budget_weight: 1 })],
        }),
      ).toMatchObject({ totalUsd: 0.9 });
      const tables = await read(harness);
      expect(tables.spend_ledger.map((row) => row.cost_usd).sort()).toEqual([0.25, 0.5, 1]);
      expect(tables.spend_ledger).toContainEqual(weighted);
      expect(tables.daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 0.9, exhausted_at: null },
      ]);
    });

    test("no rows returns the budget state", async () => {
      const harness = await make();
      expect(await harness.store.recordSpend({ now: T0, rows: [] })).toEqual({
        day: utcDayOf(T0),
        totalUsd: 0,
        exhausted: false,
      });
      expect((await read(harness)).daily_spend).toEqual([]);
    });

    test("an invalid row is a function error and writes nothing", async () => {
      const harness = await make();
      await expectFunctionError(
        harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.1), spendRow(T0, -1)] }),
        "invalid_argument",
      );
      await expectFunctionError(
        harness.store.recordSpend({ rows: [spendRow(T0, 0.1)] } as never),
        "invalid_argument",
      );
      expect((await read(harness)).spend_ledger).toEqual([]);
    });
  });

  describe("budgetState", () => {
    test("a day without spend is zero and not exhausted; a malformed day is refused", async () => {
      const harness = await make();
      expect(await harness.store.budgetState("2026-10-20")).toEqual({
        day: "2026-10-20",
        totalUsd: 0,
        exhausted: false,
      });
      await expectFunctionError(harness.store.budgetState("2026-02-30"), "invalid_argument");
    });
  });

  describe("replayDegraded", () => {
    test("inserts the ledger rows and adds them to the day's total", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.5)] });
      const budget = await harness.store.replayDegraded({
        now: T0 + HOUR,
        spend: [spendRow(T0 + 1, 0.25), spendRow(T0 + 2, 0.125)],
        counters: [],
        revokedSessions: [],
      });
      expect(budget).toEqual({ day: utcDayOf(T0), totalUsd: 0.875, exhausted: false });
      expect((await read(harness)).spend_ledger).toHaveLength(3);
    });

    test("a replayed row counts its cost times its budget weight (D34)", async () => {
      const harness = await make();
      const budget = await harness.store.replayDegraded({
        now: T0 + HOUR,
        spend: [spendRow(T0 + 1, 1, { budget_weight: 0.15 }), spendRow(T0 + 2, 0.25)],
        counters: [],
        revokedSessions: [],
      });
      expect(budget).toMatchObject({ totalUsd: 0.4 });
      expect((await read(harness)).spend_ledger.map((row) => row.cost_usd).sort()).toEqual([
        0.25, 1,
      ]);
    });

    test("raises each counter to at least the memory value, never lowers one", async () => {
      const harness = await make();
      const limits = { rateIpPerDay: 10 };
      for (let i = 0; i < 5; i += 1) {
        expect((await harness.store.admitTurn(admitInput({ now: T0 + i, limits }))).ok).toBe(true);
      }
      const ipDay = `ip:${ipHash(1)}:msg`;
      await harness.store.replayDegraded({
        now: T0 + HOUR,
        spend: [],
        counters: [
          { key: ipDay, window: "day", windowStart: T0_DAY, count: 3 },
          { key: ipDay, window: "hour", windowStart: T0_HOUR, count: 8 },
          { key: `ip:${ipHash(2)}:job`, window: "day", windowStart: T0_DAY, count: 4 },
        ],
        revokedSessions: [],
      });
      const counters = (await read(harness)).rate_counters;
      expect(counters).toContainEqual({
        key: ipDay,
        window: "day",
        window_start: T0_DAY,
        count: 5,
      });
      expect(counters).toContainEqual({
        key: ipDay,
        window: "hour",
        window_start: T0_HOUR,
        count: 8,
      });
      expect(counters).toContainEqual({
        key: `ip:${ipHash(2)}:job`,
        window: "day",
        window_start: T0_DAY,
        count: 4,
      });

      // The raised hourly counter applies: 8 messages in the hour refuse at an hourly limit of 8.
      const refused = await harness.store.admitTurn(
        admitInput({ now: T0 + HOUR / 2, limits: { rateIpPerDay: 10, rateIpPerHour: 8 } }),
      );
      expect(refused.ok === false && refused.code).toBe("rate_limited");
    });

    test("raised session counters apply to a session the store has no record of", async () => {
      const harness = await make();
      await harness.store.replayDegraded({
        now: T0,
        spend: [],
        counters: [
          { key: `session:${sessionId(3)}:msg`, window: "life", windowStart: 0, count: 2 },
        ],
        revokedSessions: [],
      });
      const limits = { sessionMaxMessages: 3 };
      const admitted = await harness.store.admitTurn(
        admitInput({ now: T0 + 1, session: 3, limits }),
      );
      expect(admitted.ok && admitted.counters[0]).toEqual({
        key: `session:${sessionId(3)}:msg`,
        window: "life",
        windowStart: 0,
        count: 3,
      });
      const refused = await harness.store.admitTurn(
        admitInput({ now: T0 + 2, session: 3, limits }),
      );
      expect(refused.ok === false && refused.code).toBe("rate_limited");
    });

    test("the first real use completes the record with the token's times and IP hash", async () => {
      const harness = await make();
      await harness.store.replayDegraded({
        now: T0,
        spend: [],
        counters: [
          { key: `session:${sessionId(3)}:msg`, window: "life", windowStart: 0, count: 2 },
        ],
        revokedSessions: [],
      });
      const createdAt = T0 - 10 * 60_000;
      const expiresAt = T0 + HOUR;
      const limits = { sessionMaxMessages: 3 };
      const token = { session: 3, createdAt, expiresAt, ip: 5, limits };
      expect((await harness.store.admitTurn(admitInput({ now: T0 + 1, ...token }))).ok).toBe(true);
      expect((await read(harness)).sessions).toEqual([
        {
          session_id: sessionId(3),
          created_at: createdAt,
          expires_at: expiresAt,
          ip_hash: ipHash(5),
          revoked: false,
          messages: 3,
          job_offers: 0,
        },
      ]);
      // The life quota frees its slot at the token's expiry, not the placeholder's.
      const refused = await harness.store.admitTurn(admitInput({ now: T0 + 2, ...token }));
      expect(refused).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: Math.ceil((expiresAt - (T0 + 2)) / 1000),
      });
      // Retention purges it 24 hours after the token's expiry (the placeholder expired later).
      await harness.runRetention(expiresAt + DAY);
      expect((await read(harness)).sessions).toHaveLength(1);
      await harness.runRetention(expiresAt + DAY + 1);
      const tables = await read(harness);
      expect(tables.sessions).toEqual([]);
      expect(tables.rate_counters.filter((doc) => doc.key.startsWith("session:"))).toEqual([]);
    });

    test("revokes the sessions revoked in memory, known or not", async () => {
      const harness = await make();
      expect((await harness.store.admitTurn(admitInput({ now: T0, session: 1 }))).ok).toBe(true);
      await harness.store.replayDegraded({
        now: T0 + 1,
        spend: [],
        counters: [],
        revokedSessions: [sessionId(1), sessionId(2)],
      });
      for (const session of [1, 2]) {
        const refused = await harness.store.admitTurn(admitInput({ now: T0 + 2, session }));
        expect(refused.ok === false && refused.code, `session ${session}`).toBe("unauthorized");
      }
      expect((await harness.store.admitTurn(admitInput({ now: T0 + 2, session: 3 }))).ok).toBe(
        true,
      );
    });

    test("a counter whose window start does not start its window is refused", async () => {
      const harness = await make();
      await expectFunctionError(
        harness.store.replayDegraded({
          now: T0,
          spend: [],
          counters: [{ key: `ip:${ipHash(1)}:msg`, window: "hour", windowStart: T0, count: 1 }],
          revokedSessions: [],
        }),
        "invalid_argument",
      );
      await expectFunctionError(
        harness.store.replayDegraded({
          now: T0,
          spend: [],
          counters: [{ key: "user:x:msg", window: "life", windowStart: 0, count: 1 }],
          revokedSessions: [],
        }),
        "invalid_argument",
      );
    });
  });

  describe("recordObservation", () => {
    test("sets the verdict and probability of one row", async () => {
      const harness = await make();
      const { questionLogId } = await harness.store.finishTurn(finishInput({ now: T0 }));
      const other = await harness.store.finishTurn(finishInput({ now: T0 + 1 }));
      expect(questionLogId).not.toBeNull();
      await harness.store.recordObservation({
        questionLogId: questionLogId as string,
        verdict: "observed_flag",
        probability: 0.75,
      });
      const rows = (await read(harness)).question_log;
      expect(rows.find((row) => row._id === questionLogId)).toMatchObject({
        judge_verdict: "observed_flag",
        judge_probability: 0.75,
      });
      expect(rows.find((row) => row._id === other.questionLogId)).toMatchObject({
        judge_verdict: "not_applied",
        judge_probability: null,
      });
    });

    test("an unknown row or an invalid verdict is a function error", async () => {
      const harness = await make();
      const { questionLogId } = await harness.store.finishTurn(finishInput({ now: T0 }));
      const error = await harness.store
        .recordObservation({ questionLogId: "unknown", verdict: "observed_pass", probability: 0.1 })
        .catch((caught: unknown) => caught);
      // Its reason depends on the implementation (an unknown id, or one Convex cannot parse).
      expect(error).toBeInstanceOf(StateFunctionError);
      await expectFunctionError(
        harness.store.recordObservation({
          questionLogId: questionLogId as string,
          verdict: "pass" as never,
          probability: 0.1,
        }),
        "invalid_argument",
      );
      await expectFunctionError(
        harness.store.recordObservation({
          questionLogId: questionLogId as string,
          verdict: "observed_pass",
          probability: 1.5,
        }),
        "invalid_argument",
      );
    });
  });

  describe("ping", () => {
    test("resolves", async () => {
      const harness = await make();
      await expect(harness.store.ping()).resolves.toBeUndefined();
    });
  });
}
