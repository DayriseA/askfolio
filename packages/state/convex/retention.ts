// The retention job (docs/05 §8.4): internal, run by the hourly cron (crons.ts) at the server
// time, the only place where Convex functions read the clock. One run deletes at most
// `RETENTION_BATCH_SIZE` (500) documents, then reschedules itself with
// `ctx.scheduler.runAfter(0, …)` until nothing is left. The cut-offs and the predicates are the
// rules of `src/rules/retention.ts` that MemoryStateStore applies: every age rule deletes what is
// strictly older than its threshold, and a conversation also goes once its session has expired
// (`sessionExpiresAt <= now`) or is gone.
//
// Order of a run: question log; sessions purged with their `session:<id>:*` counters; idle
// conversations; expired counters; past salts; old ledger rows and daily totals; then a sweep of
// the remaining conversations for those whose session has expired or has no record, one page per
// run, its cursor carried by the rescheduled run.
import { RETENTION_BATCH_SIZE } from "@askfolio/shared";
import { v } from "convex/values";
import {
  conversationExpired,
  counterExpired,
  dailySpendExpired,
  ledgerExpired,
  questionLogExpired,
  type RetentionCutoffs,
  retentionCutoffs,
  saltExpired,
  sessionKeyPrefix,
  sessionPurged,
} from "../src/rules/index.js";
import { internal } from "./_generated/api.js";
import type { Doc, Id, TableNames } from "./_generated/dataModel.js";
import { internalMutation, type MutationCtx } from "./_generated/server.js";
import { readConvexEnv } from "./lib/env.js";

type Writer = MutationCtx["db"];

/** The deletions left to this run. */
class Batch {
  #left: number;

  constructor(size: number) {
    this.#left = size;
  }

  get left(): number {
    return this.#left;
  }

  get full(): boolean {
    return this.#left === 0;
  }

  async delete(db: Writer, id: Id<TableNames>): Promise<void> {
    await db.delete(id);
    this.#left -= 1;
  }
}

/** Deletes `docs` that `expired` selects, while the batch has room. */
async function deleteEach<T extends { _id: Id<TableNames> }>(
  db: Writer,
  batch: Batch,
  docs: readonly T[],
  expired: (doc: T) => boolean,
): Promise<void> {
  for (const doc of docs) {
    if (batch.full) return;
    if (expired(doc)) await batch.delete(db, doc._id);
  }
}

/** Deletes a conversation's messages, then the conversation once they are all gone. */
async function deleteConversation(
  db: Writer,
  batch: Batch,
  conversation: Doc<"conversations">,
): Promise<void> {
  const messages = await db
    .query("conversation_messages")
    .withIndex("by_conversation_seq", (q) => q.eq("conversation_id", conversation.conversation_id))
    .take(batch.left);
  for (const message of messages) await batch.delete(db, message._id);
  if (!batch.full) await batch.delete(db, conversation._id);
}

/** Sessions expired more than 24 hours ago, each with every `session:<id>:*` counter. */
async function purgeSessions(db: Writer, batch: Batch, cutoffs: RetentionCutoffs): Promise<void> {
  const sessions = await db
    .query("sessions")
    .withIndex("by_expires_at", (q) => q.lt("expires_at", cutoffs.sessionExpiresBefore))
    .take(batch.left);
  for (const session of sessions) {
    if (batch.full || !sessionPurged(session.expires_at, cutoffs)) return;
    const prefix = sessionKeyPrefix(session.session_id);
    // Every key with the prefix sorts before the prefix with its last character (":") bumped.
    const end = `${prefix.slice(0, -1)};`;
    const counters = await db
      .query("rate_counters")
      .withIndex("by_key_window", (q) => q.gte("key", prefix).lt("key", end))
      .take(batch.left);
    for (const counter of counters) await batch.delete(db, counter._id);
    if (!batch.full) await batch.delete(db, session._id);
  }
}

