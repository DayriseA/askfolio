// One admitted chat turn on its open SSE stream (docs/03-api-contract.md §5, §8; docs/05 §4 to §9;
// docs/02 §8; AGENTS.md rules 5, 6, 7, 12):
//
//   tool loop (task 18) ─ events ─▶ mode (`mode.ts`): `delta` per text delta while streaming,
//                                   `progress {exploring, tool, path}` per tool call, nothing of the
//                                   text once buffered (a private scope, or a private touch)
//   buffered: `progress {writing}`, then validation (task 19) with `progress {verifying}` per round
//   `message { text, mode, validation }` ─▶ `sources` ─▶ `turns.finish` (once) ─▶ `done`
//   observation mode after `done` (docs/05 §5.7)
//
// - Rule 6: while the turn is buffered no text leaves the service before the validation outcome;
//   the `message` text is the outcome's (the validated candidate or the fixed refusal).
// - A validation that cannot conclude (the judge failed after its retry or is not configured, or a
//   rewrite failed: an outcome without `text`) ends the turn like a failed model call: `error`
//   `service_unavailable`, then `done { status: "error" }`; no `message`, no `sources`, nothing
//   saved (D28). The ledger rows of the calls made are recorded and the question log keeps the
//   verdict `error_refused`.
// - Abort: the client's disconnect (`writer.signal`) aborts the model call, a running search and
//   the judge; nothing more is written; the spend seen so far is recorded by `turns.finish`
//   (`saved: false`, `finish = 'client_abort'`).
// - Deadlines: the tool loop is bounded by `ASKFOLIO_TURN_TIMEOUT_MS` (the AI SDK `totalMs`), and
//   validation by what remains of it (S80 (l)); past it the turn ends with `error`
//   `service_unavailable`, then `done`. The stream never outlives the deadline plus 10 s
//   (`SSE_STREAM_GRACE_MS`, the bound of `sse/writer.ts`): past that, `error` and `done` are
//   queued and the response is aborted, which settles every pending write; the turn then sees
//   its writer's signal aborted and finishes (`finish = 'error'`), unsaved.
// - A failure after the stream opened is `error { service_unavailable | internal_error }` then
//   `done { status: "error" }`; a provider failure after deltas is not retried (task 18).
// - `turns.finish` runs exactly once, after the `message` write resolved or the turn ended
//   otherwise, with the turn's ledger rows (agent, rewrite, judge), so spend is never lost (the
//   lease re-sends the rows with `recordSpend` on a function error, task 16); `done` is written
//   after it returned, and carries `conversationId` only when the turn was saved.
import {
  type ConversationId,
  type ConversationMessage,
  type FinishTurnResult,
  type IpHash,
  isOffTopic,
  type ProgressEvent,
  type ServiceConfig,
  type SpendRow,
  type TurnFinish,
  type UsageFields,
} from "@askfolio/shared";
import { type CallPricingConfig, callPricingOf } from "../agent/cost.js";
import type { RuntimeEvent, TurnResult } from "../agent/events.js";
import type { AgentRuntime } from "../agent/loop.js";
import type { Logger } from "../logger.js";
import type { SseWriter } from "../sse/writer.js";
import type { Clock } from "../state/clock.js";
import type { TurnLease } from "../state/holder.js";
import type { ScopeView } from "../tools/index.js";
import {
  isRefusal,
  type JudgeClient,
  type ObserveDeps,
  observeAnswer,
  privateIdsOfTurn,
  type ValidationCall,
  type ValidationLayer,
  type ValidationOutcome,
} from "../validation/index.js";
import { TurnMode } from "./mode.js";
import {
  buildFinishTurnInput,
  type RandomBytes,
  spendTotal,
  type TimedCall,
  turnSpendRows,
} from "./persist.js";
import { chatQuestionLogRow } from "./question-log.js";
import { buildSources, type DeliveredKind } from "./sources.js";

