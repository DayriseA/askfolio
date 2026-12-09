// `v` validators of the state store (docs/05 §8.1, §8.2): the table fields, the arguments of the
// functions and their results. They mirror the Zod schemas of `@askfolio/shared` field for field
// (checked by test/convex/validators.test.ts); the schemas' refinements (patterns, ranges, the
// consistency rules of `FinishTurnInput`) are checked by the functions themselves, with the same
// schemas (lib/parse.ts). Every enumeration is a union of literals, built from the constants of
// `@askfolio/shared`, so Convex rejects any other value.
import {
  COST_SOURCES,
  COUNTER_WINDOWS,
  JUDGE_VERDICTS,
  SPEND_KINDS,
  TURN_FINISHES,
  TURN_KINDS,
} from "@askfolio/shared";
import { type Validator, type VLiteral, type VUnion, v } from "convex/values";

/** A required validator. */
type Required = Validator<unknown, "required", string>;

/** A union of the literal `values` (at least two). */
function literals<T extends string>(
  values: readonly [T, T, ...T[]],
): VUnion<T, [VLiteral<T>, VLiteral<T>, ...VLiteral<T>[]], "required", never> {
  const [first, second, ...rest] = values;
  return v.union(v.literal(first), v.literal(second), ...rest.map((value) => v.literal(value)));
}

const nullable = <T extends Required>(validator: T) => v.union(validator, v.null());

// Enumerations

export const counterWindow = literals(COUNTER_WINDOWS);
export const spendKind = literals(SPEND_KINDS);
export const costSource = literals(COST_SOURCES);
export const turnKind = literals(TURN_KINDS);
export const judgeVerdict = literals(JUDGE_VERDICTS);
export const turnFinish = literals(TURN_FINISHES);
export const messageRole = v.union(v.literal("user"), v.literal("assistant"));
export const observedVerdict = v.union(v.literal("observed_pass"), v.literal("observed_flag"));

// Table fields (docs/05 §8.1), in the order of the document

export const dailySaltFields = {
  day: v.string(),
  salt: v.bytes(),
};

export const sessionFields = {
  session_id: v.string(),
  created_at: v.number(),
  expires_at: v.number(),
  ip_hash: v.string(),
  revoked: v.boolean(),
  messages: v.number(),
  job_offers: v.number(),
};

export const conversationFields = {
  conversation_id: v.string(),
  session_id: v.string(),
  scope: v.string(),
  created_at: v.number(),
  updated_at: v.number(),
  turns: v.number(),
};

export const conversationMessageFields = {
  conversation_id: v.string(),
  seq: v.number(),
  role: messageRole,
  content: v.string(),
  created_at: v.number(),
};

export const rateCounterFields = {
  key: v.string(),
  window: counterWindow,
  window_start: v.number(),
  count: v.number(),
};

export const spendRowFields = {
  at: v.number(),
  day: v.string(),
  kind: spendKind,
  request_id: v.string(),
  model: v.string(),
  input_tokens: v.number(),
  cache_read_tokens: v.number(),
  cache_write_tokens: v.number(),
  output_tokens: v.number(),
  cost_usd: v.number(),
  cost_source: costSource,
  // Additive (docs/05 §8.3, D34): absent counts the whole cost (`countedUsd`).
  budget_weight: v.optional(v.number()),
};

export const dailySpendFields = {
  day: v.string(),
  total_usd: v.number(),
  exhausted_at: nullable(v.number()),
};

export const questionLogFields = {
  at: v.number(),
  day: v.string(),
  ip_hash: v.string(),
  kind: turnKind,
  scope: v.string(),
  question: nullable(v.string()),
  answer_chars: v.number(),
  steps: v.number(),
  tool_calls: v.number(),
  touched_private: v.boolean(),
  judge_verdict: judgeVerdict,
  judge_probability: nullable(v.number()),
  rewrites: v.number(),
  precheck_flags: nullable(v.string()),
  finish: turnFinish,
  cost_usd: v.number(),
  latency_ms: v.number(),
  model: v.string(),
  system_prompt_version: v.string(),
  rubric_version: v.string(),
  snapshot_version: v.string(),
  // Additive (docs/05 §8.3): job-offer rows only (S20).
  job_offer_prompt_version: v.optional(v.string()),
};

// Function arguments (camelCase, as the `StateStore` inputs of `@askfolio/shared`)

