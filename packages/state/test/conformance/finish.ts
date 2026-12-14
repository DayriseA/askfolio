// `finishTurn` (docs/05 §8.1 conversation model, §8.2 `turns.finish`; docs/03 §5).
import { utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  admitInput,
  conversationId,
  DAY,
  expectFunctionError,
  finishInput,
  type MakeHarness,
  questionLogRow,
  read,
  sessionId,
  spendRow,
  T0,
} from "./harness.js";

export function finishScenarios(make: MakeHarness): void {
  describe("finishTurn", () => {
    test("inserts the ledger rows and adds them to the daily total", async () => {
      const harness = await make();
      const rows = [
        spendRow(T0, 0.25, { kind: "agent" }),
        spendRow(T0 + 1, 0.125, { kind: "judge", cost_source: "estimated" }),
      ];
      const result = await harness.store.finishTurn(finishInput({ now: T0 + 2, spend: rows }));
      expect(result.budget).toEqual({ day: utcDayOf(T0), totalUsd: 0.375, exhausted: false });
      const tables = await read(harness);
      expect(tables.spend_ledger).toEqual(rows);
      expect(tables.daily_spend).toEqual([
        { day: utcDayOf(T0), total_usd: 0.375, exhausted_at: null },
      ]);
    });

    test("ledger rows of a turn across midnight go to their own days", async () => {
      const harness = await make();
      const midnight = Date.UTC(2026, 9, 21);
      const rows = [spendRow(midnight - 1, 0.25), spendRow(midnight, 0.5)];
      const result = await harness.store.finishTurn(
        finishInput({ now: midnight + 5, spend: rows }),
      );
      expect(result.budget).toEqual({ day: utcDayOf(midnight), totalUsd: 0.5, exhausted: false });
      expect(await harness.store.budgetState(utcDayOf(midnight - 1))).toMatchObject({
        totalUsd: 0.25,
      });
    });

    test("an unsaved turn writes the ledger and the question log, no conversation", async () => {
      const harness = await make();
      const result = await harness.store.finishTurn(
        finishInput({
          now: T0,
          conversation: 1,
          spend: [spendRow(T0, 0.25)],
          questionLog: { finish: "client_abort" },
        }),
      );
      expect(result.questionLogId).toEqual(expect.any(String));
      const tables = await read(harness);
      expect(tables.conversations).toEqual([]);
      expect(tables.conversation_messages).toEqual([]);
      expect(tables.spend_ledger).toHaveLength(1);
      expect(tables.question_log).toEqual([
        { _id: result.questionLogId, ...questionLogRow(T0, { finish: "client_abort" }) },
      ]);
    });

    test("a saved turn creates the conversation, appends two messages, increments turns", async () => {
      const harness = await make();
      await harness.store.finishTurn(
        finishInput({
          now: T0,
          conversation: 1,
          scope: "project:alpha",
          messages: { user: "first question", assistant: "first answer" },
        }),
      );
      let tables = await read(harness);
      expect(tables.conversations).toEqual([
        {
          conversation_id: conversationId(1),
          session_id: sessionId(1),
          scope: "project:alpha",
          created_at: T0,
          updated_at: T0,
          turns: 1,
        },
      ]);
      expect(tables.conversation_messages).toEqual([
        {
          conversation_id: conversationId(1),
          seq: 0,
          role: "user",
          content: "first question",
          created_at: T0,
        },
        {
          conversation_id: conversationId(1),
          seq: 1,
          role: "assistant",
          content: "first answer",
          created_at: T0,
        },
      ]);

      const later = T0 + 10 * 60_000;
      await harness.store.finishTurn(
        finishInput({
          now: later,
          conversation: 1,
          scope: "project:alpha",
          messages: { user: "second question", assistant: "second answer" },
        }),
      );
      tables = await read(harness);
      expect(tables.conversations).toEqual([
        expect.objectContaining({ created_at: T0, updated_at: later, turns: 2 }),
      ]);
      expect(
        tables.conversation_messages.map(({ seq, role, content }) => ({ seq, role, content })),
      ).toEqual([
        { seq: 0, role: "user", content: "first question" },
        { seq: 1, role: "assistant", content: "first answer" },
        { seq: 2, role: "user", content: "second question" },
        { seq: 3, role: "assistant", content: "second answer" },
      ]);
      expect(tables.question_log).toHaveLength(2);
    });

    test("each question-log row gets its own id", async () => {
      const harness = await make();
      const first = await harness.store.finishTurn(finishInput({ now: T0 }));
      const second = await harness.store.finishTurn(finishInput({ now: T0 + 1 }));
      expect(first.questionLogId).not.toBe(second.questionLogId);
      expect((await read(harness)).question_log.map((row) => row._id)).toEqual([
        first.questionLogId,
        second.questionLogId,
      ]);
    });

    test("a job offer writes its question-log row with no question", async () => {
      const harness = await make();
      await harness.store.finishTurn(
        finishInput({
          now: T0,
          kind: "job_offer",
          spend: [spendRow(T0, 0.25, { kind: "job_offer" })],
          questionLog: { job_offer_prompt_version: "job-offer-v1" },
        }),
      );
      const tables = await read(harness);
      // The job-offer prompt version is an additive, optional column.
      expect(tables.question_log[0]).toMatchObject({
        kind: "job_offer",
        question: null,
        job_offer_prompt_version: "job-offer-v1",
      });
      expect(tables.conversations).toEqual([]);
    });

    test("off-topic answers are counted and revoke the session at the limit", async () => {
      const harness = await make();
      expect((await harness.store.admitTurn(admitInput({ now: T0 }))).ok).toBe(true);
      const offTopic = { offTopic: true, maxOffTopicPerSession: 2 };
      await harness.store.finishTurn(finishInput({ now: T0 + 1, ...offTopic }));
      expect((await harness.store.admitTurn(admitInput({ now: T0 + 2 }))).ok).toBe(true);
      await harness.store.finishTurn(finishInput({ now: T0 + 3, ...offTopic }));
      const refused = await harness.store.admitTurn(admitInput({ now: T0 + 4 }));
      expect(refused.ok === false && refused.code).toBe("unauthorized");
      const tables = await read(harness);
      expect(tables.rate_counters).toContainEqual({
        key: `session:${sessionId(1)}:off_topic`,
        window: "life",
        window_start: 0,
        count: 2,
      });
      expect(tables.sessions[0]?.revoked).toBe(true);
      expect(tables.question_log.map((row) => row.finish)).toEqual(["off_topic", "off_topic"]);
    });

    test("a turn that is not off-topic counts nothing", async () => {
      const harness = await make();
      await harness.store.finishTurn(finishInput({ now: T0, maxOffTopicPerSession: 1 }));
      expect((await read(harness)).rate_counters).toEqual([]);
      expect((await harness.store.admitTurn(admitInput({ now: T0 + 1 }))).ok).toBe(true);
    });

    test("a turn naming a conversation of another session or scope fails, saved or not", async () => {
      const harness = await make();
      const messages = { user: "q", assistant: "a" };
      await harness.store.finishTurn(finishInput({ now: T0, conversation: 1, messages }));
      const before = await read(harness);
      for (const input of [
        finishInput({
          now: T0 + 1,
          session: 2,
          conversation: 1,
          messages,
          spend: [spendRow(T0, 1)],
        }),
        finishInput({ now: T0 + 1, conversation: 1, scope: "profile", messages }),
        finishInput({ now: T0 + 1, session: 2, conversation: 1, spend: [spendRow(T0, 1)] }),
        finishInput({ now: T0 + 1, conversation: 1, scope: "profile" }),
      ]) {
        await expectFunctionError(harness.store.finishTurn(input), "invalid_argument");
      }
      expect(await read(harness)).toEqual(before);
    });

    test("an inconsistent or incomplete input is a function error and writes nothing", async () => {
      const harness = await make();
      const valid = finishInput({ now: T0, spend: [spendRow(T0, 1)] });
      const { now: _now, ...withoutNow } = valid;
      for (const input of [
        withoutNow,
        { ...valid, saved: true },
        { ...valid, offTopic: true },
        { ...valid, spend: [{ ...spendRow(T0, 1), day: utcDayOf(T0 + DAY) }] },
        { ...valid, spend: [spendRow(T0, 1, { budget_weight: 1.5 })] },
        { ...valid, questionLog: { ...valid.questionLog, question: null } },
        { ...finishInput({ now: T0, kind: "job_offer" }), conversationId: conversationId(1) },
        { ...valid, extra: true },
        ...(["error", "client_abort"] as const).map((finish) => {
          const saved = finishInput({
            now: T0,
            conversation: 1,
            messages: { user: "q", assistant: "a" },
          });
          return { ...saved, questionLog: { ...saved.questionLog, finish } };
        }),
      ]) {
        await expectFunctionError(harness.store.finishTurn(input as never), "invalid_argument");
      }
      const tables = await read(harness);
      expect(tables.spend_ledger).toEqual([]);
      expect(tables.question_log).toEqual([]);
      expect(tables.conversations).toEqual([]);
    });
  });
}
