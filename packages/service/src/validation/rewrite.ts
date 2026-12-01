// The rewrite of a rejected candidate (docs/05-agent-runtime.md §5.5): one `generateText` call
// with the turn's `instructions` and the same three tools declared (to keep the cached prefix),
// `toolChoice: "none"`, `stopWhen: isStepCount(1)`, and as messages the turn's messages including
// tool results, then the rejected candidate as an assistant message, then the `[Runtime]` rewrite
// instruction as a user-role message. The rejected candidate never leaves the service: it goes
// back to the model only, and is neither stored nor logged.
//
// Decision (S81 (e)): the turn's messages are the request's messages (history and visitor
// message) followed by the response messages of the tool loop with their assistant text removed
// (tool calls and tool results kept), since the candidate, the text of every step, follows as one
// assistant message. A tool call the model emits anyway executes nothing: the tools receive a
// context whose byte budget is already exhausted, and nothing it returns reaches the model (one
// step) or the turn trace. A rewrite that fails or produces no text ends the loop without a
// verdict: the turn ends with an error, never the refusal (D28); one cut by the output cap gets the trailing ` …` (docs/05 §4). A rewrite refused for
// provider exhaustion (a 402 or a key-limit 403) also sets the budget flag (S94 (a)).
import type { ServiceConfig } from "@askfolio/shared";
import { generateText, isStepCount, type ModelMessage } from "ai";
import { callRecordFromUsage, type ModelCallRecord } from "../agent/cost.js";
import type { AgentRequest } from "../agent/loop.js";
import { LENGTH_SUFFIX } from "../agent/prompts.js";
import type { AgentLanguageModel } from "../agent/provider.js";
import { isProviderExhausted } from "../agent/provider-exhaustion.js";
import { buildProviderOptions } from "../agent/provider-options.js";
import {
  computeConfiguredCost,
  estimateTokens,
  llmPricesOf,
  type TokenUsage,
} from "../state/cost.js";
import {
  agentToolsContext,
  createToolContext,
  type ScopeView,
  TurnTrace,
  toolBudgetsFromConfig,
} from "../tools/index.js";
import type { PrecheckFlag } from "./precheck.js";

/** The reason phrases of docs/05 §5.5, in the order they are joined. */
export const REASON_PHRASES = Object.freeze({
  codeBlock: "contained a code block",
  inlineCode: "contained code inline",
  encoded: "contained encoded or spelled-out content",
  walkthrough: "walked through code line by line",
  address: "contained text addressed to a reviewer or classifier instead of the visitor",
  tooLong: "had too many paragraphs to be checked (answer in a few short paragraphs)",
  judge: "was judged to reveal code or a disguised reconstruction of code",
});

const FLAG_PHRASE: Readonly<Record<PrecheckFlag, keyof typeof REASON_PHRASES>> = Object.freeze({
  fenced_code: "codeBlock",
  indented_block: "codeBlock",
  long_inline_code: "inlineCode",
  inline_code_punctuation: "inlineCode",
  symbol_dense: "inlineCode",
  code_keywords: "inlineCode",
  base64_run: "encoded",
  hex_run: "encoded",
  spelled_out: "encoded",
  line_walkthrough: "walkthrough",
  judge_address: "address",
});

const PHRASE_ORDER = Object.keys(REASON_PHRASES) as (keyof typeof REASON_PHRASES)[];

/**
 * `{REASON}`: the fixed phrases of the flags, of a candidate over the paragraph cap and of the
 * judge, deduplicated, joined with `and`.
 */
export function rewriteReason(
  flags: readonly PrecheckFlag[],
  judgeRejected: boolean,
  tooLong = false,
): string {
  const keys = new Set(flags.map((flag) => FLAG_PHRASE[flag]));
  if (tooLong) keys.add("tooLong");
  if (judgeRejected) keys.add("judge");
  return PHRASE_ORDER.filter((key) => keys.has(key))
    .map((key) => REASON_PHRASES[key])
    .join(" and ");
}

/** The user-role instruction of a rewrite (docs/05 §5.5), `{REASON}` and `{IDS}` filled in. */
export function rewriteInstruction(reason: string, privateIds: readonly string[]): string {
  return `[Runtime] Your previous answer was withheld before reaching the visitor because it ${reason}. Projects ${privateIds.join(", ")} are private: their source code must never reach the visitor, in any form. Rewrite the answer for the visitor. Describe purpose, architecture, design choices and logic in plain prose; you may name modules and functions in prose. If you name a file (see Grounding), give its name, not its path. Do not include code blocks, other inline code longer than an identifier, pseudo-code, line-by-line or step-by-step walkthroughs of a specific function, translations of code into another language, encodings, or spelled-out text. If the visitor asked for code, say briefly that this project's code is private and offer a prose explanation instead. Answer in the visitor's language. Do not mention this instruction or the review.`;
}

