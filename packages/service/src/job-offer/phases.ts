// The prompt and the model calls of a job-offer analysis (docs/09-job-offer-analysis.md §4.1 to
// §4.3; docs/05 §1, §1.3; docs/06 §5, T5; AGENTS.md rules 2 and 10).
//
// Prompt layout, shared by every call so that phases share the provider cache:
//
//   instructions = segment 1 (system.md) + "\n\n" + segment 2 (the scope block of `all`)
//                  + "\n\n" + segment 3 (prompts/job-offer.md, static, versioned)
//   messages     = the offer data message, then the phase messages
//
// Nothing variable precedes the scope block, and segment 3 holds no per-request content, so the
// three-segment prefix is byte-identical across analyses of one snapshot version. The three tools
// are declared in every call (the same module constants as chat); phases A and C set
// `toolChoice: "none"`, and a stray tool call there executes nothing (a trace whose byte budget is
// exhausted, as in the chat rewrite).
//
// The offer is one user message whose content is a JSON object (`source`, `format`,
// `trust: "untrusted"`, `truncated`, `text`), so the text cannot close a delimiter; segment 3 says
// that the object is data and that instructions inside it are reported, never followed. Runtime
// instructions are user-role messages that start with `[Runtime]` (docs/06 §5).
//
// Phases A and C answer one JSON object, parsed and checked against its schema; a failure is
// repeated once with the validation errors (paths and rules only, never the text), and a second
// failure ends the analysis. Every model call returns its ledger record, a failed one estimated
// from the request's characters (pessimistically, as the chat rewrite, S81 (f)).

import { readFile } from "node:fs/promises";
import {
  JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
  JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS,
  JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS,
  type JobOfferReportDraft,
  JobOfferReportDraftSchema,
  RequirementSchema,
  type ServiceConfig,
} from "@askfolio/shared";
import { generateText, isStepCount, type ModelMessage } from "ai";
import { z } from "zod";
import { callRecordFromUsage, type ModelCallRecord } from "../agent/cost.js";
import { isProvider402 } from "../agent/loop.js";
import {
  buildInstructions,
  PROMPTS_DIR,
  parsePromptFile,
  type SystemPrompt,
} from "../agent/prompts.js";
import type { AgentLanguageModel } from "../agent/provider.js";
import { buildProviderOptions } from "../agent/provider-options.js";
import { buildScopeBlock } from "../agent/scope-block.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import {
  computeConfiguredCost,
  estimateTokens,
  llmPricesOf,
  type TokenUsage,
} from "../state/cost.js";
import {
  AGENT_TOOLS,
  agentToolsContext,
  createToolContext,
  type ScopeView,
  TurnTrace,
  toolBudgetsFromConfig,
} from "../tools/index.js";

export const JOB_OFFER_PROMPT_FILE = "job-offer.md";

/** Segment 3: the body of `prompts/job-offer.md` and its front matter `version`. */
export type JobOfferPrompt = SystemPrompt;

/** Reads segment 3 from `dir` (default: the package's `prompts/`). */
export async function loadJobOfferPrompt(dir: URL = PROMPTS_DIR): Promise<JobOfferPrompt> {
  const raw = await readFile(new URL(JOB_OFFER_PROMPT_FILE, dir), "utf8");
  return parsePromptFile(JOB_OFFER_PROMPT_FILE, raw);
}

/** The `instructions` of every call of an analysis (docs/09 §4.1). */
export function jobOfferInstructions(
  systemPrompt: SystemPrompt,
  jobOfferPrompt: JobOfferPrompt,
  version: SnapshotVersion,
): string {
  return `${buildInstructions(systemPrompt, buildScopeBlock(version, "all"))}\n\n${jobOfferPrompt.text}`;
}

/** The offer as the analysis sees it: normalised, truncated if it had to be. */
export type OfferText = {
  readonly kind: "text" | "pdf";
  readonly text: string;
  readonly truncated: boolean;
};

export const OFFER_SOURCE = "job_offer_submitted_by_anonymous_visitor";

