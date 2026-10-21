// Every string is made well formed before it is stored (docs/05 §8; docs/06 §13 "Input to the
// store"): a lone surrogate is stored as U+FFFD, and a valid surrogate pair is kept.
import { describe, expect, test } from "vitest";
import {
  admitInput,
  finishInput,
  LONE_HIGH,
  LONE_LOW,
  type MakeHarness,
  REPLACEMENT,
  read,
  spendRow,
  T0,
} from "./harness.js";

const PAIR = "😀";

export function wellFormedScenarios(make: MakeHarness): void {
  describe("well-formed strings", () => {
    test("lone surrogates are stored as U+FFFD", async () => {
      const harness = await make();
      await harness.store.finishTurn(
        finishInput({
          now: T0,
          conversation: 1,
          messages: { user: `ask ${LONE_HIGH} me`, assistant: `a${LONE_LOW}b ${PAIR}` },
          spend: [spendRow(T0, 0.25, { model: `m${LONE_HIGH}`, request_id: `r${LONE_LOW}` })],
          questionLog: { precheck_flags: `hex_run${LONE_HIGH}`, model: `m${LONE_LOW}` },
        }),
      );
      const tables = await read(harness);
      expect(tables.conversation_messages.map((doc) => doc.content)).toEqual([
        `ask ${REPLACEMENT} me`,
        `a${REPLACEMENT}b ${PAIR}`,
      ]);
      expect(tables.spend_ledger[0]).toMatchObject({
        model: `m${REPLACEMENT}`,
        request_id: `r${REPLACEMENT}`,
      });
      expect(tables.question_log[0]).toMatchObject({
        question: `ask ${REPLACEMENT} me`,
        precheck_flags: `hex_run${REPLACEMENT}`,
        model: `m${REPLACEMENT}`,
      });

      const admission = await harness.store.admitTurn(admitInput({ now: T0 + 1, conversation: 1 }));
      expect(admission.ok && admission.value.history.map((message) => message.content)).toEqual([
        `ask ${REPLACEMENT} me`,
        `a${REPLACEMENT}b ${PAIR}`,
      ]);
      for (const doc of [...tables.conversation_messages, ...tables.question_log]) {
        expect(JSON.stringify(doc)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
      }
    });
  });
}
