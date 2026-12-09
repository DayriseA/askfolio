// @vitest-environment edge-runtime
// The functions after task 62 against the image of the tag v0.1.0 (task 62 criterion 7, docs/05
// §8.3): `askfolio push` deploys the functions before the new image starts, so for a while the
// former image calls them. It passes the arguments of its time (no `visitorBudgetUsd`) and reads
// the results with the schemas of its time, copied below from the tag v0.1.0 and frozen
// (`git show v0.1.0:packages/shared/src/state-store.ts`, with `ConversationIdSchema` of `api.ts`
// and the scope grammar of `scope-grammar.ts`): nothing here imports today's schemas, so a later
// change of them cannot make this test pass. The admission results are strict objects, a counter
// key matches the former pattern, `FinishTurnResult` is a plain object (extra fields stripped).
import { utcDayOf } from "@askfolio/shared";
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { api } from "../../convex/_generated/api.js";
import {
  admitInput,
  createSessionInput,
  finishInput,
  ipHash,
  spendRow,
  T0,
  T0_DAY,
} from "../conformance/harness.js";
import { makeConvex, readTables, SECRET } from "./harness.js";

// ─── The schemas of v0.1.0, copied from the tag and frozen ────────────────────────────────────
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
function v010UtcDayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
const V010UtcDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "must be YYYY-MM-DD" })
  .refine((day) => {
    const at = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(at) && v010UtcDayOf(at) === day;
  }, "must be a calendar day");
const v010Count = z.number().int().nonnegative();
const V010_COUNTER_KEY_PATTERN =
  /^(?:session:[A-Za-z0-9_-]{22}:(?:msg|job|off_topic)|ip:[0-9a-f]{32}:(?:msg|sessions|job))$/;
const V010CounterValue = z
  .strictObject({
    key: z.string().regex(V010_COUNTER_KEY_PATTERN, { message: "must be a known counter key" }),
    window: z.enum(["hour", "day", "life"]),
    windowStart: z.number().int().nonnegative(),
    count: v010Count,
  })
  .refine(
    (counter) =>
      counter.window === "life"
        ? counter.windowStart === 0
        : counter.windowStart % (counter.window === "hour" ? HOUR_MS : DAY_MS) === 0,
    { message: "windowStart must start its window (0 for life)", path: ["windowStart"] },
  );
const V010BudgetState = z.object({
  day: V010UtcDay,
  totalUsd: z.number().nonnegative(),
  exhausted: z.boolean(),
});
const V010_RETRY_AFTER_CODES = ["rate_limited", "budget_exhausted"];
const V010Refusal = z
  .strictObject({
    ok: z.literal(false),
    budget: V010BudgetState,
    retryAfterSeconds: z.number().int().positive().optional(),
    code: z.enum([
      "unauthorized",
      "invalid_request",
      "not_found",
      "conversation_limit",
      "rate_limited",
      "budget_exhausted",
    ]),
  })
  .refine(
    (refusal) =>
      (refusal.retryAfterSeconds !== undefined) === V010_RETRY_AFTER_CODES.includes(refusal.code),
    {
      message: "retryAfterSeconds is set exactly for rate_limited and budget_exhausted",
      path: ["retryAfterSeconds"],
    },
  );
function v010Admission<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion("ok", [
    z.strictObject({
      ok: z.literal(true),
      value,
      budget: V010BudgetState,
      counters: z.array(V010CounterValue),
    }),
    V010Refusal,
  ]);
}
const V010_PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const V010_SCOPE_PATTERN = new RegExp(
  `^(?:profile|all|project:${V010_PROJECT_ID_PATTERN.source.slice(1, -1)})$`,
);
const V010Scope = z.custom<string>(
  (value) => typeof value === "string" && V010_SCOPE_PATTERN.test(value),
);
const V010ConversationId = z.string().regex(/^c_[A-Za-z0-9_-]{22}$/, {
  message: "must match ^c_[A-Za-z0-9_-]{22}$",
});
const V010ConversationMessage = z.object({
  seq: v010Count,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});
