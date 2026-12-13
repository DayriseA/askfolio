// The StateStore contract (docs/05 §8.1, §8.2): the schemas accept the documented shapes, refuse
// what the contract excludes (a missing `now` first of all), and follow the document.
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  ADMISSION_REFUSAL_CODES,
  type Admission,
  AdmitTurnInputSchema,
  type AdmittedTurn,
  BudgetStateSchema,
  COUNTER_WINDOWS,
  CounterValueSchema,
  CreateSessionInputSchema,
  DAILY_SALT_BYTES,
  DailySaltSchema,
  ERROR_CODES,
  FinishTurnInputSchema,
  IpHashSchema,
  JUDGE_VERDICTS,
  ObservationInputSchema,
  QuestionLogRowSchema,
  RecordSpendInputSchema,
  ReplayInputSchema,
  SessionAdmissionSchema,
  SPEND_KINDS,
  SpendRowSchema,
  type StateStore,
  TURN_FINISHES,
  TurnAdmissionSchema,
  UtcDaySchema,
  utcDayOf,
} from "../src/index.js";
import { fencedBlocks, readDoc, section } from "./docs.js";

const T0 = Date.UTC(2026, 9, 20, 15, 12, 0);
const IP = "0123456789abcdef0123456789abcdef";
const SID = "qX3fJ8rT2mN5pL9vW4yZ7a";
const CID = "c_AbCdEfGhIjKlMnOpQrStUv";

const createSession = {
  now: T0,
  sessionId: SID,
  ipHash: IP,
  expiresAt: T0 + 7_200_000,
  limits: { rateSessionsPerIpPerHour: 20 },
  budgetUsd: 2,
  reservedUsd: 0.05,
  visitorBudgetUsd: 0.5,
};

const admit = {
  now: T0,
  kind: "chat",
  session: { sessionId: SID, createdAt: T0 - 60_000, expiresAt: T0 + 7_140_000 },
  ipHash: IP,
  conversationId: CID,
  scope: "project:alpha",
  limits: {
    maxTurnsPerConversation: 40,
    sessionMaxMessages: 120,
    rateSessionPerHour: 60,
    rateIpPerHour: 120,
    rateIpPerDay: 400,
    rateJobOfferPerSession: 5,
    rateJobOfferIpPerDay: 20,
  },
  budgetUsd: 2,
  reservedUsd: 0.1,
  visitorBudgetUsd: 0.5,
};

const spendRow = {
  at: T0,
  day: "2026-10-20",
  kind: "agent",
  request_id: "req-1",
  model: "deepseek/deepseek-v4.1-flash-1017",
  input_tokens: 5200,
  cache_read_tokens: 4800,
  cache_write_tokens: 0,
  output_tokens: 310,
  cost_usd: 0.0021,
  cost_source: "provider",
};

const questionLog = {
  at: T0,
  day: "2026-10-20",
  ip_hash: IP,
  kind: "chat",
  scope: "project:alpha",
  question: "What does alpha do?",
  answer_chars: 640,
  steps: 3,
  tool_calls: 4,
  touched_private: true,
  judge_verdict: "rewritten_pass",
  judge_probability: 0.12,
  rewrites: 1,
  precheck_flags: "hex_run,symbol_dense",
  finish: "ok",
  cost_usd: 0.0031,
  latency_ms: 4200,
  model: "deepseek/deepseek-v4.1-flash-1017",
  system_prompt_version: "system-v7",
  rubric_version: "rubric-v4",
  snapshot_version: "20261020T151200Z",
};

const finish = {
  now: T0 + 5000,
  kind: "chat",
  sessionId: SID,
  conversationId: CID,
  scope: "project:alpha",
  saved: true,
  messages: { user: "What does alpha do?", assistant: "Alpha is a parser." },
  spend: [spendRow],
  questionLog,
  offTopic: false,
  limits: { maxOffTopicPerSession: 10 },
};

const budget = { day: "2026-10-20", totalUsd: 0.42, exhausted: false };

function withoutNow<T extends { now: number }>(input: T): Omit<T, "now"> {
  const { now: _now, ...rest } = input;
  return rest;
}

