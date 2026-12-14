// `dailySalt` and `createSession` (docs/05 §8.2 `salts.daily`, `sessions.create`; docs/03 §4.1).
import { DAILY_SALT_BYTES, RESERVATION_RETRY_AFTER_SECONDS, utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  createSessionInput,
  DAY,
  expectFunctionError,
  FakeClock,
  HOUR,
  ipHash,
  type MakeHarness,
  read,
  SECOND,
  sessionId,
  spendCounter,
  spendRow,
  T0,
  T0_DAY,
  T0_HOUR,
} from "./harness.js";

function salt(fill: number): Uint8Array {
  return new Uint8Array(DAILY_SALT_BYTES).fill(fill);
}

export function saltScenarios(make: MakeHarness): void {
  describe("dailySalt", () => {
    test("stores the first candidate of a day and ignores later ones", async () => {
      const harness = await make();
      const day = utcDayOf(T0);
      expect(await harness.store.dailySalt(day, salt(1))).toEqual(salt(1));
      expect(await harness.store.dailySalt(day, salt(2))).toEqual(salt(1));
      expect((await read(harness)).daily_salts).toEqual([{ day, salt: salt(1) }]);
    });

    test("a new day gets a new salt", async () => {
      const harness = await make();
      const clock = new FakeClock(T0);
      await harness.store.dailySalt(clock.day, salt(1));
      clock.advance(DAY);
      expect(await harness.store.dailySalt(clock.day, salt(2))).toEqual(salt(2));
      expect((await read(harness)).daily_salts).toEqual([
        { day: utcDayOf(T0), salt: salt(1) },
        { day: utcDayOf(T0 + DAY), salt: salt(2) },
      ]);
    });

    test("the returned salt is a copy", async () => {
      const harness = await make();
      const day = utcDayOf(T0);
      const first = await harness.store.dailySalt(day, salt(1));
      first.fill(9);
      expect(await harness.store.dailySalt(day, salt(2))).toEqual(salt(1));
    });

    test("a candidate of the wrong length or a malformed day is refused", async () => {
      const harness = await make();
      await expectFunctionError(
        harness.store.dailySalt(utcDayOf(T0), new Uint8Array(16)),
        "invalid_argument",
      );
      await expectFunctionError(harness.store.dailySalt("2026-13-01", salt(1)), "invalid_argument");
      expect((await read(harness)).daily_salts).toEqual([]);
    });
  });
}

