// One agent turn, independently of HTTP (docs/05-agent-runtime.md §1, §2.4, §4, §9.1):
//
//   streamText({ model, instructions, messages, tools, toolChoice: "auto",
//                stopWhen: [isStepCount(ASKFOLIO_MAX_TOOL_STEPS), the forced step done],
//                maxOutputTokens: ASKFOLIO_MAX_OUTPUT_TOKENS, toolCallConcurrency: 1,
//                prepareStep: forceAnswerIfNeeded, maxRetries: ASKFOLIO_LLM_MAX_RETRIES,
//                timeout: { stepMs, firstChunkMs, chunkMs, totalMs }, abortSignal,
//                providerOptions })
//
// - The prompt: `instructions` = segment 1 (`system.md`) + "\n\n" + segment 2 (the scope block),
//   then the replayed history and the visitor message. Nothing variable precedes the scope block
//   (rule 10); the tools are the three module constants of `tools/` and nothing else (rule 2).
// - `prepareStep` starts each step in the turn trace and forces an answer on the last
//   allowed step (`stepNumber === maxSteps - 1`), right after `budget_exhausted`, or once the cost
//   of the loop's model calls so far reaches `ASKFOLIO_MAX_TURN_COST_USD` (the spend net, D9):
//   `toolChoice: "none"` plus the `[Runtime]` user-role message, added once. The forced step is
//   the last model call (a stop condition), and the tools refuse every call from then on
//   (`budget_exhausted`, reading nothing), so a provider that ignores `toolChoice: "none"` cannot
//   prolong the loop. The spend net reads the same per-call records as the ledger, compared in
//   whole micro-dollars (`reachesSpendNet`).
// - The answer is the concatenation of every text delta. A final step cut by the output cap
//   (`finishReason: "length"`) gets a trailing ` …`; a final step with no text is replaced by the
//   fixed sentence (`finish = 'error'`), in the language of the visitor's message; both are
//   emitted as text deltas too, so the final text equals the concatenated deltas.
// - The model is the failover model (`failover.ts`, D3): each step goes to the first provider
//   that can serve it, and to the next one when it fails before its first content part.
// - Retries: request failures are retried by the AI SDK (`maxRetries`, 429 and 5xx) when one
//   provider was tried; the dead-socket retry is `resilientFetch`'s. A step whose response stream
//   fails before it produced any output is retried once (`streamRetries: 0` with `onError`), never
//   once text was produced, and never after two providers failed (`ProvidersFailedError`).
// - Every listed provider exhausted (`ProvidersExhaustedError`, `provider-exhaustion.ts`) sets the
//   provider-exhaustion budget flag and ends the turn.
// - Aborting the signal stops the stream; the turn ends with `client_abort` and the calls seen so
//   far, the interrupted one estimated from its streamed characters (§9.1). A timeout ends it with
//   `error` (`timeout`).
//
// The turn's `finish` values (`question_log.finish`, docs/05 §8.1), the empty answer and the output
// cap (§4) and the retried steps (§2.4) are specified in docs/05.
import {
  AGENT_TOOL_NAMES,
  type AgentToolName,
  type ConversationMessage,
  LLM_CHUNK_TIMEOUT_MS,
  LLM_FIRST_CHUNK_TIMEOUT_MS,
  MICRO_USD_PER_USD,
  type Scope,
  type ServiceConfig,
} from "@askfolio/shared";
import {
  APICallError,
  type FinishReason,
  isStepCount,
  type LanguageModelUsage,
  type ModelMessage,
  type ProviderMetadata,
  streamText,
} from "ai";
import type { Logger } from "../logger.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import {
  AGENT_TOOLS,
  agentToolsContext,
  createToolContext,
  type ScopeView,
  type ToolBudgets,
  type TouchListener,
  TurnTrace,
  toolBudgetsFromConfig,
} from "../tools/index.js";
import { parseVirtualPath } from "../tools/resolve.js";
import { place } from "../tools/scope-view.js";
import {
  callPricingOf,
  callRecordFromUsage,
  estimatedCallRecord,
  isEmptyUsage,
  type ModelCallRecord,
  sumCalls,
} from "./cost.js";
import type { RuntimeError, RuntimeEvent, RuntimeFinish, TurnResult } from "./events.js";
import { ProvidersFailedError } from "./failover.js";
import { conversationMessages } from "./history.js";
import { fixedLanguageOf } from "./language.js";
import {
  buildInstructions,
  EMPTY_ANSWER_SENTENCES,
  FORCE_ANSWER_NOTE,
  type Instructions,
  LENGTH_SUFFIX,
  type SystemPrompt,
} from "./prompts.js";
import type { AgentLanguageModel } from "./provider.js";
import { isProviderExhausted } from "./provider-exhaustion.js";
import { buildProviderOptions } from "./provider-options.js";
import { buildScopeBlock } from "./scope-block.js";

