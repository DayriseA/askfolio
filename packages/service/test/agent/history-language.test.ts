// History replay (docs/05 §1.3 rule 4, §8.1) and the language of the fixed sentences (§5.6).
import type { ConversationMessage } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { conversationMessages, keptHistory } from "../../src/agent/history.js";
import { fixedLanguageOf } from "../../src/agent/language.js";

function history(...pairs: [string, string][]): ConversationMessage[] {
  return pairs.flatMap(([question, answer], i) => [
    { seq: 2 * i, role: "user" as const, content: question },
    { seq: 2 * i + 1, role: "assistant" as const, content: answer },
  ]);
}

describe("history replay", () => {
  it("replays the turns exactly as stored, then the new message", () => {
    const turns = history(["Q1 *markdown*\n\n- kept", "A1 `code`  "], ["Q2", "A2"]);
    expect(conversationMessages(turns, "Q3", 24_000)).toEqual([
      { role: "user", content: "Q1 *markdown*\n\n- kept" },
      { role: "assistant", content: "A1 `code`  " },
      { role: "user", content: "Q2" },
      { role: "assistant", content: "A2" },
      { role: "user", content: "Q3" },
    ]);
  });

  it("keeps the most recent whole turns that fit, dropping the oldest", () => {
    const turns = history(
      ["a".repeat(10), "b".repeat(10)],
      ["c".repeat(5), "d".repeat(5)],
      ["e", "f"],
    );
    expect(keptHistory(turns, 12).map((m) => m.content)).toEqual([
      "c".repeat(5),
      "d".repeat(5),
      "e",
      "f",
    ]);
    expect(keptHistory(turns, 11).map((m) => m.content)).toEqual(["e", "f"]);
    expect(keptHistory(turns, 32)).toEqual(turns);
    expect(keptHistory(turns, 1)).toEqual([]);
  });

  it("never cuts a turn in the middle and counts code points", () => {
    const turns = history(["😀😀", "é"], ["x", "y"]);
    // 2 + 1 code points for the first turn, 2 for the second.
    expect(keptHistory(turns, 5)).toEqual(turns);
    expect(keptHistory(turns, 4).map((m) => m.seq)).toEqual([2, 3]);
  });

  it("does not count the new message against the cap", () => {
    expect(conversationMessages([], "z".repeat(50_000), 2000)).toEqual([
      { role: "user", content: "z".repeat(50_000) },
    ]);
  });
});

describe("language of the fixed sentences", () => {
  it.each([
    ["Quelle est son expérience ?", "fr"],
    ["Comment il travaille avec les équipes", "fr"],
    ["Pourquoi pas", "fr"],
    ["What is la vie?", "en"],
    ["Is the owner pour-over coffee fan? le", "fr"],
    ["pas pas pas", "en"],
    ["Tell me about the projects.", "en"],
    ["", "en"],
    ["LE projet EST bon", "fr"],
  ])("%j is %s", (message, language) => {
    expect(fixedLanguageOf(message)).toBe(language);
  });
});