export function sessionScenarios(make: MakeHarness): void {
  describe("createSession", () => {
    test("inserts the session and counts the creation for the IP hash and hour", async () => {
      const harness = await make();
      const admission = await harness.store.createSession(createSessionInput({ now: T0 }));
      expect(admission).toEqual({
        ok: true,
        value: null,
        budget: { day: utcDayOf(T0), totalUsd: 0, exhausted: false },
        counters: [
          { key: `ip:${ipHash(1)}:sessions`, window: "hour", windowStart: T0_HOUR, count: 1 },
        ],
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      const tables = await read(harness);
      expect(tables.sessions).toEqual([
        {
          session_id: sessionId(1),
          created_at: T0,
          expires_at: T0 + 2 * HOUR,
          ip_hash: ipHash(1),
          revoked: false,
          messages: 0,
          job_offers: 0,
        },
      ]);
      expect(tables.rate_counters).toEqual([
        { key: `ip:${ipHash(1)}:sessions`, window: "hour", window_start: T0_HOUR, count: 1 },
      ]);
    });

    test("refuses past the hourly per-IP quota with Retry-After, writing nothing", async () => {
      const harness = await make();
      const limits = { rateSessionsPerIpPerHour: 2 };
      for (const session of [1, 2]) {
        const admission = await harness.store.createSession(
          createSessionInput({ now: T0, session, limits }),
        );
        expect(admission.ok).toBe(true);
      }
      const before = await read(harness);
      const refused = await harness.store.createSession(
        createSessionInput({ now: T0, session: 3, limits }),
      );
      expect(refused).toEqual({
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: (T0_HOUR + HOUR - T0) / SECOND,
        budget: { day: utcDayOf(T0), totalUsd: 0, exhausted: false },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      expect(await read(harness)).toEqual(before);

      // Another IP hash is not affected; the next UTC hour frees the quota.
      const other = await harness.store.createSession(
        createSessionInput({ now: T0, session: 3, ip: 2, limits }),
      );
      expect(other.ok).toBe(true);
      const nextHour = await harness.store.createSession(
        createSessionInput({ now: T0_HOUR + HOUR, session: 4, limits }),
      );
      expect(nextHour.ok && nextHour.counters[0]?.count).toBe(1);
    });

    test("refuses for a few seconds on other turns in flight, without exhausted_at", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.5)] });
      expect(
        (await harness.store.createSession(createSessionInput({ now: T0, reservedUsd: 0.25 }))).ok,
      ).toBe(true);
      const before = await read(harness);
      const refused = await harness.store.createSession(
        createSessionInput({ now: T0 + 1, session: 2, reservedUsd: 0.5 }),
      );
      expect(refused).toEqual({
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
        budget: { day: utcDayOf(T0), totalUsd: 1.5, exhausted: false },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      expect(await read(harness)).toEqual(before);
      // The turns in flight finished: nothing reserved, budget left, the session is created.
      const later = await harness.store.createSession(
        createSessionInput({ now: T0 + 2, session: 3, reservedUsd: 0 }),
      );
      expect(later.ok).toBe(true);
    });

    test("closes the day when no turn of the new session could run", async () => {
      // 1.95 + 0.05 (the new session's first turn) is exactly 2, with no turn in flight.
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.95)] });
      const refused = await harness.store.createSession(
        createSessionInput({ now: T0 + 1, session: 2, reservedUsd: 0 }),
      );
      expect(refused).toEqual({
        ok: false,
        code: "budget_exhausted",
        retryAfterSeconds: Math.ceil((Date.UTC(2026, 9, 21) - (T0 + 1)) / SECOND),
        budget: { day: utcDayOf(T0), totalUsd: 1.95, exhausted: true },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      expect((await read(harness)).daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 1.95, exhausted_at: T0 + 1 },
      ]);
      expect((await read(harness)).sessions).toEqual([]);
    });

    test("refuses on the recorded spend, writing nothing but exhausted_at", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 2)] });
      const before = await read(harness);
      const refused = await harness.store.createSession(
        createSessionInput({ now: T0 + 1, session: 2, reservedUsd: 0 }),
      );
      const midnight = Date.UTC(2026, 9, 21);
      expect(refused).toEqual({
        ok: false,
        code: "budget_exhausted",
        retryAfterSeconds: Math.ceil((midnight - (T0 + 1)) / SECOND),
        budget: { day: utcDayOf(T0), totalUsd: 2, exhausted: true },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      const after = await read(harness);
      expect(after.daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 2, exhausted_at: T0 + 1 },
      ]);
      expect({ ...after, daily_spend: [] }).toEqual({ ...before, daily_spend: [] });
      expect((await harness.store.budgetState(utcDayOf(T0))).exhausted).toBe(true);

      // Tripped, the switch refuses the rest of the day, even with nothing reserved.
      const later = await harness.store.createSession(
        createSessionInput({ now: T0 + 2, session: 3, reservedUsd: 0, budgetUsd: 5 }),
      );
      expect(later.ok === false && later.code).toBe("budget_exhausted");
      expect((await read(harness)).daily_spend[0]?.exhausted_at).toBe(T0 + 1);
    });

    test("checks the IP quota before the budget", async () => {
      const harness = await make();
      const limits = { rateSessionsPerIpPerHour: 0 };
      const refused = await harness.store.createSession(
        createSessionInput({ now: T0, limits, budgetUsd: 0 }),
      );
      expect(refused.ok === false && refused.code).toBe("rate_limited");
    });

    test("an invalid input is a function error and writes nothing", async () => {
      const harness = await make();
      const { now: _now, ...withoutNow } = createSessionInput({ now: T0 });
      await expectFunctionError(
        harness.store.createSession(withoutNow as never),
        "invalid_argument",
      );
      await expectFunctionError(
        harness.store.createSession({
          ...createSessionInput({ now: T0 }),
          ipHash: "10.0.0.1" as never,
        }),
        "invalid_argument",
      );
      const tables = await read(harness);
      expect(tables.sessions).toEqual([]);
      expect(tables.rate_counters).toEqual([]);
    });
  });
}
