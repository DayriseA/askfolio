// @vitest-environment edge-runtime
// Behaviour of the functions beyond the conformance suite: the Zod check inside the
// handlers (a call that passes the `v` validators but breaks a shared rule writes nothing), the
// classification of convex-test errors, the secret on every call, the salt bytes, the question
// log export pages, and the schema's enumerations.
import {
  DAILY_SALT_BYTES,
  RESERVATION_RETRY_AFTER_SECONDS,
  RedactedString,
  utcDayOf,
} from "@askfolio/shared";
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { api } from "../../convex/_generated/api.js";
import { classifyStateError } from "../../src/convex-errors.js";
import { exportQuestionLogPage } from "../../src/convex-store.js";
import { StateFunctionError, StateUnavailableError } from "../../src/errors.js";
import { QUESTION_LOG_COLUMNS } from "../../src/question-log-columns.js";
import {
  admitInput,
  createSessionInput,
  finishInput,
  ipHash,
  questionLogRow,
  spendCounter,
  spendRow,
  T0,
  T0_DAY,
} from "../conformance/harness.js";
import { makeConvex, makeStore, readTables, SECRET, testCaller } from "./harness.js";

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

function codeOf(error: unknown): unknown {
  return error instanceof ConvexError ? (error.data as { code?: unknown }).code : undefined;
}

describe("arguments checked again inside the handlers", () => {
  test("a call that passes the v validators but breaks a shared rule is invalid_argument", async () => {
    const t = makeConvex();
    const finish = finishInput({ now: T0, spend: [spendRow(T0, 1)] });
    const calls: (() => Promise<unknown>)[] = [
      () =>
        t.mutation(api.sessions.create, {
          ...createSessionInput({ now: T0 }),
          ipHash: "10.0.0.1",
          secret: SECRET,
        }),
      () =>
        t.mutation(api.turns.admit, {
          ...admitInput({ now: T0 }),
          scope: "everything",
          secret: SECRET,
        }),
      () =>
        t.mutation(api.turns.finish, {
          ...finish,
          spend: [{ ...spendRow(T0, 1), day: "2026-01-01" }],
          secret: SECRET,
        }),
      () =>
        t.mutation(api.turns.finish, {
          ...finish,
          spend: [spendRow(T0, 1, { budget_weight: 1.5 })],
          secret: SECRET,
        }),
      () => t.mutation(api.turns.finish, { ...finish, offTopic: true, secret: SECRET }),
      () =>
        t.mutation(api.salts.daily, {
          day: utcDayOf(T0),
          candidate: new ArrayBuffer(DAILY_SALT_BYTES - 1),
          secret: SECRET,
        }),
      () => t.query(api.spend.budget, { day: "2026-02-30", secret: SECRET }),
      () =>
        t.mutation(api.question_log.observe, {
          questionLogId: "x",
          verdict: "observed_pass",
          probability: 2,
          secret: SECRET,
        }),
    ];
    for (const call of calls) expect(codeOf(await rejection(call()))).toBe("invalid_argument");
    const tables = await readTables(t);
    expect(Object.values(tables).every((rows) => rows.length === 0)).toBe(true);
  });

  test("an unknown field, a wrong type or a missing field is a validator error, classified invalid_argument", async () => {
    const t = makeConvex();
    const { visitorBudgetUsd: _session, ...sessionWithout } = createSessionInput({ now: T0 });
    const { visitorBudgetUsd: _turn, ...turnWithout } = admitInput({ now: T0 });
    const errors = [
      await rejection(
        t.mutation(api.sessions.create, {
          ...createSessionInput({ now: T0 }),
          extra: 1,
          secret: SECRET,
        } as never),
      ),
      await rejection(t.query(api.spend.budget, { day: 7, secret: SECRET } as never)),
      await rejection(
        t.mutation(api.sessions.create, { ...sessionWithout, secret: SECRET } as never),
      ),
      await rejection(t.mutation(api.turns.admit, { ...turnWithout, secret: SECRET } as never)),
    ];
    for (const error of errors) {
      const classified = classifyStateError("createSession", error);
      expect(classified).toBeInstanceOf(StateFunctionError);
      expect((classified as StateFunctionError).reason).toBe("invalid_argument");
    }
  });
});