/** Separates the text of a later step from text an earlier step produced. */
export const STEP_TEXT_SEPARATOR = "\n\n";

/** Stream failures retried before any output, at most (the AI SDK's `onError` retry). */
const STREAM_RETRIES = 1;

export type AgentRuntimeConfig = Pick<
  ServiceConfig,
  | "llmProviders"
  | "anthropicModel"
  | "anthropicEffort"
  | "anthropicPriceInputPerMtok"
  | "anthropicPriceCacheReadPerMtok"
  | "anthropicPriceCacheWritePerMtok"
  | "anthropicPriceOutputPerMtok"
  | "anthropicLongPromptPriceFactor"
  | "anthropicBudgetWeight"
  | "llmBaseUrl"
  | "llmModel"
  | "llmProviderOptions"
  | "llmCacheControl"
  | "llmReasoningEffort"
  | "llmTimeoutMs"
  | "llmMaxRetries"
  | "turnTimeoutMs"
  | "maxToolSteps"
  | "maxOutputTokens"
  | "maxTurnCostUsd"
  | "conversationContextChars"
  | "llmPriceInputPerMtok"
  | "llmPriceCacheReadPerMtok"
  | "llmPriceCacheWritePerMtok"
  | "llmPriceOutputPerMtok"
> &
  ToolBudgets;

/** The request of a turn before the tool loop appends to it (docs/05 §1.3). */
export type AgentRequest = {
  readonly instructions: Instructions;
  readonly messages: readonly ModelMessage[];
  readonly tools: typeof AGENT_TOOLS;
};

export type AgentTurnInput = {
  readonly view: ScopeView;
  /** The conversation `admitTurn` returned, in `seq` order. */
  readonly history: readonly ConversationMessage[];
  /** The normalised visitor message. */
  readonly message: string;
  /** Source of the OpenRouter `session_id`; `null` sends none. */
  readonly conversationId: string | null;
  /** Visitor disconnect: aborts the model call and a running search. */
  readonly abortSignal?: AbortSignal;
  /** Awaited on the first touch of each project, before the tool result reaches the model. */
  readonly onTouch?: TouchListener;
  /** Per-turn budgets; those of the configuration by default (tests lower them). */
  readonly budgets?: ToolBudgets;
};

/**
 * One tool loop over a request the caller built (the job-offer evidence phase, docs/09 §4.3): the
 * same loop as a chat turn, with its own step bound, deadline, forced-answer note and empty-answer
 * text. `runTurn` is this loop over the chat request of docs/05 §1.
 */
export type AgentLoopInput = {
  readonly view: ScopeView;
  /** The request: `instructions` (nothing variable before the scope block) and messages. */
  readonly request: AgentRequest;
  /** Model steps at most (`stopWhen: isStepCount`); the last one is forced to answer. */
  readonly maxSteps: number;
  /** The AI SDK `timeout.totalMs` of the loop. */
  readonly totalMs: number;
  /** The user-role `[Runtime]` message of a forced answer. */
  readonly forceAnswerNote: string;
  /** Appended when the final step has no text (`finish = 'error'`, `emptyAnswer`). */
  readonly emptyAnswer: string;
  /** Source of the OpenRouter `session_id`; `null` sends none. */
  readonly conversationId: string | null;
  readonly abortSignal?: AbortSignal;
  readonly onTouch?: TouchListener;
  readonly budgets?: ToolBudgets;
};

/** A running turn: its events (iterable once) and its trace (sources, question log). */
export type AgentTurn = AsyncIterable<RuntimeEvent> & {
  readonly trace: TurnTrace;
  readonly request: AgentRequest;
};

export type AgentRuntime = {
  readonly systemPrompt: SystemPrompt;
  readonly model: AgentLanguageModel;
  /** The byte-stable request of `scope` and `history` (no network, no clock). */
  buildRequest(input: {
    readonly version: SnapshotVersion;
    readonly scope: Scope;
    readonly history: readonly ConversationMessage[];
    readonly message: string;
  }): AgentRequest;
  runTurn(input: AgentTurnInput): AgentTurn;
  /** The tool loop over a request the caller built (job offers). */
  runLoop(input: AgentLoopInput): AgentTurn;
};

