// `admitTurn` (docs/03 §2.1, §4.2, §5, §10; docs/05 §8.2 `turns.admit`, §9.2).
import { type Scope, utcDayOf } from "@askfolio/shared";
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
    test("total_usd + reservedUsd >= budget refuses, sets exhausted_at and stays refused", async () => {
      const harness = await make();
      await harness.store.recordSpend({ now: T0, rows: [spendRow(T0, 1.5)] });
      expect(await codeOf(harness, { now: T0, reservedUsd: 0.25 })).toBe("ok");

      const before = await read(harness);
      const refused = await harness.store.admitTurn(admitInput({ now: T0, reservedUsd: 0.5 }));
      expect(refused).toEqual({
        ok: false,
        code: "budget_exhausted",
        retryAfterSeconds: (MIDNIGHT - T0) / SECOND,
        budget: { day: utcDayOf(T0), totalUsd: 1.5, exhausted: true },
      });
      const after = await read(harness);
      expect(after.daily_spend).toEqual([{ day: utcDayOf(T0), total_usd: 1.5, exhausted_at: T0 }]);
      expect({ ...after, daily_spend: [] }).toEqual({ ...before, daily_spend: [] });
      expect(await harness.store.budgetState(utcDayOf(T0))).toEqual({
        day: utcDayOf(T0),
        totalUsd: 1.5,
        exhausted: true,
      });

      // The kill switch stays tripped until 00:00 UTC (docs/05 §9.3), and exhausted_at keeps
      // the time it first tripped.
      expect(await codeOf(harness, { now: T0 + 60_000, reservedUsd: 0 })).toBe("budget_exhausted");
      expect((await read(harness)).daily_spend[0]?.exhausted_at).toBe(T0);
      const nextDay = await harness.store.admitTurn(
        admitInput({ now: MIDNIGHT, session: 2, reservedUsd: 0 }),
      );
      expect(nextDay).toMatchObject({
        ok: true,
        budget: { day: utcDayOf(MIDNIGHT), totalUsd: 0, exhausted: false },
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
