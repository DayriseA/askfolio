// The visitor's spend ceiling (D9; docs/03 §2.1, §2.2; docs/05 §8.1, §8.2, §9.2): the counter
// `turns.finish` keeps per IP hash and UTC day, and the admission check of `createSession` and
// `admitTurn` that reads it.
import { TURN_RESERVATION_USD, utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  admitInput,
  type ConformanceHarness,
  createSessionInput,
  DAY,
  expectFunctionError,
  finishInput,
  HOUR,
  ipHash,
  type MakeHarness,
  read,
  SECOND,
  spendCounter,
  spendRow,
  T0,
  T0_DAY,
} from "./harness.js";

const MIDNIGHT = T0_DAY + DAY;
const CEILING = 1;

/** Finishes one turn of visitor `ip` costing `costUsd`, recorded at `at`. */
async function spend(
  harness: ConformanceHarness,
  costUsd: number,
  options: { at?: number; ip?: number; session?: number } = {},
) {
  const at = options.at ?? T0;
  return harness.store.finishTurn(
    finishInput({
      now: at,
      session: options.session ?? 1,
      spend: [spendRow(at, costUsd)],
      questionLog: { ip_hash: ipHash(options.ip ?? 1) },
    }),
  );
}

export function visitorScenarios(make: MakeHarness): void {
  describe("the visitor's spend counter (D9)", () => {
    test("finishTurn adds the turn's cost in micro-dollars and returns the counter of the day", async () => {
      const harness = await make();
      expect((await spend(harness, 0.25)).visitorSpend).toEqual(spendCounter(1, T0_DAY, 250_000));
      // Two rows of one turn, summed then rounded up once: 0.1 + 0.0000001 → 100 001.
      const result = await harness.store.finishTurn(
        finishInput({
          now: T0 + 1,
          spend: [spendRow(T0 + 1, 0.1), spendRow(T0 + 1, 0.0000001, { kind: "judge_observe" })],
        }),
      );
      expect(result.visitorSpend).toEqual(spendCounter(1, T0_DAY, 350_001));
      // Another visitor has a counter of their own.
      expect((await spend(harness, 0.5, { ip: 2 })).visitorSpend).toEqual(
        spendCounter(2, T0_DAY, 500_000),
      );
      expect((await read(harness)).rate_counters).toEqual(
        expect.arrayContaining([
          { key: `ip:${ipHash(1)}:spend`, window: "day", window_start: T0_DAY, count: 350_001 },
          { key: `ip:${ipHash(2)}:spend`, window: "day", window_start: T0_DAY, count: 500_000 },
        ]),
      );
    });

    test("a weighted row adds its cost times its weight; one counter whatever the provider (D3)", async () => {
      const harness = await make();
      // An Anthropic call of 1.00 USD at weight 0.15, then an OpenAI-compatible call of 0.25.
      const anthropic = spendRow(T0, 1, { model: "claude-haiku-5-5", budget_weight: 0.15 });
      expect(
        (await harness.store.finishTurn(finishInput({ now: T0, spend: [anthropic] }))).visitorSpend,
      ).toEqual(spendCounter(1, T0_DAY, 150_000));
      const second = await spend(harness, 0.25, { at: T0 + 1 });
      expect(second.visitorSpend).toEqual(spendCounter(1, T0_DAY, 400_000));
      expect(second.budget).toMatchObject({ day: utcDayOf(T0), totalUsd: 0.4, exhausted: false });
      const tables = await read(harness);
      expect(tables.spend_ledger).toContainEqual(anthropic);
      expect(tables.daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 0.4, exhausted_at: null },
      ]);
    });

    test("a turn without cost writes no counter and returns the counter at zero", async () => {
      const harness = await make();
      const result = await harness.store.finishTurn(finishInput({ now: T0 }));
      expect(result.visitorSpend).toEqual(spendCounter(1, T0_DAY, 0));
      expect(
        (await read(harness)).rate_counters.filter((doc) => doc.key.endsWith(":spend")),
      ).toEqual([]);
    });

    test("a turn across midnight counts each row on its own day; the result is the day of now", async () => {
      const harness = await make();
      const result = await harness.store.finishTurn(
        finishInput({
          now: MIDNIGHT + SECOND,
          spend: [spendRow(MIDNIGHT - SECOND, 0.2), spendRow(MIDNIGHT + SECOND, 0.3)],
        }),
      );
      expect(result.visitorSpend).toEqual(spendCounter(1, MIDNIGHT, 300_000));
      const counters = (await read(harness)).rate_counters.filter((doc) =>
        doc.key.endsWith(":spend"),
      );
      expect(counters).toEqual([
        { key: `ip:${ipHash(1)}:spend`, window: "day", window_start: T0_DAY, count: 200_000 },
        { key: `ip:${ipHash(1)}:spend`, window: "day", window_start: MIDNIGHT, count: 300_000 },
      ]);
    });

    test("every admission, accepted or refused, returns the counter", async () => {
      const harness = await make();
      await spend(harness, 0.4);
      const counter = spendCounter(1, T0_DAY, 400_000);
      const admitted = await harness.store.admitTurn(
        admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING }),
      );
      expect(admitted).toMatchObject({ ok: true, visitorSpend: counter });
      const created = await harness.store.createSession(
        createSessionInput({ now: T0 + 1, session: 2, visitorBudgetUsd: CEILING }),
      );
      expect(created).toMatchObject({ ok: true, visitorSpend: counter });
      const refusals = [
        await harness.store.admitTurn(
          admitInput({ now: T0 + 1, session: 3, limits: { rateIpPerDay: 0 } }),
        ),
        await harness.store.admitTurn(admitInput({ now: T0 + 1, session: 3, conversation: 9 })),
        await harness.store.admitTurn(
          admitInput({ now: T0 + 1, session: 3, createdAt: T0 - 2 * HOUR, expiresAt: T0 }),
        ),
        await harness.store.admitTurn(admitInput({ now: T0 + 1, session: 3, budgetUsd: 0.4 })),
        await harness.store.createSession(
          createSessionInput({ now: T0 + 1, session: 4, limits: { rateSessionsPerIpPerHour: 0 } }),
        ),
        await harness.store.createSession(
          createSessionInput({ now: T0 + 1, session: 4, budgetUsd: 0.4 }),
        ),
      ];
      expect(refusals.map((refusal) => refusal.ok || refusal.code)).toEqual([
        "rate_limited",
        "not_found",
        "unauthorized",
        "budget_exhausted",
        "rate_limited",
        "budget_exhausted",
      ]);
      for (const refusal of refusals) expect(refusal.visitorSpend).toEqual(counter);
    });

    test("an admission without a ceiling, or with one that is not an amount, is a function error", async () => {
      const harness = await make();
      const { visitorBudgetUsd: _turn, ...turnWithout } = admitInput({ now: T0 });
      const { visitorBudgetUsd: _session, ...sessionWithout } = createSessionInput({ now: T0 });
      for (const call of [
        () => harness.store.admitTurn(turnWithout as never),
        () =>
          harness.store.admitTurn({
            ...admitInput({ now: T0 }),
            visitorBudgetUsd: "1.00" as never,
          }),
        () => harness.store.createSession(sessionWithout as never),
        () =>
          harness.store.createSession({
            ...createSessionInput({ now: T0 }),
            visitorBudgetUsd: -1,
          }),
      ]) {
        await expectFunctionError(call(), "invalid_argument");
      }
      const tables = await read(harness);
      expect(tables.sessions).toEqual([]);
      expect(tables.rate_counters).toEqual([]);
    });

    test("replayDegraded raises the counter to the memory value, never lowers it", async () => {
      const harness = await make();
      await spend(harness, 0.3);
      await harness.store.replayDegraded({
        now: T0 + HOUR,
        spend: [],
        counters: [spendCounter(1, T0_DAY, 200_000), spendCounter(2, T0_DAY, 900_000)],
        revokedSessions: [],
      });
      const counters = (await read(harness)).rate_counters;
      expect(counters).toContainEqual({
        key: `ip:${ipHash(1)}:spend`,
        window: "day",
        window_start: T0_DAY,
        count: 300_000,
      });
      expect(counters).toContainEqual({
        key: `ip:${ipHash(2)}:spend`,
        window: "day",
        window_start: T0_DAY,
        count: 900_000,
      });
    });

    test("the counter is deleted with the other day counters, 2 days after its day started", async () => {
      const harness = await make();
      await spend(harness, 0.3);
      await harness.runRetention(T0_DAY + 2 * DAY);
      expect((await read(harness)).rate_counters.map((doc) => doc.key)).toContain(
        `ip:${ipHash(1)}:spend`,
      );
      await harness.runRetention(T0_DAY + 2 * DAY + 1);
      expect((await read(harness)).rate_counters.map((doc) => doc.key)).not.toContain(
        `ip:${ipHash(1)}:spend`,
      );
    });
  });

  describe("admission at the visitor's ceiling (D9)", () => {
    test("a chat turn, a job offer and a session are refused until 00:00 UTC; nothing is written", async () => {
      const harness = await make();
      await spend(harness, 0.6);
      await spend(harness, 0.4, { at: T0 + 1 });
      const before = await read(harness);
      const now = T0 + 2;
      const refusal = {
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: Math.ceil((MIDNIGHT - now) / SECOND),
        limit: "visitor_daily_budget",
        budget: { day: utcDayOf(T0), totalUsd: 1, exhausted: false },
        visitorSpend: spendCounter(1, T0_DAY, 1_000_000),
      };
      for (const kind of ["chat", "job_offer"] as const) {
        expect(
          await harness.store.admitTurn(
            admitInput({ now, session: 2, kind, visitorBudgetUsd: CEILING }),
          ),
        ).toEqual(refusal);
      }
      expect(
        await harness.store.createSession(
          createSessionInput({ now, session: 3, visitorBudgetUsd: CEILING }),
        ),
      ).toEqual(refusal);
      // No counter moved, no session inserted, and the day is not closed by it.
      expect(await read(harness)).toEqual(before);
      expect(await harness.store.budgetState(utcDayOf(T0))).toMatchObject({ exhausted: false });
    });

    test("another visitor is served the same day; the visitor again from 00:00 UTC", async () => {
      const harness = await make();
      await spend(harness, 1.2);
      const refused = await harness.store.admitTurn(
        admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING }),
      );
      expect(refused).toMatchObject({ ok: false, limit: "visitor_daily_budget" });
      expect(
        await harness.store.admitTurn(
          admitInput({ now: T0 + 1, session: 2, ip: 2, visitorBudgetUsd: CEILING }),
        ),
      ).toMatchObject({ ok: true, visitorSpend: spendCounter(2, T0_DAY, 0) });
      expect(
        await harness.store.admitTurn(
          admitInput({ now: MIDNIGHT, session: 3, visitorBudgetUsd: CEILING }),
        ),
      ).toMatchObject({ ok: true, visitorSpend: spendCounter(1, MIDNIGHT, 0) });
    });

    test("the last admitted turn may pass the ceiling: no reservation per visitor", async () => {
      const harness = await make();
      await spend(harness, 0.99);
      // 0.99 + the turn's reservation would pass 1.00; the visitor is still admitted.
      expect(
        await harness.store.admitTurn(
          admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING, reservedUsd: TURN_RESERVATION_USD }),
        ),
      ).toMatchObject({ ok: true });
    });

    test("amounts compare in micro-dollars: 0.999999 is below the ceiling, 0.9999995 reaches it", async () => {
      const below = await make();
      await spend(below, 0.999999);
      expect(
        await below.store.admitTurn(admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING })),
      ).toMatchObject({ ok: true, visitorSpend: spendCounter(1, T0_DAY, 999_999) });
      const reached = await make();
      await spend(reached, 0.9999995);
      expect(
        await reached.store.admitTurn(admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING })),
      ).toMatchObject({ ok: false, limit: "visitor_daily_budget" });
    });

    test("order: quotas first, then a closed day, then the ceiling, then the reservations", async () => {
      // A quota reached comes before the ceiling.
      const quota = await make();
      await spend(quota, 1);
      expect(
        await quota.store.admitTurn(
          admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING, limits: { rateIpPerDay: 0 } }),
        ),
      ).not.toHaveProperty("limit");

      // A closed day: the visitor at their ceiling is told the truth, budget_exhausted, and the
      // kill switch trips as for any visitor.
      const closed = await make();
      await spend(closed, 1.96);
      const refusal = await closed.store.admitTurn(
        admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING, reservedUsd: TURN_RESERVATION_USD }),
      );
      expect(refusal).toMatchObject({ ok: false, code: "budget_exhausted" });
      expect(refusal).not.toHaveProperty("limit");
      expect((await read(closed)).daily_spend[0]?.exhausted_at).toBe(T0 + 1);
      const session = await closed.store.createSession(
        createSessionInput({ now: T0 + 2, session: 2, visitorBudgetUsd: CEILING }),
      );
      expect(session).toMatchObject({ ok: false, code: "budget_exhausted" });

      // Other turns in flight would refuse for a few seconds; the ceiling, until midnight, wins.
      const busy = await make();
      await spend(busy, 1);
      expect(
        await busy.store.admitTurn(
          admitInput({ now: T0 + 1, visitorBudgetUsd: CEILING, reservedUsd: 1 }),
        ),
      ).toMatchObject({
        ok: false,
        code: "rate_limited",
        limit: "visitor_daily_budget",
        retryAfterSeconds: Math.ceil((MIDNIGHT - (T0 + 1)) / SECOND),
      });
    });
  });
}