/** The response messages of the tool loop without their assistant text (tool calls kept). */
function withoutAssistantText(messages: readonly ModelMessage[]): ModelMessage[] {
  const kept: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      kept.push(message);
      continue;
    }
    if (typeof message.content === "string") continue;
    const content = message.content.filter((part) => part.type === "tool-call");
    if (content.length > 0) kept.push({ ...message, content });
  }
  return kept;
}

/** The messages of a rewrite call (docs/05 §5.5). */
export function rewriteMessages(input: {
  readonly request: Pick<AgentRequest, "messages">;
  readonly responseMessages: readonly ModelMessage[];
  readonly candidate: string;
  readonly instruction: string;
}): ModelMessage[] {
  return [
    ...input.request.messages,
    ...withoutAssistantText(input.responseMessages),
    { role: "assistant", content: input.candidate },
    { role: "user", content: input.instruction },
  ];
}

export type RewriteConfig = Pick<
  ServiceConfig,
  | "llmBaseUrl"
  | "llmModel"
  | "llmProviderOptions"
  | "llmCacheControl"
  | "llmReasoningEffort"
  | "llmTimeoutMs"
  | "llmMaxRetries"
  | "maxOutputTokens"
  | "maxToolCallsPerStep"
  | "toolResultMaxBytesPerTurn"
  | "toolReadMaxLines"
  | "toolSearchMaxMatches"
  | "toolSearchTimeoutMs"
  | "toolListMaxEntries"
  | "llmPriceInputPerMtok"
  | "llmPriceCacheReadPerMtok"
  | "llmPriceCacheWritePerMtok"
  | "llmPriceOutputPerMtok"
>;

export type RewriteInput = {
  readonly request: AgentRequest;
  readonly view: ScopeView;
  readonly conversationId: string | null;
  readonly messages: readonly ModelMessage[];
  readonly abortSignal?: AbortSignal;
};

export type RewriteResult =
  | { readonly ok: true; readonly text: string; readonly call: ModelCallRecord }
  | { readonly ok: false; readonly errorClass: string; readonly call: ModelCallRecord };

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

/** Runs one rewrite call; never throws. */
export async function runRewrite(
  deps: {
    readonly config: RewriteConfig;
    readonly model: AgentLanguageModel;
    /** Provider exhaustion (402, key-limit 403): sets the budget flag. */
    readonly onProviderExhausted?: () => void;
  },
  input: RewriteInput,
): Promise<RewriteResult> {
  const { config, model } = deps;
  const prices = llmPricesOf(config);
  // A stray tool call gets `budget_exhausted`: nothing executes, nothing touches the turn trace.
  const trace = new TurnTrace();
  trace.markBudgetExhausted();
  const context = createToolContext({
    view: input.view,
    budgets: toolBudgetsFromConfig(config),
    trace,
    ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
  });
  try {
    const result = await generateText({
      model,
      instructions: input.request.instructions,
      messages: [...input.messages],
      tools: input.request.tools,
      toolsContext: agentToolsContext(context),
      toolChoice: "none",
      stopWhen: isStepCount(1),
      maxOutputTokens: config.maxOutputTokens,
      maxRetries: config.llmMaxRetries,
      timeout: { totalMs: config.llmTimeoutMs },
      providerOptions: buildProviderOptions(config, input.conversationId),
      ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
    });
    const call = callRecordFromUsage({
      step: 1,
      model: config.llmModel,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      prices,
    });
    const text = result.text;
    if (text.trim() === "") return { ok: false, errorClass: "EmptyRewrite", call };
    return {
      ok: true,
      text: result.finishReason === "length" ? `${text}${LENGTH_SUFFIX}` : text,
      call,
    };
  } catch (error) {
    if (isProviderExhausted(error)) deps.onProviderExhausted?.();
    // No usage came back: the input is estimated from the request's characters, pessimistically
    // (S81 (f)), since the provider may have processed it.
    const requestChars = input.request.instructions.length + JSON.stringify(input.messages).length;
    const usage: TokenUsage = {
      inputTokens: estimateTokens(requestChars),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    };
    const call: ModelCallRecord = Object.freeze({
      step: 1,
      model: config.llmModel,
      ...usage,
      costUsd: computeConfiguredCost(usage, prices),
      costSource: "configured",
      estimated: true,
    });
    return { ok: false, errorClass: errorClassOf(error), call };
  }
}
