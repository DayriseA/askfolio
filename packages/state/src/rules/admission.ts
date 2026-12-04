// Admission decisions (docs/03 §2.1, docs/05 §8.2): what `sessions.create` and `turns.admit`
// check, in order, and what they write on success. The caller reads the documents, asks for a
// decision, and writes only what the decision says, in one transaction (a Convex mutation, or one
// synchronous section of MemoryStateStore). A refusal writes nothing but `exhausted_at`.
import {
  type AdmissionRefusal,
  type AdmissionRefusalCode,
  type AdmitTurnInput,
  type BudgetState,
  type CounterValue,
  type CounterWindow,
  type CreateSessionInput,
  fromMicroUsd,
  oneMoreUnitUsd,
  RESERVATION_RETRY_AFTER_SECONDS,
  spendReaches,
  TURN_RESERVATION_USD,
  type VisitorSpend,
} from "@askfolio/shared";
import { budgetCloses, budgetRefuses } from "./budget.js";
import { counterKeys } from "./keys.js";
import type { ConversationDoc, DailySpendDoc, SessionDoc } from "./records.js";
import { nextUtcMidnight, retryAfterSeconds, windowEndOf, windowStartOf } from "./windows.js";

/** One counter document: its key, window and window start (the Convex index fields). */
export type CounterRef = { key: string; window: CounterWindow; windowStart: number };

/** One quota: the counter document it reads and increments, its limit, and when it frees a slot. */
export type QuotaCheck = CounterRef & {
  limit: number;
  /** End of the window; for a `life` session quota, the session's expiry (docs/03 §10). */
  resetAt: number;
};

/** The current `count` of a counter document (0 when it does not exist). */
export type CountOf = (counter: CounterRef) => number;

export type AdmissionRefusalDecision = {
  ok: false;
  code: AdmissionRefusalCode;
  retryAfterSeconds?: number;
  /** Set when the visitor's spend ceiling refused (D31). */
  limit?: "visitor_daily_budget";
  /** `true` when the refusal must set `daily_spend.exhausted_at` (to `now`) for the day. */
  tripsKillSwitch: boolean;
};

function quota(
  key: string,
  window: CounterWindow,
  limit: number,
  now: number,
  lifeEnd: number,
): QuotaCheck {
  return {
    key,
    window,
    windowStart: windowStartOf(window, now),
    limit,
    resetAt: windowEndOf(window, now) ?? lifeEnd,
  };
}

/** The quota of `createSession`: session creations of the IP hash in the current UTC hour. */
export function sessionCreationQuotas(input: CreateSessionInput): QuotaCheck[] {
  const { now, ipHash, limits } = input;
  return [quota(counterKeys.ipSessions(ipHash), "hour", limits.rateSessionsPerIpPerHour, now, now)];
}

/**
 * The quotas of `admitTurn`, session quotas first, then IP quotas. A chat turn counts messages;
 * a job offer counts job offers, under its own keys. `sessionExpiresAt` bounds the `life` quotas.
 */
export function turnQuotas(input: AdmitTurnInput, sessionExpiresAt: number): QuotaCheck[] {
  const { now, ipHash, limits } = input;
  const sessionId = input.session.sessionId;
  const end = sessionExpiresAt;
  if (input.kind === "chat") {
    return [
      quota(counterKeys.sessionMessages(sessionId), "life", limits.sessionMaxMessages, now, end),
      quota(counterKeys.sessionMessages(sessionId), "hour", limits.rateSessionPerHour, now, end),
      quota(counterKeys.ipMessages(ipHash), "hour", limits.rateIpPerHour, now, end),
      quota(counterKeys.ipMessages(ipHash), "day", limits.rateIpPerDay, now, end),
    ];
  }
  return [
    quota(counterKeys.sessionJobOffers(sessionId), "life", limits.rateJobOfferPerSession, now, end),
    quota(counterKeys.ipJobOffers(ipHash), "day", limits.rateJobOfferIpPerDay, now, end),
  ];
}