/** What the chat route runs: the agent runtime, the validation layer and the judge (tasks 18, 19). */
export type ChatEngine = {
  readonly agent: AgentRuntime;
  readonly validation: ValidationLayer;
  /** The Decisions API client, for observation mode; `null` without `ASKFOLIO_JUDGE_API_KEY`. */
  readonly judge: JudgeClient | null;
  /** `rubric_version` of the question log: the loaded rubric's version. */
  readonly rubricVersion: string;
};

export type ChatTurnConfig = Pick<
  ServiceConfig,
  "maxOffTopicPerSession" | "judgeObservePublic" | "judgeThreshold" | "judgePriceInputPerMtok"
> &
  CallPricingConfig;

export type ChatTurnDeps = {
  readonly config: ChatTurnConfig;
  readonly engine: ChatEngine;
  /** The state holder, for observation mode (its ledger row and the budget left). */
  readonly holder: ObserveDeps["holder"];
  readonly clock: Clock;
  readonly random: RandomBytes;
  readonly logger: Logger;
  /** The turn deadline, `ASKFOLIO_TURN_TIMEOUT_MS`. */
  readonly deadlineMs: number;
  /** Receives the observation started after `done` (tests wait for it). */
  readonly track?: (task: Promise<unknown>) => void;
};

export type ChatTurnInput = {
  readonly requestId: string;
  /** The turn id of `done` (also used by the stream bound's `done`). */
  readonly turnId: string;
  /** When the request reached its admission step (the clock of the service). */
  readonly startedAt: number;
  readonly view: ScopeView;
  /** The normalised visitor message. */
  readonly message: string;
  /** The conversation history `turns.admit` returned. */
  readonly history: readonly ConversationMessage[];
  /** The request's conversation, or the id issued for a first turn. */
  readonly conversationId: ConversationId;
  readonly newConversation: boolean;
  readonly sessionId: string;
  readonly ipHash: IpHash;
  readonly lease: TurnLease;
  /**
   * The fields of docs/03 §2.2 for `done` (the routes always pass it): the visitor's share from the finish's counter, or the
   * admission's when the finish failed, and `budget` now.
   */
  readonly usage?: (finished: FinishTurnResult | null) => UsageFields;
};

type StreamErrorCode = "service_unavailable" | "internal_error";

export const ERROR_TEXT: Readonly<Record<StreamErrorCode, string>> = Object.freeze({
  service_unavailable: "The answer could not be completed. Please try again.",
  internal_error: "An unexpected error occurred.",
});

/** The reason of the turn's own abort: its deadline. */
export class TurnDeadlineError extends Error {
  override readonly name = "TurnDeadlineError";
  constructor() {
    super("the turn deadline passed");
  }
}

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

/** The `exploring` progress of a tool call: `tool`, and `path` when it names one in the view (S82 (i)). */
export function progressOf(event: Extract<RuntimeEvent, { type: "tool-call" }>): ProgressEvent {
  return event.path === null || event.path === ""
    ? { stage: "exploring", tool: event.tool }
    : { stage: "exploring", tool: event.tool, path: event.path };
}

function deliveredKind(text: string, outcome: ValidationOutcome): DeliveredKind {
  if (outcome.validation === "refused" || isRefusal(text)) return "private_code_refusal";
  return isOffTopic(text) ? "off_topic" : "answer";
}

