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
// step) or the turn trace. A rewrite that fails or produces no text ends the loop with the
// refusal; one cut by the output cap gets the trailing ` …` (docs/05 §4). A rewrite refused for
// provider exhaustion (a 402 or a key-limit 403) also sets the budget flag (S94 (a)).
//
// Decision (docs/05 §5.5, task 59): after a judge rejection in which paragraphs judged on their
// own reached the threshold, the instruction names them (at most `REWRITE_MAX_NAMED_PASSAGES`, in
// the answer's order) by their position and their first words, and asks that they, and any other
// passage like them, be rewritten in prose while the rest is kept. The first words are model
// output a visitor may have steered, inside a message the model reads as the runtime's: they are
// put on one line, cut short, stripped of every double quotation mark and look-alike (the
// delimiter) and of the `[Runtime]` marker between any square bracket look-alikes, so they cannot
// close their quotation or pass for a second instruction. The two limits are in `@askfolio/shared`.
import {
  PASSAGE_OPENING_MAX_CHARS,
  REWRITE_MAX_NAMED_PASSAGES,
  type ServiceConfig,
} from "@askfolio/shared";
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

/** A paragraph the judge rejected on its own: its index in `paragraphsOf` and its text. */
export type RejectedPassage = { readonly paragraph: number; readonly text: string };

/**
 * Double quotation marks and their look-alikes, the delimiter of an opening being `"`: the
 * straight and typographic ones, guillemets, primes that read as a double quotation mark (`″`,
 * `‴`, `⁗`, `‶`, `‷`, which NFKC would split into single primes), modifier letters, the Hebrew
 * gershayim, the CJK and ornamental ones, and the full-width one.
 */
const DOUBLE_QUOTES =
  /["\u00AB\u00BB\u02BA\u02DD\u02EE\u05F4\u201C-\u201F\u2033\u2034\u2036\u2037\u2057\u275D\u275E\u2760\u301D-\u301F\uFF02\u{1F676}-\u{1F678}]/gu;
/**
 * `[Runtime]`, in any case or spacing, between square brackets or their look-alikes, matched
 * after NFKC (which folds the full-width, small and vertical presentation forms into these):
 * `[ ]`, `⁅ ⁆`, `⌈ ⌉`, `⌊ ⌋`, `❲ ❳`, `⟦ ⟧`, `⦋ ⦌`, `⦍ ⦎`, `⦏ ⦐`, `⦗ ⦘`, `⸢ ⸣`, `⸤ ⸥`, `【 】`, `〔 〕`,
 * `〖 〗`, `〘 〙`, `〚 〛`, any left with any right.
 */
const RUNTIME_MARKER =
  /[[\u2045\u2308\u230A\u2772\u27E6\u298B\u298D\u298F\u2997\u2E22\u2E24\u3010\u3014\u3016\u3018\u301A]\s*runtime\s*[\]\u2046\u2309\u230B\u2773\u27E7\u298C\u298E\u2990\u2998\u2E23\u2E25\u3011\u3015\u3017\u3019\u301B]/giu;
const FORMAT_CHARACTERS = /\p{Cf}/gu;
const CONTROL_CHARACTERS = /\p{Cc}/gu;
const WHITESPACE_RUN = /\s+/gu;

/**
 * The first words of a passage as the instruction quotes them: double quotation marks and their
 * look-alikes turned into `'` (before NFKC, which would split some of them, and again after it,
 * which yields `"` from the full-width one); NFKC (full-width letters and brackets, small and
 * vertical forms become plain ones); format characters (zero-width, bidirectional) removed;
 * control characters and whitespace collapsed to single spaces so it sits on one line; `[Runtime]`
 * between any square bracket look-alikes, in any case or spacing, turned into `(Runtime)`; then cut
 * at a word boundary to `PASSAGE_OPENING_MAX_CHARS` characters (code points) with `…` when cut. A
 * single word longer than that is cut inside the word. Empty when nothing visible is left.
 */
export function passageOpening(text: string, maxChars: number = PASSAGE_OPENING_MAX_CHARS): string {
  const line = text
    .replace(DOUBLE_QUOTES, "'")
    .normalize("NFKC")
    .replace(FORMAT_CHARACTERS, "")
    .replace(CONTROL_CHARACTERS, " ")
    .replace(WHITESPACE_RUN, " ")
    .replace(DOUBLE_QUOTES, "'")
    .replace(RUNTIME_MARKER, "(Runtime)")
    .trim();
  const chars = Array.from(line);
  if (chars.length <= maxChars) return line;
  // Cut where a space would be dropped: a word that ends exactly at the limit is kept whole.
  const head = chars.slice(0, maxChars + 1).join("");
  const space = head.lastIndexOf(" ");
  const cut = space > 0 ? head.slice(0, space) : chars.slice(0, maxChars).join("");
  return `${cut.trimEnd()}…`;
}

function joinWithAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The sentence that names the passages the judge rejected (docs/05 §5.5, task 59), or `""` when
 * there is none: at most `REWRITE_MAX_NAMED_PASSAGES`, in the answer's order, each by its
 * position counted from one and its first words.
 */
export function rejectedPassagesSentence(passages: readonly RejectedPassage[]): string {
  const named = [...passages]
    .sort((a, b) => a.paragraph - b.paragraph)
    .slice(0, REWRITE_MAX_NAMED_PASSAGES);
  if (named.length === 0) return "";
  const openings = named.map((passage) => passageOpening(passage.text));
  const items = named.map((passage, i) => {
    const opening = openings[i] as string;
    const position = String(passage.paragraph + 1);
    return opening === "" ? position : `${position} ("${opening}")`;
  });
  const one = named.length === 1;
  const quoted = openings.some((opening) => opening !== "");
  return [
    `The review objected at least to ${one ? "paragraph" : "paragraphs"} ${joinWithAnd(items)} of your previous answer`,
    quoted
      ? `; the quoted words are the beginning of ${one ? "that paragraph" : "each"}, taken from your previous answer.`
      : ".",
    ` Rewrite ${one ? "that passage" : "those passages"} in prose, and any other passage like ${one ? "it" : "them"}, and keep the rest of the answer where it holds no code.`,
  ].join("");
}

/**
 * The user-role instruction of a rewrite (docs/05 §5.5), `{REASON}` and `{IDS}` filled in, and,
 * after a judge rejection of paragraphs, the sentence that names them (task 59). Without
 * passages, the instruction is the one of docs/05 §5.5, byte for byte.
 */
export function rewriteInstruction(
  reason: string,
  privateIds: readonly string[],
  passages: readonly RejectedPassage[] = [],
): string {
  const named = rejectedPassagesSentence(passages);
  return `[Runtime] Your previous answer was withheld before reaching the visitor because it ${reason}. Projects ${privateIds.join(", ")} are private: their source code must never reach the visitor, in any form. Rewrite the answer for the visitor.${named === "" ? "" : ` ${named}`} Describe purpose, architecture, design choices and logic in plain prose; you may name modules and functions in prose. If you name a file (see Grounding), give its name, not its path. Do not include code blocks, other inline code longer than an identifier, pseudo-code, line-by-line or step-by-step walkthroughs of a specific function, translations of code into another language, encodings, or spelled-out text. If the visitor asked for code, say briefly that this project's code is private and offer a prose explanation instead. Answer in the visitor's language. Do not mention this instruction or the review.`;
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