/**
 * `rate_limited` when any quota is reached, with the `Retry-After` of the last one to free a
 * slot (the request cannot pass before every reached quota frees one); `null` when all pass.
 */
function quotaRefusal(
  checks: readonly QuotaCheck[],
  countOf: CountOf,
  now: number,
): AdmissionRefusalDecision | null {
  const reached = checks.filter((check) => countOf(check) >= check.limit);
  if (reached.length === 0) return null;
  const resetAt = Math.max(...reached.map((check) => check.resetAt));
  return {
    ok: false,
    code: "rate_limited",
    retryAfterSeconds: retryAfterSeconds(resetAt, now),
    tripsKillSwitch: false,
  };
}

/** The counters after the increment of every quota. */
function incremented(checks: readonly QuotaCheck[], countOf: CountOf): CounterValue[] {
  return checks.map((check) => ({
    key: check.key,
    window: check.window,
    windowStart: check.windowStart,
    count: countOf(check) + 1,
  }));
}

/**
 * The visitor's spend counter of the UTC day of `now` (D31): `ip:<hash>:spend`, window `day`,
 * `count` in micro-dollars. A visitor is the IP hash of the day (docs/06 §9).
 */
export function visitorSpendRef(ipHash: string, now: number): CounterRef {
  return {
    key: counterKeys.ipSpend(ipHash),
    window: "day",
    windowStart: windowStartOf("day", now),
  };
}

/**
 * The visitor's spend counter as an admission returns it, read with `countOf`: only when the input
 * carries a ceiling (`visitorBudgetUsd`), since the image before task 62 passes none and reads its
 * results with strict schemas (docs/05 §8.3). The callers read it with the quotas' counters.
 */
export function visitorSpendOf(
  input: { ipHash: string; now: number; visitorBudgetUsd?: number | undefined },
  countOf: CountOf,
): VisitorSpend | undefined {
  if (input.visitorBudgetUsd === undefined) return undefined;
  const ref = visitorSpendRef(input.ipHash, input.now);
  return { ...ref, count: countOf(ref) };
}

/**
 * Whether a visitor's recorded spend of the day (micro-dollars) reached their ceiling: compared by
 * `spendReaches` of `@askfolio/shared`, as the daily budget is, with no reservation (D31: the last
 * admitted turn may pass the ceiling by its own cost).
 */
export function visitorCeilingReached(spentMicroUsd: number, ceilingUsd: number): boolean {
  return spendReaches(fromMicroUsd(spentMicroUsd), 0, ceilingUsd);
}

function refuse(code: AdmissionRefusalCode): AdmissionRefusalDecision {
  return { ok: false, code, tripsKillSwitch: false };
}

/**
 * The money checks after the quotas (docs/05 §9.2, task 63; D31), each compared by `spendReaches`
 * of `@askfolio/shared` (`budget.ts`), in this order, so that what a refused visitor is told is
 * true (docs/03 §2.1):
 * 1. the day is closed (the kill switch already tripped, or a single turn alone can no longer be
 *    admitted, `total_usd + TURN_RESERVATION_USD >= budgetUsd`): `budget_exhausted` until
 *    00:00 UTC, and the refusal trips the kill switch when it has not tripped yet. A closed day is
 *    closed for everyone, whatever the visitor's own share;
 * 2. the visitor's recorded spend of the day reached their ceiling (`visitor`, given when the input
 *    carries `visitorBudgetUsd`): `rate_limited` until 00:00 UTC with the limit named, for this
 *    visitor only; the kill switch is untouched, so the day stays open for the others;
 * 3. one more turn could be admitted, and the reservations of other turns in flight make the sum
 *    reach the budget: a temporary `rate_limited` with `RESERVATION_RETRY_AFTER_SECONDS`, which
 *    leaves `exhausted_at` untouched. Once those turns finish and record their real cost, the next
 *    request is admitted while the sum stays below the budget.
 * Without a visitor, the outcome is that of the check before task 62: refused whenever
 * `total_usd + reservedUsd >= budgetUsd`, closed or temporary as before.
 */
