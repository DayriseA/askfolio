// One agent turn, independently of HTTP (docs/05-agent-runtime.md §1, §2.4, §4, §9.1):
//
//   streamText({ model, instructions, messages, tools, toolChoice: "auto",
//                stopWhen: isStepCount(ASKFOLIO_MAX_TOOL_STEPS),
//                maxOutputTokens: ASKFOLIO_MAX_OUTPUT_TOKENS, toolCallConcurrency: 1,
//                prepareStep: forceAnswerIfNeeded, maxRetries: ASKFOLIO_LLM_MAX_RETRIES,
//                timeout: { stepMs, firstChunkMs, chunkMs, totalMs }, abortSignal,
//                providerOptions })
//
// - The prompt: `instructions` = segment 1 (`system.md`) + "\n\n" + segment 2 (the scope block),
//   then the replayed history and the visitor message. Nothing variable precedes the scope block
//   (rule 10); the tools are the three module constants of `tools/` and nothing else (rule 2).
// - `prepareStep` starts each step in the turn trace (S79 (g)) and forces an answer on the last
//   allowed step (`stepNumber === maxSteps - 1`) or right after `budget_exhausted`:
//   `toolChoice: "none"` plus the `[Runtime]` user-role message, added once.
// - The answer is the concatenation of every text delta. A final step cut by the output cap
//   (`finishReason: "length"`) gets a trailing ` …`; a final step with no text is replaced by the
//   fixed sentence (`finish = 'error'`), in the language of the visitor's message; both are
//   emitted as text deltas too, so the final text equals the concatenated deltas (S22).
// - Retries: request failures are retried by the AI SDK (`maxRetries`, 429 and 5xx); the
//   dead-socket retry is `resilientFetch`'s. A step whose response stream fails before it produced
//   any output is retried once (`streamRetries: 0` with `onError`), never once text was produced.
// - A provider HTTP 402 sets the provider-402 budget flag (task 15) and ends the turn.
// - Aborting the signal stops the stream; the turn ends with `client_abort` and the calls seen so
//   far, the interrupted one estimated from its streamed characters (§9.1). A timeout ends it with
//   `error` (`timeout`).
//
// Decision (S80 (a), (g), (h)): see `working_docs/backlog/00-spec-feedback.md`.
import {
  AGENT_TOOL_NAMES,
  type AgentToolName,
  type ConversationMessage,
  LLM_CHUNK_TIMEOUT_MS,
  LLM_FIRST_CHUNK_TIMEOUT_MS,
  type Scope,
  type ServiceConfig,
} from "@askfolio/shared";
import { APICallError, type FinishReason, isStepCount, type ModelMessage, streamText } from "ai";
import type { Logger } from "../logger.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import { llmPricesOf } from "../state/cost.js";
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
  callRecordFromUsage,
  estimatedCallRecord,
  isEmptyUsage,
  type ModelCallRecord,
  sumCalls,
} from "./cost.js";
import type { RuntimeError, RuntimeEvent, RuntimeFinish, TurnResult } from "./events.js";
import { conversationMessages } from "./history.js";
import { fixedLanguageOf } from "./language.js";
import {
  buildInstructions,
  EMPTY_ANSWER_SENTENCES,
  FORCE_ANSWER_NOTE,
  LENGTH_SUFFIX,
  type SystemPrompt,
} from "./prompts.js";
import type { AgentLanguageModel } from "./provider.js";
import { buildProviderOptions } from "./provider-options.js";
import { buildScopeBlock } from "./scope-block.js";

/** Separates the text of a later step from text an earlier step produced (S80 (g)). */
export const STEP_TEXT_SEPARATOR = "\n\n";

/** Stream failures retried before any output, at most (the AI SDK's `onError` retry). */
const STREAM_RETRIES = 1;

/** Error causes inspected for an HTTP 402 below an error. */
const MAX_CAUSE_DEPTH = 6;