describe("the budget refusal of turns.admit and sessions.create", () => {
  test("other turns in flight: rate_limited, exhausted_at null; no room for one turn: closed", async () => {
    const t = makeConvex();
    const day = utcDayOf(T0);
    await t.mutation(api.spend.record, { now: T0, rows: [spendRow(T0, 1.5)], secret: SECRET });
    const temporary = {
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
      budget: { day, totalUsd: 1.5, exhausted: false },
      visitorSpend: spendCounter(1, T0_DAY, 0),
    };
    const reserved = { budgetUsd: 2, reservedUsd: 0.5 };
    expect(
      await t.mutation(api.turns.admit, {
        ...admitInput({ now: T0, ...reserved }),
        secret: SECRET,
      }),
    ).toEqual(temporary);
    expect(
      await t.mutation(api.sessions.create, {
        ...createSessionInput({ now: T0, ...reserved }),
        secret: SECRET,
      }),
    ).toEqual(temporary);
    expect((await readTables(t)).daily_spend).toEqual([
      { day, total_usd: 1.5, exhausted_at: null },
    ]);

    // 1.5 + 0.45 = 1.95: one more turn no longer fits (1.95 + 0.05 is exactly 2), so a turn
    // alone closes the day, as a session creation would.
    await t.mutation(api.spend.record, { now: T0, rows: [spendRow(T0, 0.45)], secret: SECRET });
    expect(
      await t.mutation(api.turns.admit, {
        ...admitInput({ now: T0 + 1, budgetUsd: 2, reservedUsd: 0.05 }),
        secret: SECRET,
      }),
    ).toMatchObject({ ok: false, code: "budget_exhausted", budget: { exhausted: true } });
    expect((await readTables(t)).daily_spend).toEqual([
      { day, total_usd: 1.95, exhausted_at: T0 + 1 },
    ]);
    expect(await t.query(api.spend.budget, { day, secret: SECRET })).toEqual({
      day,
      totalUsd: 1.95,
      exhausted: true,
    });
    expect(
      await t.mutation(api.sessions.create, {
        ...createSessionInput({ now: T0 + 2, session: 2, budgetUsd: 2, reservedUsd: 0 }),
        secret: SECRET,
      }),
    ).toMatchObject({ ok: false, code: "budget_exhausted" });
  });
});

