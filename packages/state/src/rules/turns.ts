// End-of-turn and replay rules (docs/05 §8.1, §8.2 `turns.finish`, `spend.replayDegraded`, §8.5).
// Pure: also used by the Convex functions (task 06).
import { countedUsd, LIMIT_SPECS, type SpendRow, spendMicroUsd } from "@askfolio/shared";
import { type CounterRef, visitorSpendRef } from "./admission.js";
import { counterKeys } from "./keys.js";
import type { ConversationDoc, SessionDoc } from "./records.js";

/** `seq` of the two messages of a turn appended to a conversation holding `turns` turns. */
export function messageSeqs(turns: number): { user: number; assistant: number } {
  return { user: 2 * turns, assistant: 2 * turns + 1 };
}

/**
 * Whether a turn does not belong to an existing conversation it names: another session, or
 * another scope. Admission refuses both, so this is a caller bug, refused saved or not.
 */
export function conversationMismatch(
  conversation: ConversationDoc,
  sessionId: string,
  scope: string,
): boolean {
  return conversation.session_id !== sessionId || conversation.scope !== scope;
}

/** The counter an off-topic answer increments: `session:<id>:off_topic`, `life`. */
export function offTopicCounter(sessionId: string): {
  key: string;
  window: "life";
  windowStart: 0;
} {
  return { key: counterKeys.sessionOffTopic(sessionId), window: "life", windowStart: 0 };
}

/**
 * Whether the off-topic count after the increment revokes the session: when it reaches
 * `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION`, so the answer that reaches it is delivered and the next
 * request is `401` (S23).
 */
export function offTopicRevokes(countAfter: number, maxOffTopicPerSession: number): boolean {
  return countAfter >= maxOffTopicPerSession;
}

/**
 * What a turn's ledger rows add to its visitor's spend counters (D31): for each UTC day of the
 * rows (a turn may cross midnight), that day's counter of `ipHash` and the rows' cost in
 * micro-dollars, summed then rounded up once (`spendMicroUsd`, against the visitor). Days whose
 * rows cost nothing are left out. `turns.finish` adds them in the same transaction as the ledger
 * rows and the daily total.
 */
export function visitorSpendIncrements(
  ipHash: string,
  rows: readonly SpendRow[],
): { ref: CounterRef; microUsd: number }[] {
  const byDay = new Map<number, { ref: CounterRef; usd: number }>();
  for (const row of rows) {
    const ref = visitorSpendRef(ipHash, row.at);
    const entry = byDay.get(ref.windowStart) ?? { ref, usd: 0 };
    entry.usd += countedUsd(row);
    byDay.set(ref.windowStart, entry);
  }
  return [...byDay.values()]
    .map(({ ref, usd }) => ({ ref, microUsd: spendMicroUsd(usd) }))
    .filter((increment) => increment.microUsd > 0);
}

/** `count = max(stored, replayed)`: a replay never lowers a counter (docs/05 §8.5). */
export function raisedCount(stored: number | null, replayed: number): number {
  return Math.max(stored ?? 0, replayed);
}

/** Lifetime of a placeholder session record: the longest session TTL (docs/10 §2.1). */
export const PLACEHOLDER_SESSION_TTL_MS = LIMIT_SPECS.ASKFOLIO_SESSION_TTL_SECONDS.max * 1000;

/**
 * A session record for a session the store has no record of, when a replay (or a degraded seed)
 * revokes it or raises one of its `session:<id>:*` counters: a later first use then finds a
 * record (revoked, or with its counts), and the retention purges it with its counters once it
 * has expired, since every token of that session expires within the longest TTL.
 */
export function placeholderSession(sessionId: string, now: number): SessionDoc {
  return {
    session_id: sessionId,
    created_at: now,
    expires_at: now + PLACEHOLDER_SESSION_TTL_MS,
    ip_hash: "",
    revoked: false,
    messages: 0,
    job_offers: 0,
  };
}
