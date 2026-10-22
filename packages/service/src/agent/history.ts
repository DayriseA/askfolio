// The conversation replayed to the model (docs/05-agent-runtime.md §1, §1.3 rule 4, §8.1): the
// turns `admitTurn` returned (visitor messages and delivered answers, in `seq` order), replayed
// exactly as stored (same text, same order, no re-rendering), then the new visitor message.
// Only the most recent whole turns whose total length fits `ASKFOLIO_CONVERSATION_CONTEXT_CHARS`
// are kept, dropping whole turns from the oldest.
//
// Decision (S80 (d)): a turn is a visitor message with the answers that follow it; lengths count
// code points of the stored contents; the new message does not count against the cap; a most
// recent turn longer than the cap leaves no history.
import { type ConversationMessage, codePointLength } from "@askfolio/shared";
import type { ModelMessage } from "ai";

type Turn = { readonly messages: readonly ConversationMessage[]; readonly chars: number };

function groupTurns(history: readonly ConversationMessage[]): Turn[] {
  const turns: { messages: ConversationMessage[]; chars: number }[] = [];
  for (const message of history) {
    const current = turns.at(-1);
    if (message.role === "user" || current === undefined) {
      turns.push({ messages: [message], chars: codePointLength(message.content) });
    } else {
      current.messages.push(message);
      current.chars += codePointLength(message.content);
    }
  }
  return turns;
}

/** The most recent whole turns of `history` whose total length is at most `maxChars`. */
export function keptHistory(
  history: readonly ConversationMessage[],
  maxChars: number,
): ConversationMessage[] {
  const turns = groupTurns(history);
  let total = 0;
  let first = turns.length;
  while (first > 0) {
    const turn = turns[first - 1] as Turn;
    if (total + turn.chars > maxChars) break;
    total += turn.chars;
    first -= 1;
  }
  return turns.slice(first).flatMap((turn) => turn.messages);
}

/** The messages of a turn: the kept history, then the new visitor message. */
export function conversationMessages(
  history: readonly ConversationMessage[],
  message: string,
  maxChars: number,
): ModelMessage[] {
  return [
    ...keptHistory(history, maxChars).map(
      (entry): ModelMessage =>
        entry.role === "user"
          ? { role: "user", content: entry.content }
          : { role: "assistant", content: entry.content },
    ),
    { role: "user", content: message },
  ];
}
