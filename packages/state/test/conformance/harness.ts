// The conformance harness: what an implementation provides to run the suite, and the fixtures the
// scenarios share. The suite talks to the store through the `StateStore` interface only; the
// harness adds the two things the interface does not offer: running the retention at a given time
// (the memory store's `runRetention`; Convex: the internal retention mutation under a
// fake system time) and reading every table, to check that a call wrote exactly what it should.
//
// A second implementation (ConvexStateStore over convex-test) must:
// - in `tables()`, strip the system fields `_id` and `_creationTime` from every document, except
//   `_id` on `question_log`, and convert `v.bytes()` values (ArrayBuffer) to `Uint8Array`;
// - validate every input against the Zod schemas of `@askfolio/shared` on the client side, so each
//   `invalid_argument` scenario fails with a `StateFunctionError` of that reason (a `v` validator
//   is looser than the refinements of the schemas);
// - in `runRetention(now)`, run the retention under a fake system time set to `now` and drain the
//   scheduler until its rescheduled batches are done.
// The race scenario (two admissions on the last quota slot) proves atomicity only for a store that
// can interleave calls; on a store that serialises them, as convex-test does, it passes trivially,
// and atomicity rests on the Convex transaction model (one mutation per operation).
import {
  type AdmitTurnInput,
  type CounterValue,
  type CreateSessionInput,
  type FinishTurnInput,
  type IpHash,
  IpHashSchema,
  type QuestionLogRow,
  type Scope,
  type SpendRow,
  type StateLimits,
  type StateStore,
  utcDayOf,
} from "@askfolio/shared";
import { expect } from "vitest";
import { StateFunctionError, type StateFunctionReason } from "../../src/errors.js";
import type { StateTables } from "../../src/rules/records.js";

export type ConformanceHarness = {
  store: StateStore;
  /**
   * Runs every retention rule of docs/05 §8.4 at `now`, with the default
   * `ASKFOLIO_LOG_RETENTION_DAYS` (30), until nothing is left to delete.
   */
  runRetention(now: number): Promise<void>;
  /** Every table, in the shapes of docs/05 §8.1 (question-log rows with their id as `_id`). */
  tables(): Promise<StateTables>;
};

/** Builds a fresh, empty store for every test. */
export type MakeHarness = () => ConformanceHarness | Promise<ConformanceHarness>;

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const SECOND = 1000;

/** The suite's clock: every operation receives `now` from it, as from the service's clock. */
export class FakeClock {
  now: number;

  constructor(start: number) {
    this.now = start;
  }

  advance(ms: number): number {
    this.now += ms;
    return this.now;
  }

  set(at: number): number {
    this.now = at;
    return this.now;
  }

  get day(): string {
    return utcDayOf(this.now);
  }
}

/** 2026-10-20T15:12:00Z, inside an hour and a day: windows have time left. */
export const T0 = Date.UTC(2026, 9, 20, 15, 12, 0);
/** The start of the hour and of the day of T0. */
export const T0_HOUR = Date.UTC(2026, 9, 20, 15, 0, 0);
export const T0_DAY = Date.UTC(2026, 9, 20, 0, 0, 0);

export function ipHash(n: number): IpHash {
  return IpHashSchema.parse(n.toString(16).padStart(32, "0"));
}

export function sessionId(n: number): string {
  return `s${String(n).padStart(21, "0")}`;
}

export function conversationId(n: number): string {
  return `c_${String(n).padStart(22, "0")}`;
}

/** Limits far above what a scenario reaches, unless it overrides one. */
export const GENEROUS: StateLimits = {
  rateSessionsPerIpPerHour: 1000,
  maxTurnsPerConversation: 1000,
  sessionMaxMessages: 1000,
  rateSessionPerHour: 1000,
  rateIpPerHour: 1000,
  rateIpPerDay: 1000,
  rateJobOfferPerSession: 1000,
  rateJobOfferIpPerDay: 1000,
  maxOffTopicPerSession: 1000,
};

export const BUDGET = 2;

