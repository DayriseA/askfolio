// Reads and writes shared by the functions, one index lookup each. The decisions come from the
// pure rules of `src/rules/` (task 05), which MemoryStateStore applies to the same documents; this
// module only moves documents between the tables and those rules.
import {
  type BudgetState,
  type CounterValue,
  type CounterWindow,
  countedUsd,
  type Scope,
  type SpendRow,
} from "@askfolio/shared";
import {
  type AdmissionRefusalDecision,
  addSpend,
  budgetStateOf,
  type ConversationDoc,
  type CounterRef,
  type CountOf,
  counterIdentity,
  type DailySpendDoc,
  placeholderSession,
  type SessionDoc,
  sessionFieldOfCounter,
} from "../../src/rules/index.js";
import type { Doc } from "../_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";

type Reader = QueryCtx["db"];
type Writer = MutationCtx["db"];

export function sessionDoc(db: Reader, sessionId: string): Promise<Doc<"sessions"> | null> {
  return db
    .query("sessions")
    .withIndex("by_session_id", (q) => q.eq("session_id", sessionId))
    .unique();
}

export function conversationDoc(
  db: Reader,
  conversationId: string,
): Promise<Doc<"conversations"> | null> {
  return db
    .query("conversations")
    .withIndex("by_conversation_id", (q) => q.eq("conversation_id", conversationId))
    .unique();
}

export function dailySpendDoc(db: Reader, day: string): Promise<Doc<"daily_spend"> | null> {
  return db
    .query("daily_spend")
    .withIndex("by_day", (q) => q.eq("day", day))
    .unique();
}

export function counterDoc(
  db: Reader,
  key: string,
  window: CounterWindow,
  windowStart: number,
): Promise<Doc<"rate_counters"> | null> {
  return db
    .query("rate_counters")
    .withIndex("by_key_window", (q) =>
      q.eq("key", key).eq("window", window).eq("window_start", windowStart),
    )
    .unique();
}

/** A session document as the rules see it (no system fields). */
export function toSession(doc: Doc<"sessions">): SessionDoc {
  const { _id, _creationTime, ...session } = doc;
  return session;
}

/** A conversation document as the rules see it; `scope` was a valid scope when it was written. */
export function toConversation(doc: Doc<"conversations">): ConversationDoc {
  const { _id, _creationTime, ...conversation } = doc;
  return { ...conversation, scope: conversation.scope as Scope };
}

export function toDailySpend(doc: Doc<"daily_spend"> | null): DailySpendDoc | null {
  if (doc === null) return null;
  const { _id, _creationTime, ...spend } = doc;
  return spend;
}

/** The `BudgetState` of `day`. */
export async function budgetOf(db: Reader, day: string): Promise<BudgetState> {
  return budgetStateOf(day, toDailySpend(await dailySpendDoc(db, day)));
}

/** The current counts of `checks`, read once, as the synchronous `CountOf` the rules take. */
export async function readCounts(db: Reader, checks: readonly CounterRef[]): Promise<CountOf> {
  const counts = new Map<string, number>();
  for (const check of checks) {
    const doc = await counterDoc(db, check.key, check.window, check.windowStart);
    counts.set(counterIdentity(check.key, check.window, check.windowStart), doc?.count ?? 0);
  }
  return (check) => counts.get(counterIdentity(check.key, check.window, check.windowStart)) ?? 0;
}

/** Writes counters (count as given) and the `sessions` fields that mirror `life` counters. */
export async function writeCounters(db: Writer, counters: readonly CounterValue[]): Promise<void> {
  for (const counter of counters) {
    const doc = await counterDoc(db, counter.key, counter.window, counter.windowStart);
    if (doc === null) {
      await db.insert("rate_counters", {
        key: counter.key,
        window: counter.window,
        window_start: counter.windowStart,
        count: counter.count,
      });
    } else {
      await db.patch(doc._id, { count: counter.count });
    }
    const mirror = sessionFieldOfCounter(counter.key, counter.window);
    const session = mirror === null ? null : await sessionDoc(db, mirror.sessionId);
    if (mirror !== null && session !== null) {
      await db.patch(session._id, { [mirror.field]: counter.count });
    }
  }
}

/** The session record, or a new placeholder record (`placeholderSession`, S60). */
export async function ensureSession(
  db: Writer,
  sessionId: string,
  now: number,
): Promise<Doc<"sessions">> {
  const existing = await sessionDoc(db, sessionId);
  if (existing !== null) return existing;
  const id = await db.insert("sessions", placeholderSession(sessionId, now));
  const inserted = await db.get(id);
  if (inserted === null) throw new Error("inserted session not found");
  return inserted;
}

/** Inserts ledger rows and adds each one's cost to the `daily_spend` of its day. */
export async function insertSpend(db: Writer, rows: readonly SpendRow[]): Promise<void> {
  for (const row of rows) {
    await db.insert("spend_ledger", { ...row });
    const doc = await dailySpendDoc(db, row.day);
    const next = addSpend(row.day, toDailySpend(doc), countedUsd(row));
    if (doc === null) await db.insert("daily_spend", next);
    else await db.patch(doc._id, { total_usd: next.total_usd });
  }
}

/** Sets `exhausted_at` when the refusal trips the kill switch; the day's budget state after it. */
export async function tripKillSwitch(
  db: Writer,
  decision: AdmissionRefusalDecision,
  day: string,
  now: number,
): Promise<BudgetState> {
  const doc = await dailySpendDoc(db, day);
  if (!decision.tripsKillSwitch) return budgetStateOf(day, toDailySpend(doc));
  const spend: DailySpendDoc = { day, total_usd: doc?.total_usd ?? 0, exhausted_at: now };
  if (doc === null) await db.insert("daily_spend", spend);
  else await db.patch(doc._id, { exhausted_at: now });
  return budgetStateOf(day, spend);
}