export type AgentRuntimeDeps = {
  readonly config: AgentRuntimeConfig;
  /** The explicit provider model (`createAgentModel`), or the AI SDK mock model in tests. */
  readonly model: AgentLanguageModel;
  readonly systemPrompt: SystemPrompt;
  /** Every listed provider exhausted: sets the budget flag (`BudgetMirror`). */
  readonly onProviderExhausted?: () => void;
  readonly logger?: Pick<Logger, "warn">;
};

function endsWithWhitespace(text: string): boolean {
  const last = text.at(-1);
  return last !== undefined && /\s/.test(last);
}

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

/** `true` for an error the AI SDK already retried, or one no retry can fix. */
function isFinalError(error: unknown): boolean {
  if (isProviderExhausted(error) || error instanceof ProvidersFailedError) return true;
  if (typeof error === "object" && error !== null && "lastError" in error) return true;
  return APICallError.isInstance(error) && !error.isRetryable;
}

const KNOWN_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOL_NAMES);

/**
 * `true` once `costUsd` reaches `netUsd`. Both are rounded to whole micro-dollars first: a sum of
 * floating-point costs falls just short of a round ceiling (ten calls of 0.05 add up to
 * 0.49999999999999994), and a millionth of a dollar is far below any price the ledger records.
 */
export function reachesSpendNet(costUsd: number, netUsd: number): boolean {
  return Math.round(costUsd * MICRO_USD_PER_USD) >= Math.round(netUsd * MICRO_USD_PER_USD);
}

/** The virtual path a tool call names, normalised, when it lies inside the view. */
export function toolCallPath(view: ScopeView, input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const path = (input as { path?: unknown }).path;
  if (typeof path !== "string") return null;
  const segments = parseVirtualPath(path);
  if (segments === null || place(view, segments) === null) return null;
  return segments.join("/");
}