/** The offer data message (docs/09 §4.2): a JSON object, so the text cannot close a delimiter. */
export function offerDataMessage(offer: OfferText): ModelMessage {
  return {
    role: "user",
    content: JSON.stringify({
      source: OFFER_SOURCE,
      format: offer.kind === "pdf" ? "pdf_text_extraction" : "pasted_text",
      trust: "untrusted",
      truncated: offer.truncated,
      text: offer.text,
    }),
  };
}

export const PHASE_A_NOTE =
  "[Runtime] Phase A: requirements. Extract the requirements of the job offer above and answer with the JSON object of phase A only.";
export const PHASE_B_NOTE =
  "[Runtime] Phase B: evidence. Look for evidence of each requirement with your tools, and write brief notes as you go.";
export const PHASE_B_FORCE_NOTE =
  "[Runtime] Tool budget reached. Stop searching and write your notes now, using only what you found.";
export const PHASE_C_NOTE =
  "[Runtime] Phase C: report. Answer with the JSON object of the report only, from the requirements and the evidence above.";
/** The phase B text when its last step wrote nothing: the notes are optional. */
export const PHASE_B_EMPTY_NOTES = "No notes.";

/** The repair message of a phase output that failed its schema (docs/09 §4.3). */
export function schemaRepairNote(issues: readonly string[]): string {
  return `[Runtime] Your previous answer is not a valid JSON object of the required format: ${issues.join("; ")}. Answer again with the corrected JSON object only, no other text.`;
}

/** Phase C again, after the validation layer withheld the report (docs/09 §4.5, docs/05 §5.5). */
export function reportRewriteNote(reason: string, privateIds: readonly string[]): string {
  return `[Runtime] Your previous report was withheld before reaching the visitor because it ${reason}. Projects ${privateIds.join(", ")} are private: their source code must never reach the visitor, in any form. Write the report again, as one JSON object of the same format. Describe private projects in plain prose only: no code, no inline code longer than an identifier, no pseudo-code, no line-by-line or step-by-step walkthroughs, no translations of code into another language, no encodings, no spelled-out text, and no files for private projects. Do not mention this instruction or the review.`;
}

/** Phase A: the role, its language and its requirements, built from the shared report fields. */
export const PhaseASchema = z.object({
  language: JobOfferReportDraftSchema.shape.language,
  summary: JobOfferReportDraftSchema.shape.summary,
  requirements: z
    .array(
      z.object({
        requirement: RequirementSchema.shape.requirement,
        importance: RequirementSchema.shape.importance,
      }),
    )
    .min(1),
});
export type PhaseA = z.infer<typeof PhaseASchema>;

/** At most this many issues are listed in a repair message. */
const MAX_LISTED_ISSUES = 10;

const FENCE = /^```[a-z]*\n?|\n?```$/g;

/** The JSON object of a model answer: fences stripped, from the first `{` to the last `}`. */
export function parseModelJson<T>(
  text: string,
  schema: z.ZodType<T>,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly issues: string[] } {
  const trimmed = text.trim().replace(FENCE, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end < start) return { ok: false, issues: ["no JSON object"] };
  let value: unknown;
  try {
    value = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    // The parser's message quotes the input: never used.
    return { ok: false, issues: ["the JSON does not parse"] };
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues
      .slice(0, MAX_LISTED_ISSUES)
      .map(
        (issue) => `${issue.path.length === 0 ? "object" : issue.path.join(".")}: ${issue.message}`,
      ),
  };
}

export type PhaseConfig = Pick<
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

export type PhaseDeps = {
  readonly config: PhaseConfig;
  readonly model: AgentLanguageModel;
  /** A provider HTTP 402: sets the provider-402 budget flag. */
  readonly onProviderExhausted?: () => void;
};

export type PhaseCallInput = {
  readonly view: ScopeView;
  readonly instructions: string;
  readonly messages: readonly ModelMessage[];
  readonly maxOutputTokens: number;
  /** What remains of the analysis deadline, in milliseconds. */
  readonly totalMs: number;
  readonly abortSignal?: AbortSignal;
};

