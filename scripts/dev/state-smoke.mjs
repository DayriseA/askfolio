#!/usr/bin/env node
// Live smoke test of the Convex state store: runs, through ConvexStateStore over the
// HTTP caller, `ping`, `dailySalt`, `createSession`, `admitTurn`, `finishTurn` (one saved turn and
// one question-log row whose question is `state-smoke`), `budgetState`, one page of
// `question_log.exportPage`, and one call with a wrong secret that must fail with
// `state_unauthorized`. Reads ASKFOLIO_STATE_URL and ASKFOLIO_STATE_SECRET through
// `parseCliConfig(env, "log export")`. Prints one line per step, never a secret or an argument.
// Needs `pnpm build` first (it imports the built @askfolio/shared and @askfolio/state).
//
//   ASKFOLIO_STATE_URL=<development deployment URL> ASKFOLIO_STATE_SECRET=<its secret> \
//     node scripts/dev/state-smoke.mjs
//
// Only for a development deployment: its rows stay until the retention removes them (30 days
// for the question log). Exits 0 when every step passes, 2 on a configuration error, 1 otherwise.

import { randomBytes } from "node:crypto";
import {
  DAILY_SALT_BYTES,
  formatConfigError,
  LIMIT_SPECS,
  parseCliConfig,
  RedactedString,
  utcDayOf,
} from "@askfolio/shared";
import {
  ConvexStateStore,
  createHttpCaller,
  isStateUnavailableError,
  QUESTION_LOG_COLUMNS,
} from "@askfolio/state";

const config = parseCliConfig(process.env, "log export");
if (!config.ok) {
  for (const error of config.errors) console.error(formatConfigError(error));
  process.exit(2);
}
const { stateUrl, stateSecret } = config.config;
const caller = createHttpCaller({
  url: stateUrl,
  timeoutMs: LIMIT_SPECS.ASKFOLIO_STATE_TIMEOUT_MS.default,
});
const store = new ConvexStateStore({ caller, secret: stateSecret });

const limit = (name) => LIMIT_SPECS[name].default;
const base64url = (bytes) => randomBytes(bytes).toString("base64url");

/** Describes a failure by its class and reason only (never a message: it may quote arguments). */
function describe(error) {
  const reason = typeof error?.reason === "string" ? ` (${error.reason})` : "";
  return `${error?.name ?? typeof error}${reason}`;
}

let failed = false;
async function step(name, run) {
  try {
    const detail = await run();
    console.log(`${name}: ok${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    failed = true;
    console.log(`${name}: FAILED ${describe(error)}`);
  }
}

const now = Date.now();
const day = utcDayOf(now);
const sessionId = base64url(16);
const conversationId = `c_${base64url(16)}`;
const ipHash = randomBytes(16).toString("hex");
const snapshotVersion = `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
const tokenSession = { sessionId, createdAt: now, expiresAt: now + 3_600_000 };
let questionLogId = null;

await step("ping", () => store.ping());

await step("dailySalt", async () => {
  const salt = await store.dailySalt(day, new Uint8Array(randomBytes(DAILY_SALT_BYTES)));
  if (salt.length !== DAILY_SALT_BYTES) throw new Error("salt length");
  return `${salt.length} bytes`;
});

await step("createSession", async () => {
  const result = await store.createSession({
    now,
    sessionId,
    ipHash,
    expiresAt: tokenSession.expiresAt,
    limits: { rateSessionsPerIpPerHour: limit("ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR") },
    budgetUsd: limit("ASKFOLIO_DAILY_BUDGET_USD"),
    visitorBudgetUsd: limit("ASKFOLIO_VISITOR_DAILY_BUDGET_USD"),
    reservedUsd: 0,
  });
  if (!result.ok)
    throw Object.assign(new Error("refused"), { name: "Refused", reason: result.code });
  return `${result.counters.length} counter`;
});

await step("admitTurn", async () => {
  const result = await store.admitTurn({
    now: now + 1,
    kind: "chat",
    session: tokenSession,
    ipHash,
    conversationId: null,
    scope: "all",
    limits: {
      maxTurnsPerConversation: limit("ASKFOLIO_MAX_TURNS_PER_CONVERSATION"),
      sessionMaxMessages: limit("ASKFOLIO_SESSION_MAX_MESSAGES"),
      rateSessionPerHour: limit("ASKFOLIO_RATE_SESSION_PER_HOUR"),
      rateIpPerHour: limit("ASKFOLIO_RATE_IP_PER_HOUR"),
      rateIpPerDay: limit("ASKFOLIO_RATE_IP_PER_DAY"),
      rateJobOfferPerSession: limit("ASKFOLIO_RATE_JOB_OFFER_PER_SESSION"),
      rateJobOfferIpPerDay: limit("ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY"),
    },
    budgetUsd: limit("ASKFOLIO_DAILY_BUDGET_USD"),
    visitorBudgetUsd: limit("ASKFOLIO_VISITOR_DAILY_BUDGET_USD"),
    reservedUsd: 0.05,
  });
  if (!result.ok)
    throw Object.assign(new Error("refused"), { name: "Refused", reason: result.code });
  return `${result.counters.length} counters`;
});

await step("finishTurn", async () => {
  const at = now + 2;
  const result = await store.finishTurn({
    now: at,
    kind: "chat",
    sessionId,
    conversationId,
    scope: "all",
    saved: true,
    messages: { user: "state-smoke", assistant: "state-smoke answer" },
    spend: [],
    questionLog: {
      at,
      day: utcDayOf(at),
      ip_hash: ipHash,
      kind: "chat",
      scope: "all",
      question: "state-smoke",
      answer_chars: 18,
      steps: 0,
      tool_calls: 0,
      touched_private: false,
      judge_verdict: "not_applied",
      judge_probability: null,
      rewrites: 0,
      precheck_flags: null,
      finish: "ok",
      cost_usd: 0,
      latency_ms: 0,
      model: "state-smoke",
      system_prompt_version: "state-smoke",
      rubric_version: "state-smoke",
      snapshot_version: snapshotVersion,
    },
    offTopic: false,
    limits: { maxOffTopicPerSession: limit("ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION") },
  });
  questionLogId = result.questionLogId;
  if (questionLogId === null) throw new Error("no question-log row");
  return "question-log row written";
});

await step("budgetState", async () => {
  const budget = await store.budgetState(day);
  return `exhausted=${budget.exhausted}`;
});

await step("question_log.exportPage", async () => {
  const page = await store.exportQuestionLogPage(null);
  const row = page.rows[0];
  const columns = row === undefined ? [] : Object.keys(row);
  // Every column; the optional `job_offer_prompt_version` only on job-offer rows.
  const expected = QUESTION_LOG_COLUMNS.filter(
    (column) => column !== "job_offer_prompt_version" || row?.kind === "job_offer",
  );
  if (row !== undefined && columns.length !== expected.length) {
    throw new Error("columns");
  }
  return `${page.rows.length} rows on the first page`;
});

await step("wrong secret", async () => {
  const wrong = new ConvexStateStore({
    caller,
    secret: new RedactedString(`wrong-${base64url(32)}`),
  });
  try {
    await wrong.ping();
  } catch (error) {
    if (isStateUnavailableError(error) && error.reason === "unauthorized") {
      return "state_unauthorized";
    }
    throw error;
  }
  throw Object.assign(new Error("accepted"), { name: "WrongSecretAccepted" });
});

process.exit(failed ? 1 : 0);