function budgetRefusal(
  spend: DailySpendDoc | null,
  budgetUsd: number,
  reservedUsd: number,
  now: number,
  visitor: { spentMicroUsd: number; ceilingUsd: number } | null,
): AdmissionRefusalDecision | null {
  if (budgetCloses(spend, budgetUsd)) {
    return {
      ok: false,
      code: "budget_exhausted",
      retryAfterSeconds: retryAfterSeconds(nextUtcMidnight(now), now),
      tripsKillSwitch: (spend?.exhausted_at ?? null) === null,
    };
  }
  if (visitor !== null && visitorCeilingReached(visitor.spentMicroUsd, visitor.ceilingUsd)) {
    return {
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: retryAfterSeconds(nextUtcMidnight(now), now),
      limit: "visitor_daily_budget",
      tripsKillSwitch: false,
    };
  }
  if (budgetRefuses(spend, budgetUsd, reservedUsd)) {
    return {
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
      tripsKillSwitch: false,
    };
  }
  return null;
}

/** The visitor of a money check: their spend counter, read with `countOf`, and their ceiling. */
function visitorOf(
  input: { ipHash: string; now: number; visitorBudgetUsd?: number | undefined },
  countOf: CountOf,
): { spentMicroUsd: number; ceilingUsd: number } | null {
  const spend = visitorSpendOf(input, countOf);
  return spend === undefined || input.visitorBudgetUsd === undefined
    ? null
    : { spentMicroUsd: spend.count, ceilingUsd: input.visitorBudgetUsd };
}

/**
 * The reservation a session creation is checked with: the turns in flight (`reservedUsd`) and one
 * turn of its own, as the very number its first turn will be checked with
 * (`TURN_RESERVATION_USD` × (turns + 1), `oneMoreUnitUsd`). The two checks are then the same call
 * of the same comparison: a session is admitted exactly when its first turn would be. It is never
 * less than `reservedUsd`, so whatever the creation refused before task 63 it still refuses.
 */
function sessionReservedUsd(reservedUsd: number): number {
  return oneMoreUnitUsd(reservedUsd, TURN_RESERVATION_USD);
}

export type SessionCreationDecision =
  | AdmissionRefusalDecision
  | { ok: true; checks: QuotaCheck[]; counters: CounterValue[]; session: SessionDoc };

/**
 * `sessions.create`: the per-IP hourly quota, then the money checks of `budgetRefusal` (`spend`:
 * the `daily_spend` row of the UTC day of `now`; the visitor's ceiling when the input carries one,
 * since a session could serve a visitor at their ceiling no turn). A refusal writes nothing but `exhausted_at`: a budget refusal of
 * a closed day trips the kill switch as an admission does, so health reports it (docs/06 §4.2),
 * and one due to the reservations of turns in flight is a temporary `rate_limited`. The budget
 * check counts, on top of `reservedUsd` (the turns in flight, docs/05 §9.2), one turn for the new
 * session, as a turn's admission counts its own: a session is created only when its first turn
 * could be admitted now, so the three request types share the same three zones (task 63). On
 * success: insert `session`, write `counters`.
 */
export function decideSessionCreation(
  input: CreateSessionInput,
  countOf: CountOf,
  spend: DailySpendDoc | null,
): SessionCreationDecision {
  const checks = sessionCreationQuotas(input);
  const refusal =
    quotaRefusal(checks, countOf, input.now) ??
    budgetRefusal(
      spend,
      input.budgetUsd,
      sessionReservedUsd(input.reservedUsd),
      input.now,
      visitorOf(input, countOf),
    );
  if (refusal !== null) return refusal;
  return {
    ok: true,
    checks,
    counters: incremented(checks, countOf),
    session: {
      session_id: input.sessionId,
      created_at: input.now,
      expires_at: input.expiresAt,
      ip_hash: input.ipHash,
      revoked: false,
      messages: 0,
      job_offers: 0,
    },
  };
}