describe("inputs", () => {
  test.each([
    ["CreateSessionInput", CreateSessionInputSchema, createSession],
    ["AdmitTurnInput", AdmitTurnInputSchema, admit],
    ["FinishTurnInput", FinishTurnInputSchema, finish],
    ["RecordSpendInput", RecordSpendInputSchema, { now: T0, rows: [spendRow] }],
    [
      "ReplayInput",
      ReplayInputSchema,
      {
        now: T0,
        spend: [spendRow],
        counters: [
          { key: `ip:${IP}:msg`, window: "day", windowStart: Date.UTC(2026, 9, 20), count: 3 },
        ],
        revokedSessions: [SID],
      },
    ],
  ] as const)(
    "%s accepts the documented shape and refuses a missing now",
    (_name, schema, input) => {
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse(withoutNow(input)).success).toBe(false);
      expect(schema.safeParse({ ...input, now: -1 }).success).toBe(false);
      expect(schema.safeParse({ ...input, now: 1.5 }).success).toBe(false);
      expect(schema.safeParse({ ...input, unknown: true }).success).toBe(false);
    },
  );

  test("a raw IP address is not an IP hash (rule 9)", () => {
    for (const ip of ["203.0.113.7", "2001:db8::1", IP.toUpperCase(), IP.slice(1)]) {
      expect(IpHashSchema.safeParse(ip).success, ip).toBe(false);
      expect(CreateSessionInputSchema.safeParse({ ...createSession, ipHash: ip }).success).toBe(
        false,
      );
    }
  });

  test("session creation needs an expiry after now", () => {
    expect(CreateSessionInputSchema.safeParse({ ...createSession, expiresAt: T0 }).success).toBe(
      false,
    );
  });

  test("admission: a first turn has no conversation id, a job offer never has one", () => {
    expect(AdmitTurnInputSchema.safeParse({ ...admit, conversationId: null }).success).toBe(true);
    expect(
      AdmitTurnInputSchema.safeParse({ ...admit, kind: "job_offer", conversationId: null }).success,
    ).toBe(true);
    expect(AdmitTurnInputSchema.safeParse({ ...admit, kind: "job_offer" }).success).toBe(false);
    expect(AdmitTurnInputSchema.safeParse({ ...admit, conversationId: "c_short" }).success).toBe(
      false,
    );
    expect(AdmitTurnInputSchema.safeParse({ ...admit, scope: "project:Bad" }).success).toBe(false);
    const { conversationId: _id, ...withoutConversation } = admit;
    expect(AdmitTurnInputSchema.safeParse(withoutConversation).success).toBe(false);
    expect(
      AdmitTurnInputSchema.safeParse({
        ...admit,
        session: { ...admit.session, expiresAt: admit.session.createdAt },
      }).success,
    ).toBe(false);
  });

  test("finishTurn: an unsaved turn, a job offer, and the consistency rules", () => {
    const unsaved = { ...finish, saved: false, messages: null };
    expect(FinishTurnInputSchema.safeParse(unsaved).success).toBe(true);
    const job = {
      ...unsaved,
      kind: "job_offer",
      conversationId: null,
      scope: "all",
      questionLog: { ...questionLog, kind: "job_offer", scope: "all", question: null },
    };
    expect(FinishTurnInputSchema.safeParse(job).success).toBe(true);
    for (const bad of [
      { ...finish, messages: null },
      { ...unsaved, messages: finish.messages },
      { ...finish, conversationId: null },
      { ...job, conversationId: CID },
      { ...finish, offTopic: true },
      { ...finish, questionLog: { ...questionLog, scope: "all" } },
      { ...finish, questionLog: { ...questionLog, kind: "job_offer", question: null } },
      { ...finish, questionLog: { ...questionLog, finish: "error" } },
      { ...finish, questionLog: { ...questionLog, finish: "client_abort" } },
    ]) {
      expect(FinishTurnInputSchema.safeParse(bad).success).toBe(false);
    }
    const offTopic = {
      ...finish,
      offTopic: true,
      questionLog: { ...questionLog, finish: "off_topic" },
    };
    expect(FinishTurnInputSchema.safeParse(offTopic).success).toBe(true);
  });

  test("observation input", () => {
    const input = { questionLogId: "q1", verdict: "observed_flag", probability: 0.7 };
    expect(ObservationInputSchema.safeParse(input).success).toBe(true);
    expect(ObservationInputSchema.safeParse({ ...input, verdict: "pass" }).success).toBe(false);
    expect(ObservationInputSchema.safeParse({ ...input, probability: 1.01 }).success).toBe(false);
  });
});