const spendRow = v.object(spendRowFields);

export const counterValue = v.object({
  key: v.string(),
  window: counterWindow,
  windowStart: v.number(),
  count: v.number(),
});

export const dailySaltArgs = { day: v.string(), candidate: v.bytes() };

export const createSessionArgs = {
  now: v.number(),
  sessionId: v.string(),
  ipHash: v.string(),
  expiresAt: v.number(),
  limits: v.object({ rateSessionsPerIpPerHour: v.number() }),
  budgetUsd: v.number(),
  reservedUsd: v.number(),
  // Additive (docs/05 §8.3, D31): the image before task 62 does not pass it.
  visitorBudgetUsd: v.optional(v.number()),
};

export const admitTurnArgs = {
  now: v.number(),
  kind: turnKind,
  session: v.object({ sessionId: v.string(), createdAt: v.number(), expiresAt: v.number() }),
  ipHash: v.string(),
  conversationId: nullable(v.string()),
  scope: v.string(),
  limits: v.object({
    maxTurnsPerConversation: v.number(),
    sessionMaxMessages: v.number(),
    rateSessionPerHour: v.number(),
    rateIpPerHour: v.number(),
    rateIpPerDay: v.number(),
    rateJobOfferPerSession: v.number(),
    rateJobOfferIpPerDay: v.number(),
  }),
  budgetUsd: v.number(),
  reservedUsd: v.number(),
  // Additive (docs/05 §8.3, D31): the image before task 62 does not pass it.
  visitorBudgetUsd: v.optional(v.number()),
};

export const finishTurnArgs = {
  now: v.number(),
  kind: turnKind,
  sessionId: v.string(),
  conversationId: nullable(v.string()),
  scope: v.string(),
  saved: v.boolean(),
  messages: nullable(v.object({ user: v.string(), assistant: v.string() })),
  spend: v.array(spendRow),
  questionLog: v.object(questionLogFields),
  offTopic: v.boolean(),
  limits: v.object({ maxOffTopicPerSession: v.number() }),
};

export const recordSpendArgs = { now: v.number(), rows: v.array(spendRow) };

export const replayDegradedArgs = {
  now: v.number(),
  spend: v.array(spendRow),
  counters: v.array(counterValue),
  revokedSessions: v.array(v.string()),
};

export const observationArgs = {
  questionLogId: v.string(),
  verdict: observedVerdict,
  probability: v.number(),
};

export const budgetStateArgs = { day: v.string() };

export const exportPageArgs = { cursor: nullable(v.string()) };

// Results

export const budgetState = v.object({
  day: v.string(),
  totalUsd: v.number(),
  exhausted: v.boolean(),
});

const admissionRefusal = v.object({
  ok: v.literal(false),
  budget: budgetState,
  retryAfterSeconds: v.optional(v.number()),
  code: v.union(
    v.literal("unauthorized"),
    v.literal("invalid_request"),
    v.literal("not_found"),
    v.literal("conversation_limit"),
    v.literal("rate_limited"),
    v.literal("budget_exhausted"),
  ),
  // Additive (D31): returned only to a caller that passed `visitorBudgetUsd`.
  limit: v.optional(v.literal("visitor_daily_budget")),
  visitorSpend: v.optional(counterValue),
});

/** `Admission<T>` (docs/05 §8.2) whose value, on success, matches `value`. */
export function admission<T extends Required>(value: T) {
  return v.union(
    v.object({
      ok: v.literal(true),
      value,
      budget: budgetState,
      counters: v.array(counterValue),
      // Additive (D31): returned only to a caller that passed `visitorBudgetUsd`.
      visitorSpend: v.optional(counterValue),
    }),
    admissionRefusal,
  );
}

export const admittedTurn = v.object({
  conversation: nullable(
    v.object({ conversationId: v.string(), scope: v.string(), turns: v.number() }),
  ),
  history: v.array(v.object({ seq: v.number(), role: messageRole, content: v.string() })),
});

export const finishTurnResult = v.object({
  budget: budgetState,
  questionLogId: nullable(v.string()),
  // Additive (D31): the image before task 62 reads this result without strictness.
  visitorSpend: v.optional(counterValue),
});

export const exportPageResult = v.object({
  rows: v.array(v.object(questionLogFields)),
  cursor: v.string(),
  isDone: v.boolean(),
});
