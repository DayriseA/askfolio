// `admitTurn` (docs/03 §2.1, §4.2, §5, §10; docs/05 §8.2 `turns.admit`, §9.2).
import {
  RESERVATION_RETRY_AFTER_SECONDS,
  type Scope,
  TURN_RESERVATION_USD,
  utcDayOf,
} from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { StateFunctionError } from "../../src/errors.js";
import {
  admitInput,
  type ConformanceHarness,
  conversationId,
  createSessionInput,
  DAY,
  expectFunctionError,
  finishInput,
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

const MIDNIGHT = T0_DAY + DAY;

/** Saves `turns` turns of conversation `conversation` for session `session`, one minute apart. */
async function saveTurns(
  harness: ConformanceHarness,
  turns: number,
  options: { session?: number; conversation?: number; scope?: Scope; start?: number } = {},
): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await harness.store.finishTurn(
      finishInput({
        now: (options.start ?? T0) + turn * 60_000,
        session: options.session ?? 1,
        conversation: options.conversation ?? 1,
        scope: options.scope ?? "all",
        messages: { user: `question ${turn}`, assistant: `answer ${turn}` },
      }),
    );
  }
}

async function codeOf(
  harness: ConformanceHarness,
  input: Parameters<typeof admitInput>[0],
): Promise<string> {
  const admission = await harness.store.admitTurn(admitInput(input));
  return admission.ok ? "ok" : admission.code;
}