/** Every rule that an index range selects; the conversation sweep is separate. */
async function deleteByIndex(db: Writer, batch: Batch, cutoffs: RetentionCutoffs): Promise<void> {
  await deleteEach(
    db,
    batch,
    await db
      .query("question_log")
      .withIndex("by_at", (q) => q.lt("at", cutoffs.questionLogAtBefore))
      .take(batch.left),
    (row) => questionLogExpired(row.at, cutoffs),
  );

  if (!batch.full) await purgeSessions(db, batch, cutoffs);

  if (!batch.full) {
    const idle = await db
      .query("conversations")
      .withIndex("by_updated_at", (q) => q.lt("updated_at", cutoffs.conversationUpdatedBefore))
      .take(batch.left);
    for (const conversation of idle) {
      if (batch.full) break;
      await deleteConversation(db, batch, conversation);
    }
  }

  // `life` counters have `window_start` 0 and are never deleted here; hour and day windows
  // start after 1970-01-01T00:00Z.
  if (!batch.full) {
    await deleteEach(
      db,
      batch,
      await db
        .query("rate_counters")
        .withIndex("by_window_start", (q) =>
          q.gt("window_start", 0).lt("window_start", cutoffs.counterWindowStartBefore),
        )
        .take(batch.left),
      (counter) => counterExpired(counter.window, counter.window_start, cutoffs),
    );
  }

  if (!batch.full) {
    await deleteEach(
      db,
      batch,
      await db
        .query("daily_salts")
        .withIndex("by_day", (q) => q.lt("day", cutoffs.saltDayBefore))
        .take(batch.left),
      (salt) => saltExpired(salt.day, cutoffs),
    );
  }

  if (!batch.full) {
    await deleteEach(
      db,
      batch,
      await db
        .query("spend_ledger")
        .withIndex("by_at", (q) => q.lt("at", cutoffs.ledgerAtBefore))
        .take(batch.left),
      (row) => ledgerExpired(row.at, cutoffs),
    );
  }

  if (!batch.full) {
    await deleteEach(
      db,
      batch,
      await db
        .query("daily_spend")
        .withIndex("by_day", (q) => q.lt("day", cutoffs.dailySpendDayBefore))
        .take(batch.left),
      (row) => dailySpendExpired(row.day, cutoffs),
    );
  }
}

/**
 * One page of the sweep over the conversations: deletes those whose session expired or has no
 * record. Returns the cursor the next run continues from, or `null` when the sweep is complete.
 * When the batch fills inside the page, the next run starts the same page again.
 */
async function sweepConversations(
  db: Writer,
  batch: Batch,
  cutoffs: RetentionCutoffs,
  cursor: string | null,
): Promise<string | null> {
  const page = await db.query("conversations").paginate({ cursor, numItems: RETENTION_BATCH_SIZE });
  const expiries = new Map<string, number | null>();
  for (const conversation of page.page) {
    if (batch.full) return cursor ?? "";
    let expiresAt = expiries.get(conversation.session_id);
    if (expiresAt === undefined) {
      const session = await db
        .query("sessions")
        .withIndex("by_session_id", (q) => q.eq("session_id", conversation.session_id))
        .unique();
      expiresAt = session?.expires_at ?? null;
      expiries.set(conversation.session_id, expiresAt);
    }
    if (conversationExpired(conversation.updated_at, expiresAt, cutoffs)) {
      await deleteConversation(db, batch, conversation);
    }
  }
  if (batch.full) return cursor ?? "";
  return page.isDone ? null : page.continueCursor;
}

/** One retention batch; `sweep` is the conversation sweep's cursor of the previous batch. */
export const run = internalMutation({
  args: { sweep: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const env = readConvexEnv();
    if (env === null) throw new Error("retention skipped: invalid Convex environment");
    const cutoffs = retentionCutoffs(Date.now(), env.logRetentionDays);
    const batch = new Batch(RETENTION_BATCH_SIZE);
    // An empty string starts the sweep from the beginning, as `null` does for `paginate`.
    const sweepFrom = args.sweep === undefined || args.sweep === "" ? null : args.sweep;

    await deleteByIndex(ctx.db, batch, cutoffs);
    const next = batch.full
      ? (sweepFrom ?? "")
      : await sweepConversations(ctx.db, batch, cutoffs, sweepFrom);

    if (batch.full || next !== null) {
      await ctx.scheduler.runAfter(0, internal.retention.run, { sweep: next ?? "" });
    }
    return null;
  },
});