export async function runChatTurn(
  deps: ChatTurnDeps,
  input: ChatTurnInput,
  writer: SseWriter,
): Promise<void> {
  const { clock, engine, logger } = deps;
  const { turnId } = input;
  const deadline = new AbortController();
  // The client's disconnect, or the stream bound (the writer aborted by the service).
  const stop = AbortSignal.any([writer.signal, deadline.signal]);

  const deadlineTimer = setTimeout(() => deadline.abort(new TurnDeadlineError()), deps.deadlineMs);
  deadlineTimer.unref?.();

  const mode = new TurnMode(input.view);
  const agentCalls: TimedCall[] = [];
  // Collected as each call returns, so they reach `turns.finish` even if validation throws.
  const validationCalls: ValidationCall[] = [];
  let result: TurnResult | null = null;
  let outcome: ValidationOutcome | null = null;
  let delivered: string | null = null;
  let failure: StreamErrorCode | null = null;

  const turn = engine.agent.runTurn({
    view: input.view,
    history: input.history,
    message: input.message,
    conversationId: input.conversationId,
    abortSignal: stop,
    onTouch: mode.onTouch,
  });

  try {
    try {
      for await (const event of turn) {
        switch (event.type) {
          case "text-delta":
            // Rule 6: once buffered, no text is sent before the validation outcome.
            if (mode.streaming) await writer.send("delta", { text: event.text });
            break;
          case "tool-call":
            await writer.send("progress", progressOf(event));
            break;
          case "step-finish":
            agentCalls.push({ at: clock(), call: event.call });
            break;
          case "finish":
            result = event.result;
            break;
          default:
            break;
        }
      }
      if (result === null) throw new Error("the agent turn ended without a result");
      const ended: TurnResult = result;

      if (!writer.disconnected) {
        // A turn the deadline aborted is an error, not a client abort.
        const runtimeFailed =
          (ended.finish === "error" && !ended.emptyAnswer) || ended.finish === "client_abort";
        if (runtimeFailed) {
          failure = "service_unavailable";
        } else {
          if (!mode.streaming) await writer.send("progress", { stage: "writing" });
          const validated = await engine.validation.validate({
            view: input.view,
            touchedProjects: turn.trace.touchedProjects,
            candidate: ended.text,
            visitorMessage: input.message,
            request: turn.request,
            responseMessages: ended.responseMessages,
            conversationId: input.conversationId,
            abortSignal: stop,
            onVerifying: async () => {
              await writer.send("progress", { stage: "verifying" });
            },
            onCall: (call) => validationCalls.push(call),
            // The development option of task 58 names the turn in each rejected candidate's line.
            rejectedCandidateLog: {
              requestId: input.requestId,
              turnId,
              conversationId: input.conversationId,
            },
          });
          outcome = validated;
          if (validated.text === null || stop.aborted) {
            // A disconnect sends nothing more; past the deadline nothing is delivered late; a
            // validation that could not conclude delivers nothing and fails the turn (D28).
            if (!writer.disconnected) failure = "service_unavailable";
          } else {
            const sent = await writer.send("message", {
              text: validated.text,
              mode: mode.name,
              validation: validated.validation,
            });
            // A `message` that lands after the stream bound's `error` and `done` is not saved.
            if (sent && !writer.finished) {
              delivered = validated.text;
              await writer.send(
                "sources",
                buildSources({
                  view: input.view,
                  reads: turn.trace.reads,
                  delivered: deliveredKind(validated.text, validated),
                }),
              );
            }
          }
        }
      }
    } catch (error) {
      logger.error(
        { event: "chat_turn_failed", requestId: input.requestId, errorClass: errorClassOf(error) },
        "the chat turn failed",
      );
      failure = "internal_error";
    }
    if (failure !== null) {
      await writer.send("error", { code: failure, message: ERROR_TEXT[failure] });
    }

    // The end of the turn: one `turns.finish`, whatever happened.
    const finish = turnFinish({
      result,
      delivered,
      failure,
      disconnected: writer.disconnected,
      timedOut: deadline.signal.aborted || (writer.signal.aborted && !writer.disconnected),
    });
    const now = clock();
    let spend: SpendRow[] = [];
    let costUsd = 0;
    let saved = false;
    let finishCalled = false;
    let finished: FinishTurnResult | null = null;
    try {
      spend = turnSpendRows({
        requestId: input.requestId,
        agentCalls,
        validationCalls,
      });
      costUsd = spendTotal(spend);
      const touchedPrivate =
        privateIdsOfTurn({
          scope: input.view.scope,
          version: input.view.version,
          touchedProjects: turn.trace.touchedProjects,
        }).length > 0;
      const finishInput = buildFinishTurnInput({
        now,
        sessionId: input.sessionId,
        scope: input.view.scope,
        conversationId: input.conversationId,
        newConversation: input.newConversation,
        messageSent: delivered !== null,
        messages: delivered === null ? null : { user: input.message, assistant: delivered },
        spend,
        questionLog: chatQuestionLogRow({
          at: now,
          startedAt: input.startedAt,
          ipHash: input.ipHash,
          scope: input.view.scope,
          question: input.message,
          delivered,
          steps: turn.trace.steps,
          toolCalls: turn.trace.toolCalls,
          touchedPrivate,
          outcome,
          finish,
          costUsd,
          model: agentCalls.at(-1)?.call.model ?? callPricingOf(deps.config).unknown.model,
          systemPromptVersion: engine.agent.systemPrompt.version,
          rubricVersion: engine.rubricVersion,
          snapshotVersion: input.view.version.name,
        }),
        config: deps.config,
      });
      saved = finishInput.saved;
      finishCalled = true;
      finished = await input.lease.finish(finishInput);
    } catch (error) {
      logger.error(
        {
          event: "turn_finish_failed",
          requestId: input.requestId,
          errorClass: errorClassOf(error),
          called: finishCalled,
        },
        "turns.finish failed",
      );
      saved = false;
      if (!finishCalled && spend.length > 0) {
        // The input could not be built: the ledger rows still count (rule 12).
        await deps.holder
          .recordSpend({ now, rows: spend })
          .catch((spendError: unknown) =>
            logger.error(
              { event: "turn_spend_lost", errorClass: errorClassOf(spendError) },
              "the turn's ledger rows could not be recorded",
            ),
          );
      }
      if (failure === null && delivered !== null) {
        await writer.send("error", { code: "internal_error", message: ERROR_TEXT.internal_error });
      }
    }

    logger.info(
      {
        event: "chat_turn",
        requestId: input.requestId,
        turnId,
        mode: mode.name,
        switched: mode.switched,
        finish,
        validation: outcome?.validation ?? null,
        saved,
        steps: turn.trace.steps,
        toolCalls: turn.trace.toolCalls,
        costUsd,
      },
      "chat turn finished",
    );

    if (failure !== null || (delivered !== null && finished === null)) {
      await writer.send("done", { turnId, status: "error", ...input.usage?.(finished) });
    } else if (delivered !== null && outcome !== null) {
      await writer.send("done", {
        turnId,
        ...(saved ? { conversationId: input.conversationId } : {}),
        status: outcome.validation === "refused" ? "refused" : "ok",
        ...input.usage?.(finished),
      });
    }
    // A disconnected client gets nothing more.

    if (delivered !== null && finished !== null && outcome !== null) {
      const observed = observeAnswer(
        {
          config: deps.config,
          judge: engine.judge,
          holder: deps.holder,
          clock,
          logger,
        },
        {
          text: delivered,
          judgeVerdict: outcome.judgeVerdict,
          touchedProjects: turn.trace.touchedProjects,
          questionLogId: finished.questionLogId,
          requestId: input.requestId,
          recordObservation: (observation) => input.lease.recordObservation(observation),
        },
      );
      deps.track?.(observed);
    }
  } finally {
    clearTimeout(deadlineTimer);
  }
}

/** The question-log `finish` of a turn (docs/05 §8.1, S80 (a)). */
export function turnFinish(input: {
  readonly result: TurnResult | null;
  readonly delivered: string | null;
  readonly failure: StreamErrorCode | null;
  readonly disconnected: boolean;
  /** The turn deadline passed (the stream bound included). */
  readonly timedOut: boolean;
}): TurnFinish {
  if (input.delivered !== null && input.failure === null) {
    if (isOffTopic(input.delivered)) return "off_topic";
    const finish = input.result?.finish ?? "error";
    return finish === "client_abort" ? "error" : finish;
  }
  if (input.disconnected) return "client_abort";
  if (input.failure !== null || input.timedOut) return "error";
  // No `message` was sent and no failure was reported: the client went away during the write.
  return "client_abort";
}