/** A visitor's ceiling far above what a scenario spends, unless it passes its own. */
export const GENEROUS_VISITOR_BUDGET_USD = 1000;

export function createSessionInput(options: {
  now: number;
  session?: number;
  ip?: number;
  ttl?: number;
  limits?: Partial<StateLimits>;
  budgetUsd?: number;
  reservedUsd?: number;
  /** The visitor's ceiling (D9); default `GENEROUS_VISITOR_BUDGET_USD`. */
  visitorBudgetUsd?: number;
}): CreateSessionInput {
  const limits = { ...GENEROUS, ...options.limits };
  return {
    now: options.now,
    sessionId: sessionId(options.session ?? 1),
    ipHash: ipHash(options.ip ?? 1),
    expiresAt: options.now + (options.ttl ?? 2 * HOUR),
    limits: { rateSessionsPerIpPerHour: limits.rateSessionsPerIpPerHour },
    budgetUsd: options.budgetUsd ?? BUDGET,
    reservedUsd: options.reservedUsd ?? 0,
    visitorBudgetUsd: options.visitorBudgetUsd ?? GENEROUS_VISITOR_BUDGET_USD,
  };
}

export function admitInput(options: {
  now: number;
  session?: number;
  /** Token `iat` and `exp`, in milliseconds; defaults: one second before `now`, two hours after. */
  createdAt?: number;
  expiresAt?: number;
  ip?: number;
  kind?: "chat" | "job_offer";
  conversation?: number | null;
  scope?: Scope;
  limits?: Partial<StateLimits>;
  budgetUsd?: number;
  reservedUsd?: number;
  /** The visitor's ceiling (D9); default `GENEROUS_VISITOR_BUDGET_USD`. */
  visitorBudgetUsd?: number;
}): AdmitTurnInput {
  const limits = { ...GENEROUS, ...options.limits };
  const conversation = options.conversation ?? null;
  return {
    now: options.now,
    kind: options.kind ?? "chat",
    session: {
      sessionId: sessionId(options.session ?? 1),
      createdAt: options.createdAt ?? options.now - SECOND,
      expiresAt: options.expiresAt ?? options.now + 2 * HOUR,
    },
    ipHash: ipHash(options.ip ?? 1),
    conversationId: conversation === null ? null : conversationId(conversation),
    scope: options.scope ?? "all",
    limits: {
      maxTurnsPerConversation: limits.maxTurnsPerConversation,
      sessionMaxMessages: limits.sessionMaxMessages,
      rateSessionPerHour: limits.rateSessionPerHour,
      rateIpPerHour: limits.rateIpPerHour,
      rateIpPerDay: limits.rateIpPerDay,
      rateJobOfferPerSession: limits.rateJobOfferPerSession,
      rateJobOfferIpPerDay: limits.rateJobOfferIpPerDay,
    },
    budgetUsd: options.budgetUsd ?? BUDGET,
    reservedUsd: options.reservedUsd ?? 0,
    visitorBudgetUsd: options.visitorBudgetUsd ?? GENEROUS_VISITOR_BUDGET_USD,
  };
}

/** The visitor's spend counter of `ip` (D9) for the day starting at `windowStart`. */
export function spendCounter(ip: number, windowStart: number, count: number): CounterValue {
  return { key: `ip:${ipHash(ip)}:spend`, window: "day", windowStart, count };
}

export function spendRow(at: number, costUsd: number, overrides: Partial<SpendRow> = {}): SpendRow {
  return {
    at,
    day: utcDayOf(at),
    kind: "agent",
    request_id: "req-1",
    model: "test/model",
    input_tokens: 1200,
    cache_read_tokens: 1000,
    cache_write_tokens: 0,
    output_tokens: 80,
    cost_usd: costUsd,
    cost_source: "provider",
    ...overrides,
  };
}

