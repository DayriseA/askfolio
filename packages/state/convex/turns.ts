// `turns.admit` and `turns.finish` (docs/05 §8.2, docs/03 §2.1): the two transactions of a turn.
// The admission and end-of-turn decisions are the rules of `src/rules/` that MemoryStateStore
// applies; these handlers read the documents the rules need and write what they decide.
import { AdmitTurnInputSchema, FinishTurnInputSchema, utcDayOf } from "@askfolio/shared";
import {
  admissionRefusal,
  budgetStateOf,
  conversationMismatch,
  decideTurnAdmission,
  messageSeqs,
  offTopicCounter,
  offTopicRevokes,
  sessionExpiryOf,
  turnQuotas,
  visitorSpendIncrements,
  visitorSpendOf,
  visitorSpendRef,
} from "../src/rules/index.js";
import {
  budgetOf,
  conversationDoc,
  counterDoc,
  dailySpendDoc,
  ensureSession,
  insertSpend,
  readCounts,
  sessionDoc,
  toConversation,
  toDailySpend,
  toSession,
  tripKillSwitch,
  writeCounters,
} from "./lib/db.js";
import { functionError, serviceMutation } from "./lib/guard.js";
import { parse } from "./lib/parse.js";
import {
  admission,
  admitTurnArgs,
  admittedTurn,
  finishTurnArgs,
  finishTurnResult,
} from "./lib/validators.js";

/**
 * Session record (created on first use, a placeholder completed), conversation, session quotas,
 * IP quotas, closed day, the visitor's spend ceiling (when given), reservations; on success every counter is incremented and the conversation's
 * history returned in `seq` order. A refusal writes nothing but `exhausted_at`.
 */
export const admit = serviceMutation({
  args: admitTurnArgs,
  returns: admission(admittedTurn),
  handler: async (ctx, args) => {
    const input = parse(AdmitTurnInputSchema, args);
    const storedSession = await sessionDoc(ctx.db, input.session.sessionId);
    const storedConversation =
      input.conversationId === null ? null : await conversationDoc(ctx.db, input.conversationId);
    const session = storedSession === null ? null : toSession(storedSession);
    const conversation = storedConversation === null ? null : toConversation(storedConversation);
    const today = utcDayOf(input.now);
    const spend = toDailySpend(await dailySpendDoc(ctx.db, today));
    const countOf = await readCounts(ctx.db, [
      ...turnQuotas(input, sessionExpiryOf(input, session)),
      visitorSpendRef(input.ipHash, input.now),
    ]);

    const decision = decideTurnAdmission(input, { session, conversation, spend }, countOf);
    const visitorSpend = visitorSpendOf(input, countOf);
    if (!decision.ok) {
      return admissionRefusal(
        decision,
        await tripKillSwitch(ctx.db, decision, today, input.now),
        visitorSpend,
      );
    }
    if (decision.writeSession !== null) {
      if (storedSession === null) await ctx.db.insert("sessions", decision.writeSession);
      else await ctx.db.replace(storedSession._id, decision.writeSession);
    }
    await writeCounters(ctx.db, decision.counters);

    const history =
      conversation === null
        ? []
        : (
            await ctx.db
              .query("conversation_messages")
              .withIndex("by_conversation_seq", (q) =>
                q.eq("conversation_id", conversation.conversation_id),
              )
              .collect()
          ).map(({ seq, role, content }) => ({ seq, role, content }));
    return {
      ok: true as const,
      value: {
        conversation:
          conversation === null
            ? null
            : {
                conversationId: conversation.conversation_id,
                scope: conversation.scope,
                turns: conversation.turns,
              },
        history,
      },
      budget: budgetStateOf(today, spend),
      counters: decision.counters,
      ...(visitorSpend === undefined ? {} : { visitorSpend }),
    };
  },
});

/**
 * The ledger rows, their daily total and the visitor's spend of the day; when the turn is saved, the conversation (created if
 * new), its two messages and `turns + 1`; the question-log row; an off-topic answer counted, and
 * the session revoked when the count reaches the limit (S23). Called once for every admitted turn.
 */
export const finish = serviceMutation({
  args: finishTurnArgs,
  returns: finishTurnResult,
  handler: async (ctx, args) => {
    const input = parse(FinishTurnInputSchema, args);
    const { now } = input;
    const existing =
      input.conversationId === null ? null : await conversationDoc(ctx.db, input.conversationId);
    if (
      existing !== null &&
      conversationMismatch(toConversation(existing), input.sessionId, input.scope)
    ) {
      throw functionError("invalid_argument");
    }

    await insertSpend(ctx.db, input.spend);
    // The visitor's spend of the day (D31), in the same transaction as the ledger rows. The image
    // before task 62 calls this function too: its turns count as well.
    const ipHash = input.questionLog.ip_hash;
    for (const { ref, microUsd } of visitorSpendIncrements(ipHash, input.spend)) {
      const stored = await counterDoc(ctx.db, ref.key, ref.window, ref.windowStart);
      await writeCounters(ctx.db, [{ ...ref, count: (stored?.count ?? 0) + microUsd }]);
    }

    if (input.saved && input.messages !== null && input.conversationId !== null) {
      const turns = existing?.turns ?? 0;
      const seqs = messageSeqs(turns);
      const conversationId = input.conversationId;
      await ctx.db.insert("conversation_messages", {
        conversation_id: conversationId,
        seq: seqs.user,
        role: "user",
        content: input.messages.user,
        created_at: now,
      });
      await ctx.db.insert("conversation_messages", {
        conversation_id: conversationId,
        seq: seqs.assistant,
        role: "assistant",
        content: input.messages.assistant,
        created_at: now,
      });
      if (existing === null) {
        await ctx.db.insert("conversations", {
          conversation_id: conversationId,
          session_id: input.sessionId,
          scope: input.scope,
          created_at: now,
          updated_at: now,
          turns: 1,
        });
      } else {
        await ctx.db.patch(existing._id, { turns: turns + 1, updated_at: now });
      }
    }

    const questionLogId = await ctx.db.insert("question_log", input.questionLog);

    if (input.offTopic) {
      const counter = offTopicCounter(input.sessionId);
      const stored = await counterDoc(ctx.db, counter.key, counter.window, counter.windowStart);
      const count = (stored?.count ?? 0) + 1;
      await writeCounters(ctx.db, [{ ...counter, count }]);
      if (offTopicRevokes(count, input.limits.maxOffTopicPerSession)) {
        const session = await ensureSession(ctx.db, input.sessionId, now);
        await ctx.db.patch(session._id, { revoked: true });
      }
    }

    const ref = visitorSpendRef(ipHash, now);
    const visitorSpend = {
      ...ref,
      count: (await counterDoc(ctx.db, ref.key, ref.window, ref.windowStart))?.count ?? 0,
    };
    return { budget: await budgetOf(ctx.db, utcDayOf(now)), questionLogId, visitorSpend };
  },
});