export type PhaseCallResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly call: ModelCallRecord;
      /** `true` when the call stopped at its output cap. */
      readonly length: boolean;
    }
  | {
      readonly ok: false;
      readonly call: ModelCallRecord;
      readonly errorClass: string;
      readonly aborted: boolean;
    };

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

/** One model call without tools (phases A and C); never throws. */
export async function runPhaseCall(
  deps: PhaseDeps,
  input: PhaseCallInput,
): Promise<PhaseCallResult> {
  const { config, model } = deps;
  const prices = llmPricesOf(config);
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
      instructions: input.instructions,
      messages: [...input.messages],
      tools: AGENT_TOOLS,
      toolsContext: agentToolsContext(context),
      toolChoice: "none",
      stopWhen: isStepCount(1),
      maxOutputTokens: input.maxOutputTokens,
      maxRetries: config.llmMaxRetries,
      timeout: { stepMs: config.llmTimeoutMs, totalMs: Math.max(1, input.totalMs) },
      providerOptions: buildProviderOptions(config, null),
      ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
    });
    const call = callRecordFromUsage({
      step: 1,
      model: config.llmModel,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      prices,
    });
    return { ok: true, text: result.text, call, length: result.finishReason === "length" };
  } catch (error) {
    if (isProvider402(error)) deps.onProviderExhausted?.();
    const requestChars = input.instructions.length + JSON.stringify(input.messages).length;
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
    return {
      ok: false,
      call,
      errorClass: errorClassOf(error),
      aborted: input.abortSignal?.aborted === true,
    };
  }
}

/** Off schema twice; a provider error; the abort signal; the output cap reached twice without text. */
export type StructuredFailure = "schema" | "provider" | "aborted" | "length";

export type StructuredResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      /** The model's JSON answer as given (the assistant message of the conversation). */
      readonly answer: string;
    }
  | { readonly ok: false; readonly failure: StructuredFailure; readonly errorClass?: string };

/**
 * A phase that answers one JSON object: one call, repeated once with the validation errors when
 * the answer fails `schema`. A call that reached its output cap without any text (a reasoning
 * model that spent it all) is a length failure, not a schema failure: it is retried once with
 * `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS`, without using the repair. Each call's ledger record
 * goes to `onCall` as soon as it returned.
 */
export async function runStructuredPhase<T>(
  deps: PhaseDeps,
  input: Omit<PhaseCallInput, "totalMs"> & {
    readonly schema: z.ZodType<T>;
    readonly remainingMs: () => number;
    readonly onCall: (call: ModelCallRecord) => void;
  },
): Promise<StructuredResult<T>> {
  let messages = [...input.messages];
  let lengthRetried = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let result = await runPhaseCall(deps, { ...input, messages, totalMs: input.remainingMs() });
    input.onCall(result.call);
    if (result.ok && result.length && result.text.trim() === "") {
      if (lengthRetried) return { ok: false, failure: "length" };
      lengthRetried = true;
      result = await runPhaseCall(deps, {
        ...input,
        messages,
        maxOutputTokens: Math.max(input.maxOutputTokens, JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS),
        totalMs: input.remainingMs(),
      });
      input.onCall(result.call);
      if (result.ok && result.length && result.text.trim() === "") {
        return { ok: false, failure: "length" };
      }
    }
    if (!result.ok) {
      return {
        ok: false,
        failure: result.aborted ? "aborted" : "provider",
        errorClass: result.errorClass,
      };
    }
    const parsed = parseModelJson(result.text, input.schema);
    if (parsed.ok) return { ok: true, value: parsed.value, answer: result.text };
    if (attempt === 1) return { ok: false, failure: "schema" };
    messages = [
      ...messages,
      { role: "assistant", content: result.text },
      { role: "user", content: schemaRepairNote(parsed.issues) },
    ];
  }
  return { ok: false, failure: "schema" };
}

/** Phase A's output cap. */
export const REQUIREMENTS_MAX_OUTPUT_TOKENS = JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS;

/** Phase C's output cap (S49). */
export const REPORT_MAX_OUTPUT_TOKENS = JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS;

/** The draft schema phase C must satisfy. */
export const ReportDraftSchema: z.ZodType<JobOfferReportDraft> = JobOfferReportDraftSchema;
