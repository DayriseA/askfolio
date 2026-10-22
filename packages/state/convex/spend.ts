// `spend.record`, `spend.replayDegraded` and `spend.budget` (docs/05 §8.2, §8.5, §9.2): ledger rows
// outside a turn, the replay of what a degraded process recorded in memory, and the day's budget.
import {
  RecordSpendInputSchema,
  ReplayInputSchema,
  UtcDaySchema,
  utcDayOf,
} from "@askfolio/shared";
import { raisedCount, sessionIdOfKey } from "../src/rules/index.js";
import { budgetOf, counterDoc, ensureSession, insertSpend, writeCounters } from "./lib/db.js";
import { serviceMutation, serviceQuery } from "./lib/guard.js";
import { parse } from "./lib/parse.js";
import {
  budgetState,
  budgetStateArgs,
  recordSpendArgs,
  replayDegradedArgs,
} from "./lib/validators.js";

/** Ledger rows and their daily totals; the budget state of the UTC day of `now`. */
export const record = serviceMutation({
  args: recordSpendArgs,
  returns: budgetState,
  handler: async (ctx, args) => {
    const input = parse(RecordSpendInputSchema, args);
    await insertSpend(ctx.db, input.rows);
    return budgetOf(ctx.db, utcDayOf(input.now));
  },
});

/**
 * Recovery from degraded mode: the ledger rows recorded in memory, every counter raised to
 * `max(stored, memory)`, and the memory revocations; a session without a record gets a
 * placeholder record first (S60).
 */
export const replayDegraded = serviceMutation({
  args: replayDegradedArgs,
  returns: budgetState,
  handler: async (ctx, args) => {
    const input = parse(ReplayInputSchema, args);
    await insertSpend(ctx.db, input.spend);
    for (const counter of input.counters) {
      const sessionId = sessionIdOfKey(counter.key);
      if (sessionId !== null) await ensureSession(ctx.db, sessionId, input.now);
      const stored = await counterDoc(ctx.db, counter.key, counter.window, counter.windowStart);
      await writeCounters(ctx.db, [
        { ...counter, count: raisedCount(stored?.count ?? null, counter.count) },
      ]);
    }
    for (const sessionId of input.revokedSessions) {
      const session = await ensureSession(ctx.db, sessionId, input.now);
      await ctx.db.patch(session._id, { revoked: true });
    }
    return budgetOf(ctx.db, utcDayOf(input.now));
  },
});

/** The day's total and whether the kill switch tripped. */
export const budget = serviceQuery({
  args: budgetStateArgs,
  returns: budgetState,
  handler: async (ctx, args) => budgetOf(ctx.db, parse(UtcDaySchema, args.day)),
});
