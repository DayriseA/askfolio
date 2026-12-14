// The runtime event stream of one agent turn: what the tool loop reports, in order, to
// the chat and job-offer endpoints, which map it to SSE, validation and
// persistence. No HTTP or SSE knowledge here.
//
//   text-delta    model text as it arrives, plus the text the runtime adds (the ` …` suffix of a
//                 length-capped answer, the empty-answer sentence), so the final text always
//                 equals the concatenation of the deltas
//   tool-call     a call of one of the three tools, with the virtual path it names when that path
//                 is inside the view (file names only, never content)
//   step-finish   the usage and cost record of one model call
//   finish        the last event: the final text, why the turn ended, steps, tool calls and calls
import type { AgentToolName, TurnFinish } from "@askfolio/shared";
import type { ModelMessage } from "ai";
import type { TokenUsage } from "../state/cost.js";
import type { ModelCallRecord } from "./cost.js";

/** Why a turn ended; `off_topic` is decided by the caller from the delivered text. */
export type RuntimeFinish = Exclude<TurnFinish, "off_topic">;

/** What made a turn end with `error`. */
export type RuntimeErrorKind =
  /** A model step or the turn exceeded its timeout. */
  | "timeout"
  /**
   * Every listed provider is exhausted: each refused with its exhaustion signal (key limit,
   * balance or spend limit), or was already marked exhausted for the day (the budget flag is set;
   * `ProvidersExhaustedError`, `provider-exhaustion.ts`).
   */
  | "provider_exhausted"
  /** Any other provider or network failure. */
  | "provider";

export type RuntimeError = {
  readonly kind: RuntimeErrorKind;
  /** The error class name, for logs; never a message or a body. */
  readonly errorClass: string;
};

export type TurnResult = {
  readonly finish: RuntimeFinish;
  /** The answer: the concatenation of every `text-delta` of the turn. */
  readonly text: string;
  /**
   * `true` when the final step wrote no text (finish `error`); `text` then ends with the fixed
   * empty-answer sentence, when the loop was given one.
   */
  readonly emptyAnswer: boolean;
  /** Model steps started. */
  readonly steps: number;
  /** Tool calls received, refused ones included. */
  readonly toolCalls: number;
  /** One record per model call, in order; usage seen so far when the turn was aborted. */
  readonly calls: readonly ModelCallRecord[];
  /** Totals of `calls`. */
  readonly usage: TokenUsage & { readonly costUsd: number };
  /** Set when `finish` is `error` for another reason than an empty answer. */
  readonly error?: RuntimeError;
  /**
   * The messages the turn's model calls produced, in order: assistant messages (tool calls, text)
   * and tool results. The rewrite of the validation layer replays them (docs/05 §5.5);
   * empty when the turn was aborted or failed (an empty answer keeps them).
   */
  readonly responseMessages: readonly ModelMessage[];
};

export type RuntimeEvent =
  | { readonly type: "text-delta"; readonly text: string }
  | {
      readonly type: "tool-call";
      readonly toolCallId: string;
      readonly tool: AgentToolName;
      /** The normalised virtual path the call names, when it lies inside the view. */
      readonly path: string | null;
    }
  | { readonly type: "step-finish"; readonly call: ModelCallRecord }
  | { readonly type: "finish"; readonly result: TurnResult };