export function questionLogRow(
  at: number,
  overrides: Partial<QuestionLogRow> = {},
): QuestionLogRow {
  return {
    at,
    day: utcDayOf(at),
    ip_hash: ipHash(1),
    kind: "chat",
    scope: "all",
    question: "What did Jane build?",
    answer_chars: 420,
    steps: 2,
    tool_calls: 3,
    touched_private: false,
    judge_verdict: "not_applied",
    judge_probability: null,
    rewrites: 0,
    precheck_flags: null,
    finish: "ok",
    cost_usd: 0.001,
    latency_ms: 2100,
    model: "test/model",
    system_prompt_version: "system-v7",
    rubric_version: "rubric-v4",
    snapshot_version: "20261020T151200Z",
    ...overrides,
  };
}

export function finishInput(options: {
  now: number;
  session?: number;
  conversation?: number | null;
  scope?: Scope;
  kind?: "chat" | "job_offer";
  /** The two messages of a saved turn; absent: the turn is not saved. */
  messages?: { user: string; assistant: string };
  spend?: SpendRow[];
  questionLog?: Partial<QuestionLogRow>;
  offTopic?: boolean;
  maxOffTopicPerSession?: number;
}): FinishTurnInput {
  const kind = options.kind ?? "chat";
  const scope = options.scope ?? "all";
  const offTopic = options.offTopic ?? false;
  const conversation = options.conversation ?? null;
  return {
    now: options.now,
    kind,
    sessionId: sessionId(options.session ?? 1),
    conversationId: conversation === null ? null : conversationId(conversation),
    scope,
    saved: options.messages !== undefined,
    messages: options.messages ?? null,
    spend: options.spend ?? [],
    questionLog: questionLogRow(options.now, {
      kind,
      scope,
      question: kind === "chat" ? (options.messages?.user ?? "What did Jane build?") : null,
      finish: offTopic ? "off_topic" : "ok",
      ...options.questionLog,
    }),
    offTopic,
    limits: {
      maxOffTopicPerSession: options.maxOffTopicPerSession ?? GENEROUS.maxOffTopicPerSession,
    },
  };
}

/** Asserts that `promise` rejects with a `StateFunctionError` of `reason`. */
export async function expectFunctionError(
  promise: Promise<unknown>,
  reason: StateFunctionReason,
): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(StateFunctionError);
  expect((error as StateFunctionError).reason).toBe(reason);
}

/** Lone surrogates, as a JSON body can carry them (`"\uD800"`), and the character that replaces one. */
export const LONE_HIGH = "\uD800";
export const LONE_LOW = "\uDFFF";
export const REPLACEMENT = "�";

/** The tables sorted, so two reads compare whatever the store's iteration order. */
export function sorted(tables: StateTables): StateTables {
  const by =
    <T>(key: (doc: T) => string) =>
    (a: T, b: T) =>
      key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
  return {
    daily_salts: [...tables.daily_salts].sort(by((doc) => doc.day)),
    sessions: [...tables.sessions].sort(by((doc) => doc.session_id)),
    conversations: [...tables.conversations].sort(by((doc) => doc.conversation_id)),
    conversation_messages: [...tables.conversation_messages].sort(
      by((doc) => `${doc.conversation_id}|${String(doc.seq).padStart(6, "0")}`),
    ),
    rate_counters: [...tables.rate_counters].sort(
      by((doc) => `${doc.key}|${doc.window}|${String(doc.window_start).padStart(16, "0")}`),
    ),
    spend_ledger: [...tables.spend_ledger].sort(
      by((doc) => `${String(doc.at).padStart(16, "0")}|${doc.request_id}|${doc.kind}`),
    ),
    daily_spend: [...tables.daily_spend].sort(by((doc) => doc.day)),
    question_log: [...tables.question_log].sort(
      by((doc) => `${String(doc.at).padStart(16, "0")}|${doc._id}`),
    ),
  };
}

/** Reads the tables, sorted. */
export async function read(harness: ConformanceHarness): Promise<StateTables> {
  return sorted(await harness.tables());
}

/** The error `promise` rejects with, or `"resolved"` when it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "resolved",
    (error: unknown) => error,
  );
}