export type AgentRuntimeConfig = Pick<
  ServiceConfig,
  | "llmBaseUrl"
  | "llmModel"
  | "llmProviderOptions"
  | "llmCacheControl"
  | "llmTimeoutMs"
  | "llmMaxRetries"
  | "turnTimeoutMs"
  | "maxToolSteps"
  | "maxOutputTokens"
  | "conversationContextChars"
  | "llmPriceInputPerMtok"
  | "llmPriceCacheReadPerMtok"
  | "llmPriceCacheWritePerMtok"
  | "llmPriceOutputPerMtok"
> &
  ToolBudgets;

/** The request of a turn before the tool loop appends to it (docs/05 §1.3). */
export type AgentRequest = {
  readonly instructions: string;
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
  /** A provider HTTP 402: sets the provider-402 budget flag (`BudgetMirror`). */
  readonly onProviderExhausted?: () => void;
  readonly logger?: Pick<Logger, "warn">;
};

type ErrorLike = { statusCode?: unknown; cause?: unknown; errors?: unknown; lastError?: unknown };

/** `true` when an HTTP 402 is in `error`, a `RetryError`'s errors or a `cause` chain. */
export function isProvider402(error: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value: error, depth: 0 }];
  while (pending.length > 0) {
    const { value, depth } = pending.pop() as { value: unknown; depth: number };
    if (typeof value !== "object" || value === null || depth > MAX_CAUSE_DEPTH) continue;
    const candidate = value as ErrorLike;
    if (APICallError.isInstance(value) && value.statusCode === 402) return true;
    for (const inner of [candidate.cause, candidate.lastError]) {
      if (inner !== undefined) pending.push({ value: inner, depth: depth + 1 });
    }
    if (Array.isArray(candidate.errors)) {
      for (const inner of candidate.errors) pending.push({ value: inner, depth: depth + 1 });
    }
  }
  return false;
}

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
  if (isProvider402(error)) return true;
  if (typeof error === "object" && error !== null && "lastError" in error) return true;
  return APICallError.isInstance(error) && !error.isRetryable;
}

const KNOWN_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOL_NAMES);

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
  const prices = llmPricesOf(config);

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
      const forceAnswerIfNeeded = (stepNumber: number, messages: ModelMessage[]) => {
        const atLimit = stepNumber === maxSteps - 1;
        if (!atLimit && !trace.budgetExhausted) return {};
        if (noteAdded) return { toolChoice: "none" as const };
        noteAdded = true;
        const note: ModelMessage = { role: "user", content: input.forceAnswerNote };
        return { toolChoice: "none" as const, messages: [...messages, note] };
      };

      const stream = streamText({
        model,
        instructions: request.instructions,
        messages: [...request.messages],
        tools: AGENT_TOOLS,
        toolsContext: agentToolsContext(context),
        toolChoice: "auto",
        stopWhen: isStepCount(maxSteps),
        maxOutputTokens: config.maxOutputTokens,
        toolCallConcurrency: 1,
        prepareStep: ({ stepNumber, messages }) => {
          trace.startStep();
          stepOutputSeen = false;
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
      let stepChars = 0;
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
        const exhausted = isProvider402(error);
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
                stepChars = 0;
                break;
              case "text-delta": {
                if (part.text === "") break;
                if (stepText === "" && text !== "" && !endsWithWhitespace(text)) {
                  text += STEP_TEXT_SEPARATOR;
                  yield { type: "text-delta", text: STEP_TEXT_SEPARATOR };
                }
                text += part.text;
                stepText += part.text;
                stepChars += part.text.length;
                yield { type: "text-delta", text: part.text };
                break;
              }
              case "reasoning-delta":
                stepChars += part.text.length;
                break;
              case "tool-input-delta":
                stepChars += part.delta.length;
                break;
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
                const step = calls.length + 1;
                const call = isEmptyUsage(part.usage)
                  ? estimatedCallRecord({
                      step,
                      model: config.llmModel,
                      streamedChars: stepChars,
                      prices,
                    })
                  : callRecordFromUsage({
                      step,
                      model: config.llmModel,
                      usage: part.usage,
                      providerMetadata: part.providerMetadata,
                      prices,
                    });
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
          const call = estimatedCallRecord({
            step: calls.length + 1,
            model: config.llmModel,
            streamedChars: stepChars,
            prices,
          });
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