const V010AdmittedTurn = z
  .object({
    conversation: z
      .object({ conversationId: V010ConversationId, scope: V010Scope, turns: v010Count })
      .nullable(),
    history: z.array(V010ConversationMessage),
  })
  .refine(
    (turn) => turn.history.every((message, index) => message.seq === index),
    "history must be in seq order, from 0",
  );
const V010SessionAdmission = v010Admission(z.null());
const V010TurnAdmission = v010Admission(V010AdmittedTurn);
const V010FinishTurnResult = z.object({
  budget: V010BudgetState,
  questionLogId: z.string().min(1).nullable(),
});

describe("the image of v0.1.0 against the functions of task 62", () => {
  test("its arguments are accepted and its strict schemas read every result", async () => {
    const t = makeConvex();
    // The new image recorded a visitor's spend above their ceiling earlier the same day.
    await t.mutation(api.turns.finish, {
      ...finishInput({ now: T0, spend: [spendRow(T0, 1.5)] }),
      secret: SECRET,
    });

    // The former image passes no ceiling: no visitor check, nothing new in the results.
    const session = await t.mutation(api.sessions.create, {
      ...createSessionInput({ now: T0 + 1, session: 2 }),
      secret: SECRET,
    });
    expect(V010SessionAdmission.parse(session)).toMatchObject({ ok: true });
    const admitted = await t.mutation(api.turns.admit, {
      ...admitInput({ now: T0 + 1, session: 2 }),
      secret: SECRET,
    });
    expect(V010TurnAdmission.parse(admitted)).toMatchObject({ ok: true });
    const refused = await t.mutation(api.turns.admit, {
      ...admitInput({ now: T0 + 1, session: 2, limits: { rateIpPerDay: 1 } }),
      secret: SECRET,
    });
    expect(V010TurnAdmission.parse(refused)).toMatchObject({ ok: false, code: "rate_limited" });

    // Its turns count in the visitor's spend, which the new image reads afterwards.
    const finished = await t.mutation(api.turns.finish, {
      ...finishInput({ now: T0 + 2, session: 2, spend: [spendRow(T0 + 2, 0.25)] }),
      secret: SECRET,
    });
    expect(V010FinishTurnResult.parse(finished)).toEqual({
      budget: { day: utcDayOf(T0), totalUsd: 1.75, exhausted: false },
      questionLogId: expect.any(String),
    });
    expect((await readTables(t)).rate_counters).toContainEqual({
      key: `ip:${ipHash(1)}:spend`,
      window: "day",
      window_start: T0_DAY,
      count: 1_750_000,
    });
  });

  test("a row without budget_weight, as the image of 0.2.1 sends it, counts its cost (D34, D35)", async () => {
    const t = makeConvex();
    await t.mutation(api.turns.finish, {
      ...finishInput({ now: T0, spend: [spendRow(T0, 1, { budget_weight: 0.15 })] }),
      secret: SECRET,
    });
    const finished = await t.mutation(api.turns.finish, {
      ...finishInput({ now: T0 + 1, spend: [spendRow(T0 + 1, 0.25)] }),
      secret: SECRET,
    });
    expect(V010FinishTurnResult.parse(finished)).toMatchObject({
      budget: { day: utcDayOf(T0), totalUsd: 0.4, exhausted: false },
    });
    await expect(
      t.mutation(api.turns.finish, {
        ...finishInput({ now: T0 + 2, spend: [spendRow(T0 + 2, 1, { budget_weight: 1.5 })] }),
        secret: SECRET,
      }),
    ).rejects.toThrow();
  });

  test("the new argument is optional, typed, and behind the service secret", async () => {
    const t = makeConvex();
    const withoutSecret = t.mutation(api.turns.admit, {
      ...admitInput({ now: T0, visitorBudgetUsd: 1 }),
      secret: "wrong-secret-0123456789-abcdefghijklmnop",
    });
    const error = await withoutSecret.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<{ code: string }>).data.code).toBe("state_unauthorized");
    await expect(
      t.mutation(api.turns.admit, {
        ...admitInput({ now: T0 }),
        visitorBudgetUsd: "1.00" as never,
        secret: SECRET,
      }),
    ).rejects.toThrow();
  });
});
