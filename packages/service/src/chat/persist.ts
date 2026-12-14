// The end of a turn (docs/03-api-contract.md §5, docs/05-agent-runtime.md §8.1, §8.2, §8.5, §9):
// the one `turns.finish` mutation every admitted turn ends with, errors and disconnects included,
// with its fallback (`finishTurnOnce`), and the input of a chat turn's.
//
// - `saved` is `true` only when the `message` event was fully sent (its awaited write resolved
//   with the stream still open) and the turn did not end in `error` or `client_abort`; then the
//   conversation (created when new, with the id the service issued) receives the normalised
//   visitor message and the delivered text. Otherwise nothing of the conversation is written, so
//   a failed first turn creates no conversation.
// - The ledger rows are every model and judge call of the turn: the tool loop's calls (`agent`,
//   aborted ones included, estimated from their streamed characters when no usage came back), then
//   the validation layer's rewrite and judge calls.
// - The question-log row (`question-log.ts`) and the off-topic flag, which `turns.finish` counts.
import { randomBytes } from "node:crypto";
import {
  type ConversationId,
  ConversationIdSchema,
  type FinishTurnInput,
  type FinishTurnResult,
  type QuestionLogRow,
  type RecordSpendInput,
  type Scope,
  type ServiceConfig,
  type SpendRow,
  TurnIdSchema,
  UNSAVED_FINISHES,
} from "@askfolio/shared";
import { errorClassOf } from "@askfolio/state";
import type { ModelCallRecord } from "../agent/cost.js";
import type { Logger } from "../logger.js";
import { spendRow } from "../state/cost.js";
import type { TurnLease } from "../state/holder.js";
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

/** A model call of the turn, with the time its record arrived. */
export type TimedCall = { readonly at: number; readonly call: ModelCallRecord };

/**
 * The ledger rows of a turn: its model calls (`agent` for the tool loop of a chat turn,
 * `job_offer` for every call of an analysis), then the validation layer's.
 */
export function turnSpendRows(input: {
  readonly requestId: string;
  readonly kind: "agent" | "job_offer";
  readonly modelCalls: readonly TimedCall[];
  readonly validationCalls: readonly ValidationCall[];
}): SpendRow[] {
  const rows: SpendRow[] = input.modelCalls.map(({ at, call }) =>
    spendRow({
      at,
      kind: input.kind,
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

/** What `finishTurnOnce` needs of the state holder: the ledger rows recorded alone. */
export type SpendRecorder = {
  recordSpend(input: RecordSpendInput): Promise<unknown>;
};

/** The end of `finishTurnOnce`: `finished` is `null` when the finish failed. */
export type FinishedTurn = {
  /** The turn's ledger rows; empty when they could not be built. */
  readonly spend: SpendRow[];
  readonly finished: FinishTurnResult | null;
  /** The turn was written to its conversation: the finish recorded an input with `saved`. */
  readonly saved: boolean;
};

/**
 * The one `turns.finish` of an admitted turn (docs/05 §8.2): builds the turn's ledger rows, then
 * its finish input, then calls `lease.finish` once. On a failure `turn_finish_failed` is logged,
 * with whether the call was made; when the input could not be built, the rows built so far are
 * recorded alone with `recordSpend` (rule 12; the lease itself does so when the call fails), and a
 * failure of that too is logged (`turn_spend_lost`). Never rejects.
 */
export async function finishTurnOnce(
  deps: { readonly holder: SpendRecorder; readonly logger: Logger },
  input: {
    readonly requestId: string;
    readonly now: number;
    readonly lease: Pick<TurnLease, "finish">;
    readonly spend: () => SpendRow[];
    readonly build: (spend: readonly SpendRow[]) => FinishTurnInput;
  },
): Promise<FinishedTurn> {
  const { logger } = deps;
  const { now } = input;
  let spend: SpendRow[] = [];
  let called = false;
  try {
    spend = input.spend();
    const finishInput = input.build(spend);
    called = true;
    const finished = await input.lease.finish(finishInput);
    return { spend, finished, saved: finishInput.saved };
  } catch (error) {
    logger.error(
      {
        event: "turn_finish_failed",
        requestId: input.requestId,
        errorClass: errorClassOf(error),
        called,
      },
      "turns.finish failed",
    );
    if (!called && spend.length > 0) {
      await deps.holder
        .recordSpend({ now, rows: spend })
        .catch((spendError: unknown) =>
          logger.error(
            { event: "turn_spend_lost", errorClass: errorClassOf(spendError) },
            "the turn's ledger rows could not be recorded",
          ),
        );
    }
    return { spend, finished: null, saved: false };
  }
}

export type FinishInputArgs = {
  readonly now: number;
  readonly sessionId: string;
  readonly scope: Scope;
  /** The conversation of the turn: the request's, or the one issued for a first turn. */
  readonly conversationId: ConversationId;
  /** `true` when the turn starts the conversation (its id was issued by this turn). */
  readonly newConversation: boolean;
  /**
   * The normalised visitor message and the delivered text when the `message` event was fully
   * sent, `null` otherwise.
   */
  readonly messages: { readonly user: string; readonly assistant: string } | null;
  readonly spend: readonly SpendRow[];
  readonly questionLog: QuestionLogRow;
  readonly config: Pick<ServiceConfig, "maxOffTopicPerSession">;
};

/** Whether the turn is written to its conversation (docs/03 §5). */
function isSaved(delivered: boolean, questionLog: Pick<QuestionLogRow, "finish">): boolean {
  return delivered && !UNSAVED_FINISHES.includes(questionLog.finish);
}

export function buildFinishTurnInput(args: FinishInputArgs): FinishTurnInput {
  const messages = isSaved(args.messages !== null, args.questionLog) ? args.messages : null;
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