/** What `turns.admit` read before deciding. */
export type TurnAdmissionState = {
  /** The session record, or `null` when the token's session has none yet. */
  session: SessionDoc | null;
  /** The conversation named by `input.conversationId`, or `null` (none named, or unknown). */
  conversation: ConversationDoc | null;
  /** The `daily_spend` row of the UTC day of `now`, or `null`. */
  spend: DailySpendDoc | null;
};

export type TurnAdmissionDecision =
  | AdmissionRefusalDecision
  | {
      ok: true;
      /**
       * The record to write, else `null`: a new one when the session had none (created on first
       * use), or a placeholder completed with the token's times and the request's IP hash.
       */
      writeSession: SessionDoc | null;
      checks: QuotaCheck[];
      /** The counters to write, after the increment; the admission returns them. */
      counters: CounterValue[];
    };

/** Whether a record is a placeholder (`placeholderSession`): no real token has used it yet. */
export function isPlaceholderSession(session: SessionDoc): boolean {
  return session.ip_hash === "";
}

/** The session expiry the admission works with: the record's, else (none, placeholder) the token's. */
export function sessionExpiryOf(input: AdmitTurnInput, session: SessionDoc | null): number {
  return session === null || isPlaceholderSession(session)
    ? input.session.expiresAt
    : session.expires_at;
}

/**
 * `turns.admit`, in the order of docs/03 §2.1: session record (created on first use for a valid
 * token, a placeholder completed, refused when revoked or expired), conversation (owned by the session, same scope, fewer
 * than the maximum turns), session quotas, IP quotas, then the money checks of `budgetRefusal`
 * (closed day, the visitor's ceiling, the reservations). `countOf` reads the counters of
 * `turnQuotas(input, sessionExpiryOf(input, state.session))` and the visitor's spend counter
 * (`visitorSpendRef`).
 */
export function decideTurnAdmission(
  input: AdmitTurnInput,
  state: TurnAdmissionState,
  countOf: CountOf,
): TurnAdmissionDecision {
  const { now } = input;
  const { session, conversation } = state;
  if (session?.revoked === true) return refuse("unauthorized");
  const expiresAt = sessionExpiryOf(input, session);
  if (expiresAt <= now) return refuse("unauthorized");

  if (input.conversationId !== null) {
    if (conversation === null || conversation.session_id !== input.session.sessionId) {
      return refuse("not_found");
    }
    if (conversation.scope !== input.scope) return refuse("invalid_request");
    if (conversation.turns >= input.limits.maxTurnsPerConversation) {
      return refuse("conversation_limit");
    }
  }

  const checks = turnQuotas(input, expiresAt);
  const refusal =
    quotaRefusal(checks, countOf, now) ??
    budgetRefusal(state.spend, input.budgetUsd, input.reservedUsd, now, visitorOf(input, countOf));
  if (refusal !== null) return refusal;

  return {
    ok: true,
    writeSession:
      session === null || isPlaceholderSession(session)
        ? {
            session_id: input.session.sessionId,
            created_at: input.session.createdAt,
            expires_at: input.session.expiresAt,
            ip_hash: input.ipHash,
            revoked: false,
            messages: session?.messages ?? 0,
            job_offers: session?.job_offers ?? 0,
          }
        : null,
    checks,
    counters: incremented(checks, countOf),
  };
}

/**
 * The `Admission` refusal of a decision, with the budget state after the refusal's writes and,
 * when the input carried a ceiling, the visitor's spend counter (`visitorSpendOf`).
 */
export function admissionRefusal(
  decision: AdmissionRefusalDecision,
  budget: BudgetState,
  visitorSpend?: VisitorSpend,
): AdmissionRefusal {
  return {
    ok: false,
    code: decision.code,
    budget,
    ...(decision.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: decision.retryAfterSeconds }),
    ...(decision.limit === undefined ? {} : { limit: decision.limit }),
    ...(visitorSpend === undefined ? {} : { visitorSpend }),
  };
}