describe("records", () => {
  test("a spend row and a question-log row have the fields of docs/05 §8.1", () => {
    expect(SpendRowSchema.safeParse(spendRow).success).toBe(true);
    expect(QuestionLogRowSchema.safeParse(questionLog).success).toBe(true);
    const tables = fencedBlocks(section(readDoc("05-agent-runtime.md"), "### 8.1"), "ts")[0] ?? "";
    const fields = (table: string) => {
      const start = tables.indexOf(`${table}: defineTable({`);
      const end = tables.indexOf("})", start);
      return [...tables.slice(start, end).matchAll(/\b([a-z_]+): v\./g)].map((match) => match[1]);
    };
    expect(Object.keys(SpendRowSchema.shape)).toEqual(fields("spend_ledger"));
    expect(Object.keys(QuestionLogRowSchema.shape)).toEqual(fields("question_log"));
  });

  test("the enumerations are those of docs/05 §8.1", () => {
    const tables = fencedBlocks(section(readDoc("05-agent-runtime.md"), "### 8.1"), "ts")[0] ?? "";
    /** The values listed in the comment of the line declaring `field` that names `first`. */
    const comment = (field: string, first: string) => {
      const line =
        tables
          .split("\n")
          .find((text) => text.includes(`${field}: v.`) && text.includes(`"${first}"`)) ?? "";
      return [...(line.split("//")[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
    };
    expect([...SPEND_KINDS]).toEqual(comment("kind", "agent"));
    expect([...JUDGE_VERDICTS]).toEqual(comment("judge_verdict", "not_applied"));
    expect([...TURN_FINISHES]).toEqual(comment("finish", "ok"));
    expect([...COUNTER_WINDOWS]).toEqual(comment("window", "hour"));
    expect(comment("role", "user")).toEqual(["user", "assistant"]);
  });

  test("day must be the UTC day of at; amounts and counts are non-negative", () => {
    expect(SpendRowSchema.safeParse({ ...spendRow, day: "2026-10-21" }).success).toBe(false);
    expect(SpendRowSchema.safeParse({ ...spendRow, cost_usd: -0.01 }).success).toBe(false);
    expect(SpendRowSchema.safeParse({ ...spendRow, output_tokens: 1.5 }).success).toBe(false);
    expect(
      SpendRowSchema.safeParse({ ...spendRow, cost_usd: Number.POSITIVE_INFINITY }).success,
    ).toBe(false);
    expect(QuestionLogRowSchema.safeParse({ ...questionLog, judge_probability: 2 }).success).toBe(
      false,
    );
    expect(QuestionLogRowSchema.safeParse({ ...questionLog, question: null }).success).toBe(false);
  });

  test("counter values start their window", () => {
    const hour = Date.UTC(2026, 9, 20, 15);
    const key = `session:${SID}:msg`;
    expect(
      CounterValueSchema.safeParse({ key, window: "hour", windowStart: hour, count: 1 }).success,
    ).toBe(true);
    expect(
      CounterValueSchema.safeParse({ key, window: "life", windowStart: 0, count: 1 }).success,
    ).toBe(true);
    for (const bad of [
      { key, window: "hour", windowStart: hour + 1, count: 1 },
      { key, window: "day", windowStart: hour, count: 1 },
      { key, window: "life", windowStart: hour, count: 1 },
      { key: "session:x:msg", window: "life", windowStart: 0, count: 1 },
      { key: `ip:${IP}:off_topic`, window: "life", windowStart: 0, count: 1 },
    ]) {
      expect(CounterValueSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test("days, salts", () => {
    expect(UtcDaySchema.safeParse("2026-10-20").success).toBe(true);
    expect(UtcDaySchema.safeParse("2026-02-29").success).toBe(false);
    expect(UtcDaySchema.safeParse("2026-1-20").success).toBe(false);
    expect(utcDayOf(Date.UTC(2026, 9, 20, 23, 59, 59, 999))).toBe("2026-10-20");
    expect(utcDayOf(Date.UTC(2026, 9, 21))).toBe("2026-10-21");
    expect(DailySaltSchema.safeParse(new Uint8Array(DAILY_SALT_BYTES)).success).toBe(true);
    expect(DailySaltSchema.safeParse(new Uint8Array(16)).success).toBe(false);
  });
});

describe("results", () => {
  test("admissions: success with counters, refusals with the documented codes", () => {
    const counters = [
      {
        key: `ip:${IP}:sessions`,
        window: "hour",
        windowStart: Date.UTC(2026, 9, 20, 15),
        count: 1,
      },
    ];
    const visitorSpend = {
      key: `ip:${IP}:spend`,
      window: "day",
      windowStart: Date.UTC(2026, 9, 20),
      count: 120_000,
    };
    expect(
      SessionAdmissionSchema.safeParse({ ok: true, value: null, budget, counters, visitorSpend })
        .success,
    ).toBe(true);
    const value = {
      conversation: { conversationId: CID, scope: "project:alpha", turns: 1 },
      history: [
        { seq: 0, role: "user", content: "q" },
        { seq: 1, role: "assistant", content: "a" },
      ],
    };
    expect(
      TurnAdmissionSchema.safeParse({ ok: true, value, budget, counters, visitorSpend }).success,
    ).toBe(true);
    expect(
      TurnAdmissionSchema.safeParse({
        ok: true,
        value: { ...value, history: [...value.history].reverse() },
        budget,
        counters,
        visitorSpend,
      }).success,
    ).toBe(false);
    expect(
      TurnAdmissionSchema.safeParse({
        ok: false,
        code: "rate_limited",
        retryAfterSeconds: 60,
        budget,
        visitorSpend,
      }).success,
    ).toBe(true);
    expect(
      TurnAdmissionSchema.safeParse({ ok: false, code: "rate_limited", budget, visitorSpend })
        .success,
    ).toBe(false);
    expect(
      TurnAdmissionSchema.safeParse({
        ok: false,
        code: "not_found",
        retryAfterSeconds: 5,
        budget,
        visitorSpend,
      }).success,
    ).toBe(false);
    expect(
      TurnAdmissionSchema.safeParse({ ok: false, code: "internal_error", budget, visitorSpend })
        .success,
    ).toBe(false);
    // Every admission, accepted or refused, carries the visitor's spend counter.
    expect(TurnAdmissionSchema.safeParse({ ok: true, value, budget, counters }).success).toBe(
      false,
    );
    expect(TurnAdmissionSchema.safeParse({ ok: false, code: "not_found", budget }).success).toBe(
      false,
    );
    expect(BudgetStateSchema.safeParse(budget).success).toBe(true);
  });

  test("the refusal codes are the ones of docs/05 §8.2, all in the API error enum", () => {
    const block = fencedBlocks(section(readDoc("05-agent-runtime.md"), "### 8.2"), "ts")[0] ?? "";
    const codes = /code: ([^;]+);/.exec(block)?.[1] ?? "";
    expect([...ADMISSION_REFUSAL_CODES]).toEqual(
      [...codes.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]),
    );
    for (const code of ADMISSION_REFUSAL_CODES) expect(ERROR_CODES).toContain(code);
  });

  test("the interface has the operations of docs/05 §8.2", () => {
    const block = fencedBlocks(section(readDoc("05-agent-runtime.md"), "### 8.2"), "ts")[0] ?? "";
    const interfaceBody = block.slice(
      block.indexOf("interface StateStore {"),
      block.indexOf("}\n"),
    );
    const documented = [...interfaceBody.matchAll(/^ {2}([a-zA-Z]+)\(/gm)].map((match) => match[1]);
    expect(documented).toEqual([
      "dailySalt",
      "createSession",
      "admitTurn",
      "finishTurn",
      "recordSpend",
      "replayDegraded",
      "recordObservation",
      "budgetState",
      "ping",
    ]);
    expectTypeOf<keyof StateStore>().toEqualTypeOf<
      | "dailySalt"
      | "createSession"
      | "admitTurn"
      | "finishTurn"
      | "recordSpend"
      | "replayDegraded"
      | "recordObservation"
      | "budgetState"
      | "ping"
    >();
    expectTypeOf<ReturnType<StateStore["admitTurn"]>>().toEqualTypeOf<
      Promise<Admission<AdmittedTurn>>
    >();
  });
});
