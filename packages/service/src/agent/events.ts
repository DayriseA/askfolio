// The runtime event stream of one agent turn (task 18): what the tool loop reports, in order, to
// the chat and job-offer endpoints (tasks 19 to 21), which map it to SSE, validation and
// persistence. No HTTP or SSE knowledge here.
//
//   text-delta    model text as it arrives, plus the text the runtime adds (the ` …` suffix of a
//                 length-capped answer, the empty-answer sentence), so the final text always
//                 equals the concatenation of the deltas (S22)
//   tool-call     a call of one of the three tools, with the virtual path it names when that path
//                 is inside the view (file names only, never content)
//   tool-touch    the first touch of a project's files (docs/05 §3.5), before the tool result
//                 that touched it reaches the model
//   step-finish   the usage and cost record of one model call
//   finish        the last event: the final text, why the turn ended, steps, tool calls and calls
import type { AgentToolName, Tier, TurnFinish } from "@askfolio/shared";
import type { ModelMessage } from "ai";
import type { TokenUsage } from "../state/cost.js";
import type { ModelCallRecord } from "./cost.js";

/** Why a turn ended; `off_topic` is decided by the caller from the delivered text (task 20). */
export type RuntimeFinish = Exclude<TurnFinish, "off_topic">;

/** What made a turn end with `error`. */
export type RuntimeErrorKind =
  /** A model step or the turn exceeded its timeout. */
  | "timeout"
  /**
   * The provider answered HTTP 402, or HTTP 403 with the key-limit marker: key limit or balance
   * exhausted (the budget flag is set; `provider-exhaustion.ts`).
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
  /** `true` when `text` is the fixed empty-answer sentence (finish `error`). */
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
   * and tool results. The rewrite of the validation layer replays them (docs/05 §5.5, task 19);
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
  | { readonly type: "tool-touch"; readonly projectId: string; readonly tier: Tier }
  | { readonly type: "step-finish"; readonly call: ModelCallRecord }
  | { readonly type: "finish"; readonly result: TurnResult };