export function admissionScenarios(make: MakeHarness): void {
  describe("admitTurn: session record", () => {
    test("a valid token without a record gets one on first use", async () => {
      const harness = await make();
      const createdAt = T0 - 10 * 60_000;
      const expiresAt = createdAt + 2 * HOUR;
      const admission = await harness.store.admitTurn(
        admitInput({ now: T0, createdAt, expiresAt, ip: 7 }),
      );
      expect(admission).toEqual({
        ok: true,
        value: { conversation: null, history: [] },
        budget: { day: utcDayOf(T0), totalUsd: 0, exhausted: false },
        counters: [
          { key: `session:${sessionId(1)}:msg`, window: "life", windowStart: 0, count: 1 },
          { key: `session:${sessionId(1)}:msg`, window: "hour", windowStart: T0_HOUR, count: 1 },
          { key: `ip:${ipHash(7)}:msg`, window: "hour", windowStart: T0_HOUR, count: 1 },
          { key: `ip:${ipHash(7)}:msg`, window: "day", windowStart: T0_DAY, count: 1 },
        ],
        visitorSpend: spendCounter(7, T0_DAY, 0),
      });
      expect((await read(harness)).sessions).toEqual([
        {
          session_id: sessionId(1),
          created_at: createdAt,
          expires_at: expiresAt,
          ip_hash: ipHash(7),
          revoked: false,
          messages: 1,
          job_offers: 0,
        },
      ]);
    });

    test("an existing record is used and counts the message", async () => {
      const harness = await make();
      await harness.store.createSession(createSessionInput({ now: T0 - 60_000 }));
      const admission = await harness.store.admitTurn(
        admitInput({ now: T0, expiresAt: T0 + 5 * HOUR }),
      );
      expect(admission.ok).toBe(true);
      const [session] = (await read(harness)).sessions;
      expect(session?.created_at).toBe(T0 - 60_000);
      expect(session?.expires_at).toBe(T0 - 60_000 + 2 * HOUR);
      expect(session?.messages).toBe(1);
    });

    test("a revoked session is refused with unauthorized", async () => {
      const harness = await make();
      await harness.store.createSession(createSessionInput({ now: T0 }));
      await harness.store.replayDegraded({
        now: T0,
        spend: [],
        counters: [],
        revokedSessions: [sessionId(1)],
      });
      const before = await read(harness);
      expect(await codeOf(harness, { now: T0 })).toBe("unauthorized");
      expect(await read(harness)).toEqual(before);
    });

    test("an expired session is refused with unauthorized", async () => {
      const harness = await make();
      expect(await codeOf(harness, { now: T0, createdAt: T0 - 2 * HOUR, expiresAt: T0 })).toBe(
        "unauthorized",
      );
      expect((await read(harness)).sessions).toEqual([]);
    });
  });

  describe("admitTurn: conversation", () => {
    test("returns the conversation and its history in seq order", async () => {
      const harness = await make();
      await saveTurns(harness, 2, { scope: "project:alpha" });
      const admission = await harness.store.admitTurn(
        admitInput({ now: T0 + HOUR, conversation: 1, scope: "project:alpha" }),
      );
      expect(admission.ok && admission.value).toEqual({
        conversation: { conversationId: conversationId(1), scope: "project:alpha", turns: 2 },
        history: [
          { seq: 0, role: "user", content: "question 0" },
          { seq: 1, role: "assistant", content: "answer 0" },
          { seq: 2, role: "user", content: "question 1" },
          { seq: 3, role: "assistant", content: "answer 1" },
        ],
      });
    });

    test("an unknown conversation, or one of another session, is not_found", async () => {
      const harness = await make();
      await saveTurns(harness, 1, { session: 2, conversation: 5 });
      expect(await codeOf(harness, { now: T0, conversation: 4 })).toBe("not_found");
      expect(await codeOf(harness, { now: T0, conversation: 5 })).toBe("not_found");
      expect(await codeOf(harness, { now: T0, session: 2, conversation: 5 })).toBe("ok");
    });

    test("another scope is invalid_request", async () => {
      const harness = await make();
      await saveTurns(harness, 1, { scope: "profile" });
      expect(await codeOf(harness, { now: T0, conversation: 1, scope: "all" })).toBe(
        "invalid_request",
      );
    });

    test("a conversation at the maximum turns is conversation_limit", async () => {
      const harness = await make();
      await saveTurns(harness, 2);
      const limits = { maxTurnsPerConversation: 2 };
      expect(await codeOf(harness, { now: T0, conversation: 1, limits })).toBe(
        "conversation_limit",
      );
      expect(
        await codeOf(harness, { now: T0, conversation: 1, limits: { maxTurnsPerConversation: 3 } }),
      ).toBe("ok");
    });
  });

  describe("admitTurn: order of the steps (docs/03 §2.1)", () => {
    test("session, then conversation, then session quotas, IP quotas and budget", async () => {
      const harness = await make();
      await saveTurns(harness, 2, { scope: "profile" });
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.5)] });
      const exhausted = {
        maxTurnsPerConversation: 2,
        sessionMaxMessages: 0,
        rateIpPerHour: 0,
      };
      const base = { now: T0, limits: exhausted, budgetUsd: 0.5 };

      // Session 9 is revoked; session 1 owns conversation 1 (scope profile, two turns).
      await harness.store.replayDegraded({
        now: T0,
        spend: [],
        counters: [],
        revokedSessions: [sessionId(9)],
      });
      expect(await codeOf(harness, { ...base, session: 9, conversation: 7 })).toBe("unauthorized");
      expect(await codeOf(harness, { ...base, conversation: 7 })).toBe("not_found");
      expect(await codeOf(harness, { ...base, conversation: 1, scope: "all" })).toBe(
        "invalid_request",
      );
      expect(await codeOf(harness, { ...base, conversation: 1, scope: "profile" })).toBe(
        "conversation_limit",
      );
      expect(await codeOf(harness, { ...base, session: 2 })).toBe("rate_limited");
      expect(await codeOf(harness, { ...base, session: 2, limits: { rateIpPerHour: 0 } })).toBe(
        "rate_limited",
      );
      expect(await codeOf(harness, { ...base, session: 2, limits: {} })).toBe("budget_exhausted");
    });
  });

  describe("admitTurn: quotas", () => {
    test("session quotas per UTC hour and per lifetime, with Retry-After", async () => {
      const harness = await make();
      const expiresAt = T0 + 5 * HOUR;
      const limits = { rateSessionPerHour: 2, sessionMaxMessages: 3 };
      const input = { limits, expiresAt };
      expect(await codeOf(harness, { now: T0, ...input })).toBe("ok");
      expect(await codeOf(harness, { now: T0 + 1, ...input })).toBe("ok");
      const hourly = await harness.store.admitTurn(admitInput({ now: T0 + 2, ...input }));
      expect(hourly).toMatchObject({
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: Math.ceil((T0_HOUR + HOUR - (T0 + 2)) / SECOND),
      });

      const nextHour = T0_HOUR + HOUR;
      const third = await harness.store.admitTurn(admitInput({ now: nextHour, ...input }));
      expect(third.ok && third.counters.slice(0, 2)).toEqual([
        { key: `session:${sessionId(1)}:msg`, window: "life", windowStart: 0, count: 3 },
        { key: `session:${sessionId(1)}:msg`, window: "hour", windowStart: nextHour, count: 1 },
      ]);
      const lifetime = await harness.store.admitTurn(admitInput({ now: nextHour + 1, ...input }));
      expect(lifetime).toMatchObject({
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: Math.ceil((expiresAt - (nextHour + 1)) / SECOND),
      });
    });

    test("with several quotas reached, Retry-After is that of the last one to free a slot", async () => {
      const harness = await make();
      const limits = { rateSessionPerHour: 1, rateIpPerDay: 1 };
      expect(await codeOf(harness, { now: T0, limits })).toBe("ok");
      const refused = await harness.store.admitTurn(admitInput({ now: T0, limits }));
      expect(refused).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: (MIDNIGHT - T0) / SECOND,
      });
    });

    test("IP quotas per UTC hour and day, across sessions", async () => {
      const harness = await make();
      const limits = { rateIpPerHour: 2, rateIpPerDay: 3 };
      expect(await codeOf(harness, { now: T0, session: 1, limits })).toBe("ok");
      expect(await codeOf(harness, { now: T0, session: 2, limits })).toBe("ok");
      const hourly = await harness.store.admitTurn(admitInput({ now: T0, session: 3, limits }));
      expect(hourly).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: (T0_HOUR + HOUR - T0) / SECOND,
      });
      expect(await codeOf(harness, { now: T0, session: 3, ip: 2, limits })).toBe("ok");

      const nextHour = T0_HOUR + HOUR;
      expect(await codeOf(harness, { now: nextHour, session: 3, limits })).toBe("ok");
      const daily = await harness.store.admitTurn(
        admitInput({ now: nextHour, session: 4, limits }),
      );
      expect(daily).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: (MIDNIGHT - nextHour) / SECOND,
      });
    });

    test("job offers count under their own keys", async () => {
      const harness = await make();
      const expiresAt = T0 + 3 * HOUR;
      const limits = { sessionMaxMessages: 1, rateJobOfferPerSession: 1, rateJobOfferIpPerDay: 5 };
      expect(await codeOf(harness, { now: T0, expiresAt, limits })).toBe("ok");
      expect(await codeOf(harness, { now: T0, expiresAt, limits })).toBe("rate_limited");

      const job = await harness.store.admitTurn(
        admitInput({ now: T0, expiresAt, limits, kind: "job_offer" }),
      );
      expect(job).toMatchObject({
        ok: true,
        value: { conversation: null, history: [] },
        counters: [
          { key: `session:${sessionId(1)}:job`, window: "life", windowStart: 0, count: 1 },
          { key: `ip:${ipHash(1)}:job`, window: "day", windowStart: T0_DAY, count: 1 },
        ],
      });
      const second = await harness.store.admitTurn(
        admitInput({ now: T0, expiresAt, limits, kind: "job_offer" }),
      );
      expect(second).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: (expiresAt - T0) / SECOND,
      });
      const [session] = (await read(harness)).sessions;
      expect(session).toMatchObject({ messages: 1, job_offers: 1 });

      const ipDaily = await harness.store.admitTurn(
        admitInput({ now: T0, session: 2, kind: "job_offer", limits: { rateJobOfferIpPerDay: 1 } }),
      );
      expect(ipDaily).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: (MIDNIGHT - T0) / SECOND,
      });
    });

    test("a job offer with a conversation id is a function error", async () => {
      const harness = await make();
      await expectFunctionError(
        harness.store.admitTurn(admitInput({ now: T0, kind: "job_offer", conversation: 1 })),
        "invalid_argument",
      );
    });

    test("two admissions racing for the last slot admit exactly one", async () => {
      const harness = await make();
      const limits = { rateIpPerHour: 3 };
      expect(await codeOf(harness, { now: T0, session: 1, limits })).toBe("ok");
      expect(await codeOf(harness, { now: T0, session: 2, limits })).toBe("ok");
      const first = harness.store.admitTurn(admitInput({ now: T0, session: 3, limits }));
      const second = harness.store.admitTurn(admitInput({ now: T0, session: 4, limits }));
      const results = await Promise.all([first, second]);
      expect(results.filter((admission) => admission.ok)).toHaveLength(1);
      expect(
        results.filter((admission) => !admission.ok && admission.code === "rate_limited"),
      ).toHaveLength(1);
      const counter = (await read(harness)).rate_counters.find(
        (doc) => doc.key === `ip:${ipHash(1)}:msg` && doc.window === "hour",
      );
      expect(counter?.count).toBe(3);
    });
  });

  describe("admitTurn: daily budget (docs/05 §9.2)", () => {
    test("other turns in flight refuse for a few seconds, leave exhausted_at null, then admit", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.5)] });
      expect(await codeOf(harness, { now: T0, reservedUsd: 0.25 })).toBe("ok");

      // Recorded spend 1.5: one more turn fits (1.55 < 2); ten turns reserve 0.5: the sum reaches 2.
      const before = await read(harness);
      for (const kind of ["chat", "job_offer"] as const) {
        const refused = await harness.store.admitTurn(
          admitInput({ now: T0 + 1, session: 2, kind, reservedUsd: 0.5 }),
        );
        expect(refused).toEqual({
          ok: false,
          code: "rate_limited",
          retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
          budget: { day: utcDayOf(T0), totalUsd: 1.5, exhausted: false },
          visitorSpend: spendCounter(1, T0_DAY, 0),
        });
      }
      // A refusal writes nothing: exhausted_at stays null, no counter moved.
      expect(await read(harness)).toEqual(before);
      expect(await harness.store.budgetState(utcDayOf(T0))).toEqual({
        day: utcDayOf(T0),
        totalUsd: 1.5,
        exhausted: false,
      });

      // The turns in flight finish with a real cost that leaves budget (1.5 + 0.3 = 1.8): with
      // one turn in flight left, the next request is admitted.
      await harness.store.finishTurn(
        finishInput({ now: T0 + 2, session: 1, spend: [spendRow(T0 + 2, 0.3)] }),
      );
      const admitted = await harness.store.admitTurn(
        admitInput({ now: T0 + 3, session: 2, reservedUsd: 0.05 }),
      );
      expect(admitted).toMatchObject({
        ok: true,
        budget: { day: utcDayOf(T0), totalUsd: 1.8, exhausted: false },
      });
    });

    test("recorded spend at or above the budget refuses, sets exhausted_at and stays refused", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.5)] });
      // Refused for the reservations only: the day stays open.
      expect(await codeOf(harness, { now: T0, reservedUsd: 0.5 })).toBe("rate_limited");
      expect((await read(harness)).daily_spend[0]?.exhausted_at).toBeNull();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.5)] });

      // The recorded spend alone reached the budget (2): closed, with nothing reserved.
      const before = await read(harness);
      const refused = await harness.store.admitTurn(admitInput({ now: T0, reservedUsd: 0 }));
      expect(refused).toEqual({
        ok: false,
        code: "budget_exhausted",
        retryAfterSeconds: (MIDNIGHT - T0) / SECOND,
        budget: { day: utcDayOf(T0), totalUsd: 2, exhausted: true },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
      const after = await read(harness);
      expect(after.daily_spend).toEqual([{ day: utcDayOf(T0), total_usd: 2, exhausted_at: T0 }]);
      expect({ ...after, daily_spend: [] }).toEqual({ ...before, daily_spend: [] });
      expect(await harness.store.budgetState(utcDayOf(T0))).toEqual({
        day: utcDayOf(T0),
        totalUsd: 2,
        exhausted: true,
      });

      // The kill switch stays tripped until 00:00 UTC (docs/05 §9.3), even under a higher budget,
      // and exhausted_at keeps the time it first tripped.
      expect(await codeOf(harness, { now: T0 + 60_000, reservedUsd: 0, budgetUsd: 5 })).toBe(
        "budget_exhausted",
      );
      expect((await read(harness)).daily_spend[0]?.exhausted_at).toBe(T0);
      const nextDay = await harness.store.admitTurn(
        admitInput({ now: MIDNIGHT, session: 2, reservedUsd: 0 }),
      );
      expect(nextDay).toMatchObject({
        ok: true,
        budget: { day: utcDayOf(MIDNIGHT), totalUsd: 0, exhausted: false },
      });
    });

    test("no room for one more turn closes the day, with no other turn in flight", async () => {
      // 1.95 + 0.05 is exactly 2: a chat turn alone (its own reservation only) cannot be admitted.
      for (const kind of ["chat", "job_offer"] as const) {
        const harness = await make();
        await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.95)] });
        const before = await read(harness);
        const refused = await harness.store.admitTurn(
          admitInput({ now: T0 + 1, kind, reservedUsd: TURN_RESERVATION_USD }),
        );
        expect(refused).toEqual({
          ok: false,
          code: "budget_exhausted",
          retryAfterSeconds: Math.ceil((MIDNIGHT - (T0 + 1)) / SECOND),
          budget: { day: utcDayOf(T0), totalUsd: 1.95, exhausted: true },
          visitorSpend: spendCounter(1, T0_DAY, 0),
        });
        const after = await read(harness);
        expect(after.daily_spend).toEqual([
          { day: utcDayOf(T0), total_usd: 1.95, exhausted_at: T0 + 1 },
        ]);
        expect({ ...after, daily_spend: [] }).toEqual({ ...before, daily_spend: [] });
        // Closed until 00:00 UTC, whatever is reserved.
        expect(await codeOf(harness, { now: T0 + 60_000, kind, reservedUsd: 0 })).toBe(
          "budget_exhausted",
        );
        expect(await codeOf(harness, { now: MIDNIGHT, kind, session: 2, reservedUsd: 0 })).toBe(
          "ok",
        );
      }
      // 1.94 leaves room: the turn alone is admitted.
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.94)] });
      expect(await codeOf(harness, { now: T0, reservedUsd: TURN_RESERVATION_USD })).toBe("ok");
      expect((await read(harness)).daily_spend[0]?.exhausted_at).toBeNull();
    });

    test("amounts compare in micro-dollars rounded against the visitor on both stores", async () => {
      // 0.35 + 0.05 against 0.40: a binary sum of 0.39999999999999997, exactly the budget in
      // micro-dollars. A turn alone cannot be admitted: closed.
      const closedDay = await make();
      await closedDay.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.35)] });
      expect(
        await codeOf(closedDay, { now: T0, budgetUsd: 0.4, reservedUsd: TURN_RESERVATION_USD }),
      ).toBe("budget_exhausted");
      expect((await read(closedDay)).daily_spend[0]?.exhausted_at).toBe(T0);

      // Budget 0.33, 0.03 spent, five other turns in flight: a session creation and its first turn
      // decide alike (both reach 330 000 micro-dollars): temporary, the day stays open.
      const busy = await make();
      await busy.store.recordSpend({ now: T0, rows: [spendRow(T0, 0.03)] });
      const creation = await busy.store.createSession(
        createSessionInput({
          now: T0,
          session: 2,
          budgetUsd: 0.33,
          reservedUsd: TURN_RESERVATION_USD * 5,
        }),
      );
      expect(creation).toMatchObject({ ok: false, code: "rate_limited" });
      expect(
        await codeOf(busy, {
          now: T0,
          budgetUsd: 0.33,
          reservedUsd: TURN_RESERVATION_USD * 6,
        }),
      ).toBe("rate_limited");
      expect((await read(busy)).daily_spend[0]?.exhausted_at).toBeNull();
    });

    test("recorded spend above the budget closes the day with reservations too", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 2.4)] });
      expect(await harness.store.admitTurn(admitInput({ now: T0, reservedUsd: 0.5 }))).toEqual({
        ok: false,
        code: "budget_exhausted",
        retryAfterSeconds: (MIDNIGHT - T0) / SECOND,
        budget: { day: utcDayOf(T0), totalUsd: 2.4, exhausted: true },
        visitorSpend: spendCounter(1, T0_DAY, 0),
      });
    });

    test("a zero budget refuses everything, even with nothing spent", async () => {
      const harness = await make();
      expect(await codeOf(harness, { now: T0, budgetUsd: 0 })).toBe("budget_exhausted");
      expect((await read(harness)).daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 0, exhausted_at: T0 },
      ]);
    });
  });

  describe("admitTurn: a refusal writes nothing but exhausted_at", () => {
    test.each([
      ["unauthorized", { session: 5, expiresAt: T0 }],
      ["not_found", { conversation: 9 }],
      ["invalid_request", { conversation: 1, scope: "profile" as const }],
      ["conversation_limit", { conversation: 1, limits: { maxTurnsPerConversation: 1 } }],
      ["rate_limited", { limits: { rateIpPerDay: 1 } }],
    ])("%s", async (code, options) => {
      const harness = await make();
      await saveTurns(harness, 1);
      expect(await codeOf(harness, { now: T0, session: 1 })).toBe("ok");
      const before = await read(harness);
      expect(await codeOf(harness, { now: T0 + 1, createdAt: T0 - HOUR, ...options })).toBe(code);
      expect(await read(harness)).toEqual(before);
    });
  });

  test("an invalid input is a function error", async () => {
    const harness = await make();
    const { now: _now, ...withoutNow } = admitInput({ now: T0 });
    const error = await harness.store.admitTurn(withoutNow as never).catch((caught) => caught);
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((await read(harness)).sessions).toEqual([]);
  });
}