describe("ConvexStateStore over convex-test", () => {
  test("a wrong secret makes every operation StateUnavailableError unauthorized", async () => {
    const t = makeConvex();
    const wrong = "wrong-state-secret-0123456789-abcdefghij";
    const store = makeStore(t, wrong);
    const operations: (() => Promise<unknown>)[] = [
      () => store.dailySalt(utcDayOf(T0), new Uint8Array(DAILY_SALT_BYTES)),
      () => store.createSession(createSessionInput({ now: T0 })),
      () => store.admitTurn(admitInput({ now: T0 })),
      () => store.finishTurn(finishInput({ now: T0 })),
      () => store.recordSpend({ now: T0, rows: [] }),
      () => store.replayDegraded({ now: T0, spend: [], counters: [], revokedSessions: [] }),
      () =>
        store.recordObservation({ questionLogId: "q", verdict: "observed_pass", probability: 0 }),
      () => store.budgetState(utcDayOf(T0)),
      () => store.ping(),
      () => store.exportQuestionLogPage(null),
    ];
    for (const operation of operations) {
      const error = await rejection(operation());
      expect(error).toBeInstanceOf(StateUnavailableError);
      expect((error as StateUnavailableError).reason).toBe("unauthorized");
      expect(
        JSON.stringify({ ...(error as object), message: (error as Error).message }),
      ).not.toMatch(/wrong-state-secret|test-state-secret/);
    }
    expect(Object.values(await readTables(t)).every((rows) => rows.length === 0)).toBe(true);
  });

  test("every call carries the secret", async () => {
    const t = makeConvex();
    const seen: unknown[] = [];
    const caller = testCaller(t);
    const spy = {
      query: ((reference, args) => {
        seen.push(args);
        return caller.query(reference, args);
      }) as typeof caller.query,
      mutation: ((reference, args) => {
        seen.push(args);
        return caller.mutation(reference, args);
      }) as typeof caller.mutation,
    };
    const { ConvexStateStore } = await import("../../src/convex-store.js");
    const store = new ConvexStateStore({ caller: spy, secret: new RedactedString(SECRET) });
    await store.ping();
    await store.budgetState(utcDayOf(T0));
    await store.createSession(createSessionInput({ now: T0 }));
    expect(seen.length).toBe(3);
    for (const args of seen) expect((args as { secret?: string }).secret).toBe(SECRET);
  });

  test("dailySalt sends and returns 32 bytes", async () => {
    const t = makeConvex();
    const store = makeStore(t);
    const candidate = Uint8Array.from({ length: DAILY_SALT_BYTES }, (_, index) => index);
    const salt = await store.dailySalt(utcDayOf(T0), candidate);
    expect(salt).toBeInstanceOf(Uint8Array);
    expect([...salt]).toEqual([...candidate]);
    const again = await store.dailySalt(utcDayOf(T0), new Uint8Array(DAILY_SALT_BYTES));
    expect([...again]).toEqual([...candidate]);
  });

  test("a session id created twice is a handler error", async () => {
    const t = makeConvex();
    const store = makeStore(t);
    await store.createSession(createSessionInput({ now: T0 }));
    const error = await rejection(store.createSession(createSessionInput({ now: T0 + 1 })));
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("handler_error");
  });

  test("an unknown or foreign question-log id is a handler error", async () => {
    const t = makeConvex();
    const store = makeStore(t);
    await store.createSession(createSessionInput({ now: T0 }));
    const sessionDocId = await t.run(
      async (ctx) => (await ctx.db.query("sessions").first())?._id as string,
    );
    for (const questionLogId of ["unknown", sessionDocId]) {
      const error = await rejection(
        store.recordObservation({ questionLogId, verdict: "observed_flag", probability: 0.5 }),
      );
      expect(error).toBeInstanceOf(StateFunctionError);
      expect((error as StateFunctionError).reason).toBe("handler_error");
    }
  });
});

describe("question_log.exportPage", () => {
  test("pages of at most 500 rows in `at` order, without system fields", async () => {
    const t = makeConvex();
    const total = 1200;
    await t.run(async (ctx) => {
      // Inserted out of order: the export follows `at`, not the insertion order.
      for (let index = 0; index < total; index += 1) {
        const at = T0 + ((index * 7919) % total) * 1000;
        await ctx.db.insert("question_log", questionLogRow(at, { ip_hash: ipHash(index) }));
      }
    });
    const caller = testCaller(t);
    const secret = new RedactedString(SECRET);
    const pages: number[] = [];
    const rows: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = await exportQuestionLogPage(caller, secret, cursor);
      pages.push(page.rows.length);
      rows.push(...page.rows);
      if (page.isDone) break;
      cursor = page.cursor;
    }
    expect(pages.slice(0, 3)).toEqual([500, 500, 200]);
    expect(pages.slice(3).every((size) => size === 0)).toBe(true);
    expect(rows.length).toBe(total);
    const ats = rows.map((row) => row.at as number);
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    // Every column; the optional `job_offer_prompt_version` only on job-offer rows.
    for (const row of rows.slice(0, 3)) {
      const columns = QUESTION_LOG_COLUMNS.filter(
        (column) => column !== "job_offer_prompt_version" || row.kind === "job_offer",
      );
      expect(Object.keys(row).sort()).toEqual([...columns].sort());
    }
  });

  test("a cursor that is not a string or null is refused before the call", async () => {
    const t = makeConvex();
    const error = await rejection(
      exportQuestionLogPage(testCaller(t), new RedactedString(SECRET), 7 as never),
    );
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("invalid_argument");
  });
});

describe("schema", () => {
  test("rejects an enumeration value outside its literals", async () => {
    const t = makeConvex();
    await expect(
      t.run(async (ctx) => {
        await ctx.db.insert("question_log", {
          ...questionLogRow(T0),
          judge_verdict: "maybe",
        } as never);
      }),
    ).rejects.toThrow();
    await expect(
      t.run(async (ctx) => {
        await ctx.db.insert("rate_counters", {
          key: "k",
          window: "week",
          window_start: 0,
          count: 0,
        } as never);
      }),
    ).rejects.toThrow();
  });
});
