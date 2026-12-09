// The end of a chat turn (docs/03-api-contract.md §5, docs/05-agent-runtime.md §8.1, §8.2, §9):
// the input of the one `turns.finish` mutation every admitted turn ends with, errors and
// disconnects included.
//
// - `saved` is `true` only when the `message` event was fully sent (its awaited write resolved
//   with the stream still open) and the turn did not end in `error` or `client_abort`; then the
//   conversation (created when new, with the id the service issued) receives the normalised
//   visitor message and the delivered text. Otherwise nothing of the conversation is written, so
//   a failed first turn creates no conversation.
// - The ledger rows are every model and judge call of the turn: the tool loop's calls (`agent`,
//   aborted ones included, estimated from their streamed characters when no usage came back), then
//   the validation layer's rewrite and judge calls (task 19).
// - The question-log row (`question-log.ts`) and the off-topic flag, which `turns.finish` counts.
import { randomBytes } from "node:crypto";
import {
  type ConversationId,
  ConversationIdSchema,
  type FinishTurnInput,
  type QuestionLogRow,
  type Scope,
  type ServiceConfig,
  type SpendRow,
  TurnIdSchema,
  UNSAVED_FINISHES,
} from "@askfolio/shared";
import type { ModelCallRecord } from "../agent/cost.js";
import { spendRow } from "../state/cost.js";
import type { ValidationCall } from "../validation/index.js";

/** Random bytes of a conversation or turn id: 128 bits (docs/03 §1.1). */
export const ID_BYTES = 16;

export type RandomBytes = (size: number) => Uint8Array;

const defaultRandom: RandomBytes = (size) => new Uint8Array(randomBytes(size));

/** A new conversation id: `c_` + 128 random bits in base64url (docs/03 §1.1). */
export function newConversationId(random: RandomBytes = defaultRandom): ConversationId {
  return ConversationIdSchema.parse(`c_${Buffer.from(random(ID_BYTES)).toString("base64url")}`);
}

/** A new turn id: `t_` + 128 random bits in base64url (docs/03 §1.1). */
export function newTurnId(random: RandomBytes = defaultRandom): string {
  return TurnIdSchema.parse(`t_${Buffer.from(random(ID_BYTES)).toString("base64url")}`);
}

/** A model call of the tool loop, with the time its record arrived. */
export type TimedCall = { readonly at: number; readonly call: ModelCallRecord };

/** The ledger rows of a turn: the tool loop's calls, then the validation layer's. */
export function turnSpendRows(input: {
  readonly requestId: string;
  readonly agentCalls: readonly TimedCall[];
  readonly validationCalls: readonly ValidationCall[];
}): SpendRow[] {
  const rows: SpendRow[] = input.agentCalls.map(({ at, call }) =>
    spendRow({
      at,
      kind: "agent",
      requestId: input.requestId,
      model: call.model,
      usage: call,
      costUsd: call.costUsd,
      costSource: call.costSource,
      budgetWeight: call.budgetWeight,
    }),
  );
  for (const call of input.validationCalls) {
    rows.push(spendRow({ ...call, requestId: input.requestId }));
  }
  return rows;
}

/** Total cost of ledger rows, in USD. */
export function spendTotal(rows: readonly SpendRow[]): number {
  return rows.reduce((total, row) => total + row.cost_usd, 0);
}

export type FinishInputArgs = {
  readonly now: number;
  readonly sessionId: string;
  readonly scope: Scope;
  /** The conversation of the turn: the request's, or the one issued for a first turn. */
  readonly conversationId: ConversationId;
  /** `true` when the turn starts the conversation (its id was issued by this turn). */
  readonly newConversation: boolean;
  /** Whether the `message` event was fully sent. */
  readonly messageSent: boolean;
  /** The normalised visitor message and the delivered text, when the message was sent. */
  readonly messages: { readonly user: string; readonly assistant: string } | null;
  readonly spend: readonly SpendRow[];
  readonly questionLog: QuestionLogRow;
  readonly config: Pick<ServiceConfig, "maxOffTopicPerSession">;
};

/** Whether the turn is written to its conversation (docs/03 §5). */
export function isSaved(
  messageSent: boolean,
  questionLog: Pick<QuestionLogRow, "finish">,
): boolean {
  return messageSent && !UNSAVED_FINISHES.includes(questionLog.finish);
}

export function buildFinishTurnInput(args: FinishInputArgs): FinishTurnInput {
  const messages = isSaved(args.messageSent, args.questionLog) ? args.messages : null;
  const saved = messages !== null;
  return {
    now: args.now,
    kind: "chat",
    sessionId: args.sessionId,
    // An unsaved first turn names no conversation: its issued id is dropped (docs/03 §5).
    conversationId: saved || !args.newConversation ? args.conversationId : null,
    scope: args.scope,
    saved,
    messages: messages === null ? null : { user: messages.user, assistant: messages.assistant },
    spend: [...args.spend],
    questionLog: args.questionLog,
    offTopic: args.questionLog.finish === "off_topic",
    limits: { maxOffTopicPerSession: args.config.maxOffTopicPerSession },
  };
}