export function createAgentRuntime(deps: AgentRuntimeDeps): AgentRuntime {
  const { config, model, systemPrompt } = deps;
  const pricing = callPricingOf(config);

  const buildRequest: AgentRuntime["buildRequest"] = (input) =>
    Object.freeze({
      instructions: buildInstructions(systemPrompt, buildScopeBlock(input.version, input.scope)),
      messages: conversationMessages(input.history, input.message, config.conversationContextChars),
      tools: AGENT_TOOLS,
    });

  const runTurn = (input: AgentTurnInput): AgentTurn =>
    runLoop({
      view: input.view,
      request: buildRequest({
        version: input.view.version,
        scope: input.view.scope,
        history: input.history,
        message: input.message,
      }),
      maxSteps: config.maxToolSteps,
      totalMs: config.turnTimeoutMs,
      forceAnswerNote: FORCE_ANSWER_NOTE,
      emptyAnswer: EMPTY_ANSWER_SENTENCES[fixedLanguageOf(input.message)],
      conversationId: input.conversationId,
      ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
      ...(input.onTouch === undefined ? {} : { onTouch: input.onTouch }),
      ...(input.budgets === undefined ? {} : { budgets: input.budgets }),
    });

  const runLoop = (input: AgentLoopInput): AgentTurn => {
    const { request, maxSteps } = input;
    const pendingTouches: RuntimeEvent[] = [];
    const trace = new TurnTrace({
      onTouch: async (projectId, tier) => {
        pendingTouches.push({ type: "tool-touch", projectId, tier });
        await input.onTouch?.(projectId, tier);
      },
    });
    let started = false;

    async function* events(): AsyncGenerator<RuntimeEvent> {
      const internal = new AbortController();
      const signal =
        input.abortSignal === undefined
          ? internal.signal
          : AbortSignal.any([input.abortSignal, internal.signal]);
      const context = createToolContext({
        view: input.view,
        budgets: input.budgets ?? toolBudgetsFromConfig(config),
        trace,
        abortSignal: signal,
        ...(deps.logger === undefined ? {} : { logger: deps.logger }),
      });

      let noteAdded = false;
      let textSeen = false;
      let stepOutputSeen = false;
      let streamRetries = 0;

      // One record per model call, for the ledger and the spend net alike (docs/05 §4, §9.1).
      // `onChunk` sees every part of the stream in order, before the step's `finish-step` part
      // is passed on, so the characters of a step are complete when its record is built; the
      // record is built once, by whichever of `onStepFinish` (awaited by the AI SDK before the next
      // `prepareStep`) and the event consumer reaches the step first, from the same inputs.
      const charsByStep = new Map<number, number>();
      let sdkStep = -1;
      const recordsByStep = new Map<number, ModelCallRecord>();
      const recordOf = (
        index: number,
        usage: LanguageModelUsage | undefined,
        providerMetadata: ProviderMetadata | undefined,
      ): ModelCallRecord => {
        const known = recordsByStep.get(index);
        if (known !== undefined) return known;
        const record =
          usage === undefined || isEmptyUsage(usage)
            ? estimatedCallRecord({
                step: index + 1,
                streamedChars: charsByStep.get(index) ?? 0,
                pricing,
                providerMetadata,
              })
            : callRecordFromUsage({ step: index + 1, usage, providerMetadata, pricing });
        recordsByStep.set(index, record);
        return record;
      };

      // Forcing an answer (docs/05 §4): on the last allowed step, after `budget_exhausted`, or
      // once the spend net is reached. The forced step is the last model call of the loop, and the
      // tools refuse every call from then on, so a provider that answers it with a tool call
      // anyway reads nothing and starts no further call.
      let forcedStep: number | null = null;
      const forceAnswerIfNeeded = (stepNumber: number, messages: ModelMessage[]) => {
        const atLimit = stepNumber === maxSteps - 1;
        let costReached = false;
        if (forcedStep === null) {
          let costUsd = 0;
          for (let index = 0; index < stepNumber; index += 1) {
            costUsd += recordsByStep.get(index)?.costUsd ?? 0;
          }
          costReached = reachesSpendNet(costUsd, config.maxTurnCostUsd);
          if (costReached) {
            deps.logger?.warn(
              { event: "turn_cost_ceiling_reached", steps: stepNumber, costUsd },
              "the turn reached ASKFOLIO_MAX_TURN_COST_USD and is forced to answer",
            );
          }
        }
        if (forcedStep === null && !atLimit && !trace.budgetExhausted && !costReached) return {};
        forcedStep ??= stepNumber;
        trace.closeTools();
        if (noteAdded) return { toolChoice: "none" as const };
        noteAdded = true;
        const note: ModelMessage = { role: "user", content: input.forceAnswerNote };
        return { toolChoice: "none" as const, messages: [...messages, note] };
      };

      const stream = streamText({
        model,
        instructions: [...request.instructions],
        messages: [...request.messages],
        tools: AGENT_TOOLS,
        toolsContext: agentToolsContext(context),
        toolChoice: "auto",
        stopWhen: [
          isStepCount(maxSteps),
          ({ steps }) => forcedStep !== null && steps.length > forcedStep,
        ],
        maxOutputTokens: config.maxOutputTokens,
        toolCallConcurrency: 1,
        prepareStep: ({ stepNumber, messages, steps }) => {
          trace.startStep();
          stepOutputSeen = false;
          // Every finished step has its record (built in `onStepFinish`, awaited before this).
          for (const [index, step] of steps.entries()) {
            recordOf(index, step.usage, step.providerMetadata);
          }
          return forceAnswerIfNeeded(stepNumber, messages);
        },
        maxRetries: config.llmMaxRetries,
        timeout: {
          stepMs: config.llmTimeoutMs,
          firstChunkMs: LLM_FIRST_CHUNK_TIMEOUT_MS,
          chunkMs: LLM_CHUNK_TIMEOUT_MS,
          totalMs: input.totalMs,
        },
        abortSignal: signal,
        providerOptions: buildProviderOptions(config, input.conversationId),
        streamRetries: 0,
        onChunk: ({ chunk }) => {
          if (chunk.type === "start-step") sdkStep += 1;
          const chars =
            chunk.type === "text-delta" || chunk.type === "reasoning-delta"
              ? chunk.text.length
              : chunk.type === "tool-input-delta"
                ? chunk.delta.length
                : 0;
          if (chars > 0) charsByStep.set(sdkStep, (charsByStep.get(sdkStep) ?? 0) + chars);
          if (chunk.type === "text-delta" && chunk.text !== "") textSeen = true;
          if (
            chunk.type === "text-delta" ||
            chunk.type === "reasoning-delta" ||
            chunk.type === "tool-input-start" ||
            chunk.type === "tool-call"
          ) {
            stepOutputSeen = true;
          }
        },
        onStepFinish: (step) => {
          recordOf(step.stepNumber, step.usage, step.providerMetadata);
        },
        onError: ({ error }) => {
          const retry =
            streamRetries < Math.min(STREAM_RETRIES, config.llmMaxRetries) &&
            !textSeen &&
            !stepOutputSeen &&
            !signal.aborted &&
            !isFinalError(error);
          if (!retry) return undefined;
          streamRetries += 1;
          return { retry: true };
        },
      });

      const calls: ModelCallRecord[] = [];
      let text = "";
      let stepText = "";
      let stepOpen = false;
      let lastStepText = "";
      let lastFinishReason: FinishReason | undefined;
      let previousFinishReason: FinishReason | undefined;
      let failure: RuntimeError | undefined;
      let aborted = false;
      let completed = false;

      const flushTouches = function* (): Generator<RuntimeEvent> {
        while (pendingTouches.length > 0) yield pendingTouches.shift() as RuntimeEvent;
      };
      const fail = (error: unknown, kind?: RuntimeError["kind"]): void => {
        if (failure !== undefined) return;
        const exhausted = isProviderExhausted(error);
        if (exhausted) deps.onProviderExhausted?.();
        failure = {
          kind: kind ?? (exhausted ? "provider_exhausted" : "provider"),
          errorClass: errorClassOf(error),
        };
      };

      try {
        try {
          for await (const part of stream.fullStream) {
            yield* flushTouches();
            switch (part.type) {
              case "start-step":
                stepOpen = true;
                stepText = "";
                break;
              case "text-delta": {
                if (part.text === "") break;
                if (stepText === "" && text !== "" && !endsWithWhitespace(text)) {
                  text += STEP_TEXT_SEPARATOR;
                  yield { type: "text-delta", text: STEP_TEXT_SEPARATOR };
                }
                text += part.text;
                stepText += part.text;
                yield { type: "text-delta", text: part.text };
                break;
              }
              case "tool-call":
                if (KNOWN_TOOLS.has(part.toolName)) {
                  yield {
                    type: "tool-call",
                    toolCallId: part.toolCallId,
                    tool: part.toolName as AgentToolName,
                    path: toolCallPath(input.view, part.input),
                  };
                }
                break;
              case "finish-step": {
                const call = recordOf(calls.length, part.usage, part.providerMetadata);
                calls.push(call);
                stepOpen = false;
                previousFinishReason = lastFinishReason;
                lastFinishReason = part.finishReason;
                lastStepText = stepText;
                yield { type: "step-finish", call };
                break;
              }
              case "error":
                fail(part.error);
                break;
              case "abort":
                aborted = true;
                break;
              default:
                break;
            }
          }
        } catch (error) {
          if (signal.aborted) aborted = true;
          else fail(error);
        }
        yield* flushTouches();

        if (stepOpen) {
          // The interrupted call returned no usage: estimate it from what it streamed (§9.1).
          const call = recordOf(calls.length, undefined, undefined);
          calls.push(call);
          yield { type: "step-finish", call };
        }

        let finish: RuntimeFinish;
        let emptyAnswer = false;
        if (aborted && input.abortSignal?.aborted === true) {
          finish = "client_abort";
        } else if (aborted || failure !== undefined) {
          if (aborted) failure ??= { kind: "timeout", errorClass: "TimeoutError" };
          finish = "error";
        } else if (lastStepText.trim() === "") {
          emptyAnswer = true;
          finish = "error";
          const sentence = input.emptyAnswer;
          const delta =
            text === "" || endsWithWhitespace(text)
              ? sentence
              : `${STEP_TEXT_SEPARATOR}${sentence}`;
          text += delta;
          yield { type: "text-delta", text: delta };
        } else if (lastFinishReason === "length") {
          finish = "length";
          text += LENGTH_SUFFIX;
          yield { type: "text-delta", text: LENGTH_SUFFIX };
        } else if (trace.steps >= maxSteps && previousFinishReason === "tool-calls") {
          finish = "step_limit";
        } else {
          finish = "ok";
        }
        if (failure !== undefined) {
          deps.logger?.warn(
            { event: "agent_turn_failed", kind: failure.kind, errorClass: failure.errorClass },
            "the agent turn failed",
          );
        }

        let responseMessages: readonly ModelMessage[] = [];
        if (!aborted && failure === undefined) {
          try {
            responseMessages = Object.freeze([...(await stream.responseMessages)]);
          } catch {
            responseMessages = [];
          }
        }

        const result: TurnResult = Object.freeze({
          finish,
          text,
          emptyAnswer,
          steps: trace.steps,
          toolCalls: trace.toolCalls,
          calls: Object.freeze([...calls]),
          usage: sumCalls(calls),
          ...(finish === "error" && failure !== undefined ? { error: failure } : {}),
          responseMessages,
        });
        completed = true;
        yield { type: "finish", result };
      } finally {
        // The consumer stopped early: stop the model call and any running search.
        if (!completed) internal.abort();
      }
    }

    return {
      trace,
      request,
      [Symbol.asyncIterator]: () => {
        if (started) throw new Error("an agent turn is iterated once");
        started = true;
        return events();
      },
    };
  };

  return { systemPrompt, model, buildRequest, runTurn, runLoop };
}
