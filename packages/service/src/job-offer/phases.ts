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
// Phases A and C answer one JSON object, parsed and checked against its schema (the first
// top-level object of the answer that passes); a failure is repeated once with the validation
// errors (paths and rules only, never the text), and a second failure ends the analysis. An
// answer cut at its output cap that does not parse is a length failure instead, retried once at
// the larger cap, and an answer that stopped before its object closed is sent again once
// (`runStructuredPhase`, task 27b). Every model call returns
// its ledger record, a failed one estimated from the request's characters (pessimistically, as
// the chat rewrite, S81 (f)).

import { readFile } from "node:fs/promises";
import {
  JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
  JOB_OFFER_LOGGED_ISSUE_MAX_CHARS,
  JOB_OFFER_LOGGED_ISSUES_MAX,
  JOB_OFFER_PHASE_MAX_CALLS,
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
import {
  buildInstructions,
  PROMPTS_DIR,
  parsePromptFile,
  type SystemPrompt,
} from "../agent/prompts.js";
import type { AgentLanguageModel } from "../agent/provider.js";
import { isProviderExhausted } from "../agent/provider-exhaustion.js";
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
  "[Runtime] Stop searching and write your notes now, using only what you found.";
export const PHASE_C_NOTE =
  "[Runtime] Phase C: report. Answer with the JSON object of the report only, from the requirements and the evidence above.";
/** The phase B text when its last step wrote nothing: the notes are optional. */
export const PHASE_B_EMPTY_NOTES = "No notes.";

/** The repair message of a phase output that failed its schema (docs/09 §4.3). */
export function schemaRepairNote(issues: readonly string[]): string {
  return `[Runtime] Your previous answer is not a valid JSON object of the required format: ${issues.join("; ")}. Answer again with the corrected JSON object only, no other text.`;
}

/**
 * The repair after an answer that stopped before its JSON object closed, when its retry was used
 * (task 27b): sent without that answer, which the model would otherwise continue.
 */
export const INCOMPLETE_REPAIR_NOTE =
  "[Runtime] Your previous answer stopped before its JSON object was complete. Answer again with the whole JSON object of the required format, from its first to its last brace, and no other text.";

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

/**
 * What a JSON that does not parse looks like, as the log records it (task 27b, S83 (k)): classes,
 * counts and schema key names only, never a character of the answer. `at` and `previous` are the
 * classes of the character where the parser stopped and of the last non-blank one before it;
 * `path` is where the stop falls in the object (a key outside the report's own keys is `?`);
 * `rootEnd` is where the first top-level value closed when it closed before the end (a second
 * value or trailing text follows).
 */
export type ParseDiagnosis = {
  readonly offset: number;
  readonly length: number;
  readonly at: CharClass;
  readonly previous: CharClass;
  readonly inString: boolean;
  readonly path: string;
  readonly rootEnd: number | null;
  /** Characters around the object that were ignored: a fence, text before or after it. */
  readonly fenced: boolean;
  readonly before: number;
  readonly after: number;
  /** Top-level objects that close in the answer. */
  readonly objects: number;
};

export type CharClass =
  | "end"
  | "start"
  | "quote"
  | "backslash"
  | "control"
  | "whitespace"
  | "letter"
  | "digit"
  | "open_brace"
  | "close_brace"
  | "open_bracket"
  | "close_bracket"
  | "comma"
  | "colon"
  | "other";

/** The keys of the phase objects: the only key names a diagnosis may name. */
const REPORT_KEYS = new Set([
  "language",
  "summary",
  "requirements",
  "requirement",
  "importance",
  "match",
  "evidence",
  "projectId",
  "description",
  "files",
  "gaps",
  "questionsForCandidate",
]);

const CLASS_OF: Readonly<Record<string, CharClass>> = {
  '"': "quote",
  "\\": "backslash",
  "{": "open_brace",
  "}": "close_brace",
  "[": "open_bracket",
  "]": "close_bracket",
  ",": "comma",
  ":": "colon",
};

export function charClass(char: string | undefined): CharClass {
  if (char === undefined) return "end";
  const named = CLASS_OF[char];
  if (named !== undefined) return named;
  if (char === " " || char === "\n" || char === "\r" || char === "\t") return "whitespace";
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0)) return "control";
  if (/\p{L}/u.test(char)) return "letter";
  if (/\p{N}/u.test(char)) return "digit";
  if (/\s/u.test(char)) return "whitespace";
  return "other";
}

type Frame =
  | { readonly kind: "object"; key: string | null; expectingKey: boolean }
  | { readonly kind: "array"; index: number };

/**
 * Walks `json` like a lenient JSON tokenizer up to `offset`: the container path at `offset`,
 * whether `offset` falls inside a string, and where the first top-level value closed when it
 * closed before `offset` (a second value or trailing text follows it).
 */
function scanTo(
  json: string,
  offset: number,
): { path: string; inString: boolean; rootEnd: number | null } {
  const stack: Frame[] = [];
  let inString = false;
  let stringStart = 0;
  let rootEnd: number | null = null;
  const limit = Math.min(offset, json.length);
  for (let i = 0; i < limit; i += 1) {
    const char = json[i];
    if (inString) {
      if (char === "\\") i += 1;
      else if (char === '"') {
        inString = false;
        const top = stack.at(-1);
        if (top?.kind === "object" && top.expectingKey) {
          let key: string | null = null;
          try {
            key = JSON.parse(json.slice(stringStart, i + 1)) as string;
          } catch {
            key = null;
          }
          top.key = key;
        }
      }
    } else if (char === '"') {
      inString = true;
      stringStart = i;
    } else if (char === "{" || char === "[") {
      stack.push(
        char === "{"
          ? { kind: "object", key: null, expectingKey: true }
          : { kind: "array", index: 0 },
      );
    } else if (char === "}" || char === "]") {
      stack.pop();
      if (stack.length === 0 && rootEnd === null) rootEnd = i + 1;
    } else if (char === ":") {
      const top = stack.at(-1);
      if (top?.kind === "object") top.expectingKey = false;
    } else if (char === ",") {
      const top = stack.at(-1);
      if (top?.kind === "object") {
        top.expectingKey = true;
        top.key = null;
      } else if (top?.kind === "array") top.index += 1;
    }
  }
  const path = stack
    .map((frame) =>
      frame.kind === "array"
        ? String(frame.index)
        : frame.key === null
          ? ""
          : REPORT_KEYS.has(frame.key)
            ? frame.key
            : "?",
    )
    .filter((part) => part !== "")
    .join(".");
  return {
    path: path === "" ? "object" : path,
    inString: inString && limit < json.length,
    rootEnd,
  };
}

/** The diagnosis of `json` (the extracted object) that stopped the parser at `offset`. */
export function diagnoseParseFailure(
  json: string,
  offset: number,
  wrapping: {
    readonly fenced: boolean;
    readonly before: number;
    readonly after: number;
    readonly objects: number;
  },
): ParseDiagnosis {
  let previous: CharClass = "start";
  for (let i = Math.min(offset, json.length) - 1; i >= 0; i -= 1) {
    const char = json[i];
    if (char === " " || char === "\n" || char === "\r" || char === "\t") continue;
    previous = charClass(char);
    break;
  }
  const scanned = scanTo(json, offset);
  return {
    offset,
    length: json.length,
    at: charClass(json[offset]),
    previous,
    inString: scanned.inString,
    path: scanned.path,
    rootEnd: scanned.rootEnd,
    ...wrapping,
  };
}

/**
 * What the extraction of an answer that passed ignored (task 27b): a fence, characters before or
 * after the object, other top-level objects; `chosen` is the 0-based index of the object used.
 */
export type Extraction = {
  readonly fenced: boolean;
  readonly before: number;
  readonly after: number;
  readonly objects: number;
  readonly chosen: number;
};

export type ParsedModelJson<T> =
  | {
      readonly ok: true;
      readonly value: T;
      /** Present when something around the object was ignored. */
      readonly extraction?: Extraction;
    }
  | {
      readonly ok: false;
      readonly issues: string[];
      /** The answer stopped before an object closed: empty, or an object cut before its end. */
      readonly incomplete: boolean;
      /** Present when the JSON does not parse. */
      readonly diagnosis?: ParseDiagnosis;
    };

/** The issue of an answer with two objects that both pass the schema (task 27b review). */
export const TWO_OBJECTS_ISSUE = "two JSON objects; answer with one";

/**
 * The top-level `{…}` spans of `text`, in order: braces balanced, strings (inside an object
 * only, so prose quotes do not count) skipped with their escapes. An object left open at the end
 * gives no span.
 */
export function topLevelObjects(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i += 1;
      else if (char === '"') inString = false;
    } else if (char === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (depth > 0 && char === '"') {
      inString = true;
    } else if (depth > 0 && char === "}") {
      depth -= 1;
      if (depth === 0) spans.push({ start, end: i + 1 });
    }
  }
  return spans;
}

/**
 * The JSON object of a model answer (docs/09 §4.3: a code fence or text around the object is
 * ignored). Fences are stripped, then each top-level object of the answer is tried in order; the
 * one object that parses and passes `schema` is the answer: text after the object, even with
 * braces, or a second object that does not pass, no longer hides a valid one (task 27b). Two
 * objects that both pass are a schema failure (`TWO_OBJECTS_ISSUE`). When none passes, the
 * issues are those of the first object that parses, else the parse failure of the longest object
 * (from the first `{` to the last `}`, or to the end, when no object closes).
 */
export function parseModelJson<T>(text: string, schema: z.ZodType<T>): ParsedModelJson<T> {
  const trimmedText = text.trim();
  const trimmed = trimmedText.replace(FENCE, "").trim();
  const fenced = trimmed.length !== trimmedText.length;
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  // An empty answer stopped before its object; prose without an object is an answer to repair.
  if (first === -1) return { ok: false, issues: ["no JSON object"], incomplete: trimmed === "" };
  const spans = topLevelObjects(trimmed);
  let schemaIssues: string[] | null = null;
  let accepted: { readonly value: T; readonly extraction: Extraction } | null = null;
  for (const [index, span] of spans.entries()) {
    let value: unknown;
    try {
      value = JSON.parse(trimmed.slice(span.start, span.end));
    } catch {
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) {
      // Two objects that both pass: which one the model meant is unknown, so it answers again.
      if (accepted !== null) {
        return { ok: false, issues: [TWO_OBJECTS_ISSUE], incomplete: false };
      }
      accepted = {
        value: parsed.data,
        extraction: {
          fenced,
          before: span.start,
          after: trimmed.length - span.end,
          objects: spans.length,
          chosen: index,
        },
      };
      continue;
    }
    schemaIssues ??= parsed.error.issues.slice(0, MAX_LISTED_ISSUES).map(issueText);
  }
  if (accepted !== null) {
    const { extraction } = accepted;
    const plain = !fenced && extraction.before === 0 && extraction.after === 0;
    return { ok: true, value: accepted.value, ...(plain ? {} : { extraction }) };
  }
  if (schemaIssues !== null) return { ok: false, issues: schemaIssues, incomplete: false };
  // The longest object is the one the answer meant (braces in prose make short ones).
  const span = spans.reduce<{ start: number; end: number } | undefined>(
    (longest, next) =>
      longest === undefined || next.end - next.start > longest.end - longest.start ? next : longest,
    undefined,
  ) ?? { start: first, end: last < first ? trimmed.length : last + 1 };
  const json = trimmed.slice(span.start, span.end);
  let message = "";
  try {
    JSON.parse(json);
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }
  const offset = parseErrorOffset(json, message);
  const diagnosis = diagnoseParseFailure(json, offset, {
    fenced,
    before: span.start,
    after: trimmed.length - span.end,
    objects: spans.length,
  });
  return {
    ok: false,
    issues: [parseIssueText(diagnosis)],
    // From the parser, not the brace count: one stray quote leaves every object open to the
    // scanner, but the parser stops at the letter after it, a mistake the repair can name.
    incomplete: spans.length === 0 && diagnosis.at === "end",
    diagnosis,
  };
}

/**
 * The issue of a JSON that does not parse: its offset, and the likely mistake when the
 * diagnosis points at one, so the repair can fix it (task 27b). Never a character of the answer.
 */
export function parseIssueText(diagnosis: ParseDiagnosis): string {
  const where = `the JSON does not parse at character ${diagnosis.offset} of ${diagnosis.length}`;
  const field = diagnosis.path === "object" ? "" : ` (in ${diagnosis.path})`;
  if (diagnosis.at === "end") {
    return `${where}${field}: the object is not complete; write the whole object, closing every string, array and object`;
  }
  if (diagnosis.at === "control" || (diagnosis.inString && diagnosis.at === "whitespace")) {
    return `${where}${field}: a string holds a raw line break or control character; write it as \\n or leave it out`;
  }
  if (diagnosis.at === "backslash" || diagnosis.previous === "backslash") {
    return `${where}${field}: a string holds an invalid escape; a backslash must be written \\\\`;
  }
  if (diagnosis.previous === "quote" && !diagnosis.inString) {
    return `${where}${field}: a string seems to end early, probably at a double quote that is not escaped; inside a string, write a double quote as \\" or use single quotes`;
  }
  return `${where}${field}`;
}

const POSITION = /\bposition (\d+)\b/;
const LINE_COLUMN = /\bline (\d+) column (\d+)\b/;
const END_OF_INPUT = /\bUnexpected end of JSON input\b/;

/** `true` when `prefix` is the start of a JSON text: it parses, or fails only at its end. */
function isJsonPrefix(prefix: string): boolean {
  try {
    JSON.parse(prefix);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (END_OF_INPUT.test(message)) return true;
    const position = POSITION.exec(message)?.[1];
    return position !== undefined && Number(position) >= prefix.length;
  }
}

/**
 * Where `JSON.parse` stopped on `json`, as a 0-based character offset. The parser's message may
 * quote the input, so only the numbers it names are read: `position N`, else `line N column M`.
 * V8's `Unexpected token 'x', "…" is not valid JSON` names neither: the offset is then the length
 * of the longest prefix that is still the start of a JSON text, found by bisection (the property
 * holds for every shorter prefix too). The message itself is never returned.
 */
export function parseErrorOffset(json: string, message: string): number {
  const position = POSITION.exec(message)?.[1];
  if (position !== undefined) return Math.min(Number(position), json.length);
  const lineColumn = LINE_COLUMN.exec(message);
  if (lineColumn !== null) {
    const line = Number(lineColumn[1]);
    const column = Number(lineColumn[2]);
    const before = json.split("\n").slice(0, Math.max(0, line - 1));
    const start = before.reduce((sum, text) => sum + text.length + 1, 0);
    return Math.min(start + Math.max(0, column - 1), json.length);
  }
  if (isJsonPrefix(json)) return json.length;
  let low = 0; // a JSON prefix
  let high = json.length; // not one
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (isJsonPrefix(json.slice(0, middle))) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * One issue as a path and a rule. The paths of the phase schemas are their own keys and array
 * indices; Zod's messages name the expected type, values or limit, never the received value. The
 * one code whose message quotes the answer (`unrecognized_keys`, the answer's own keys; the
 * schemas strip unknown keys, so it does not occur today) gets a fixed text.
 */
function issueText(issue: z.core.$ZodIssue): string {
  const path = issue.path.length === 0 ? "object" : issue.path.map(String).join(".");
  return `${path}: ${issue.code === "unrecognized_keys" ? "unrecognized keys" : issue.message}`;
}

/** The issues of a phase call as a log line lists them (S83 (k)): capped in number and length. */
export function loggedIssues(issues: readonly string[]): string[] {
  return issues
    .slice(0, JOB_OFFER_LOGGED_ISSUES_MAX)
    .map((issue) =>
      issue.length > JOB_OFFER_LOGGED_ISSUE_MAX_CHARS
        ? `${issue.slice(0, JOB_OFFER_LOGGED_ISSUE_MAX_CHARS - 1)}…`
        : issue,
    );
}

export type PhaseConfig = Pick<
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

export type PhaseDeps = {
  readonly config: PhaseConfig;
  readonly model: AgentLanguageModel;
  /** Provider exhaustion (402, key-limit 403): sets the budget flag. */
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
      /** The AI SDK's unified finish reason (`stop`, `length`, `content-filter`, …). */
      readonly finishReason: string;
      /** `true` when the call stopped at its output cap. */
      readonly length: boolean;
      /** Reasoning tokens among the output tokens, when the provider reports them. */
      readonly reasoningTokens: number;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly call: ModelCallRecord;
      readonly errorClass: string;
      readonly aborted: boolean;
      readonly durationMs: number;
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
  const started = Date.now();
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
    return {
      ok: true,
      text: result.text,
      call,
      finishReason: result.finishReason,
      length: result.finishReason === "length",
      reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens ?? 0,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    if (isProviderExhausted(error)) deps.onProviderExhausted?.();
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
      durationMs: Date.now() - started,
    };
  }
}

/** Off schema twice; a provider error; the abort signal; cut at the output cap twice (S83 (b)). */
export type StructuredFailure = "schema" | "provider" | "aborted" | "length";

/**
 * One call of a structured phase, as the log records it (S83 (k)): counts, the finish reason and
 * the schema issues (paths and rules), never a text.
 */
export type PhaseAttempt = {
  /**
   * `first`; `length_retry`: the previous call again at the larger cap; `retry`: the previous
   * call again after an answer that stopped before its object closed; `repair`: with the issues.
   */
  readonly kind: "first" | "length_retry" | "retry" | "repair";
  readonly maxOutputTokens: number;
  /** The unified finish reason; `null` for a call that failed (provider error, abort). */
  readonly finishReason: string | null;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly durationMs: number;
  /** Why the answer did not pass its schema; absent when it passed or the call failed. */
  readonly issues?: readonly string[];
  /** What the answer looked like where the JSON did not parse (classes and counts only). */
  readonly parse?: ParseDiagnosis;
  /** What the extraction ignored around an answer that passed (counts only). */
  readonly extraction?: Extraction;
};

export type StructuredResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      /** The model's JSON answer as given (the assistant message of the conversation). */
      readonly answer: string;
      readonly attempts: readonly PhaseAttempt[];
    }
  | {
      readonly ok: false;
      readonly failure: StructuredFailure;
      readonly errorClass?: string;
      readonly attempts: readonly PhaseAttempt[];
    };

function attemptOf(
  kind: PhaseAttempt["kind"],
  maxOutputTokens: number,
  result: PhaseCallResult,
  issues?: readonly string[],
  parse?: ParseDiagnosis,
  extraction?: Extraction,
): PhaseAttempt {
  return result.ok
    ? {
        kind,
        maxOutputTokens,
        finishReason: result.finishReason,
        outputTokens: result.call.outputTokens,
        reasoningTokens: result.reasoningTokens,
        durationMs: result.durationMs,
        ...(issues === undefined ? {} : { issues: loggedIssues(issues) }),
        ...(parse === undefined ? {} : { parse }),
        ...(extraction === undefined ? {} : { extraction }),
      }
    : {
        kind,
        maxOutputTokens,
        finishReason: null,
        outputTokens: 0,
        reasoningTokens: 0,
        durationMs: result.durationMs,
      };
}

/**
 * A phase that answers one JSON object (docs/09 §4.3). Each call's ledger record goes to `onCall`
 * as soon as it returned (rule 12), and each call is one `PhaseAttempt`.
 *
 * - An answer that passes `schema` ends the phase, whatever its finish reason.
 * - An answer that does not pass and stopped at its output cap (`finishReason: "length"`), empty
 *   (a reasoning model that spent the cap) or truncated, is a length failure, not a schema
 *   failure: the same messages are sent again once with `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS`,
 *   without the repair note, and the phase keeps that cap. This holds for the first call and for
 *   the repair alike, once per phase; a second length failure ends the phase as `length`.
 * - An answer that ended `stop` before an object closed (empty, or an object cut before its end)
 *   is sent again once with the same messages and cap, without the answer or a note (`retry`,
 *   task 27b); a second one gets the repair without the answer (`INCOMPLETE_REPAIR_NOTE`), since
 *   the model would continue a cut answer instead of writing a whole object.
 * - Any other answer that does not pass is repeated once with the validation errors (the repair);
 *   a second schema failure ends the phase as `schema`.
 *
 * So a phase makes at most `JOB_OFFER_PHASE_MAX_CALLS` (3) calls: the first, then two of one
 * length retry, one `retry` and one repair, in any order.
 */
export async function runStructuredPhase<T>(
  deps: PhaseDeps,
  input: Omit<PhaseCallInput, "totalMs"> & {
    readonly schema: z.ZodType<T>;
    readonly remainingMs: () => number;
    readonly onCall: (call: ModelCallRecord) => void;
  },
): Promise<StructuredResult<T>> {
  const attempts: PhaseAttempt[] = [];
  let messages = [...input.messages];
  let maxOutputTokens = input.maxOutputTokens;
  let kind: PhaseAttempt["kind"] = "first";
  let lengthRetried = false;
  let stopRetried = false;
  let repaired = false;
  for (;;) {
    const result = await runPhaseCall(deps, {
      ...input,
      messages,
      maxOutputTokens,
      totalMs: input.remainingMs(),
    });
    input.onCall(result.call);
    if (!result.ok) {
      attempts.push(attemptOf(kind, maxOutputTokens, result));
      return {
        ok: false,
        failure: result.aborted ? "aborted" : "provider",
        errorClass: result.errorClass,
        attempts,
      };
    }
    const parsed = parseModelJson(result.text, input.schema);
    attempts.push(
      attemptOf(
        kind,
        maxOutputTokens,
        result,
        parsed.ok ? undefined : parsed.issues,
        parsed.ok ? undefined : parsed.diagnosis,
        parsed.ok ? parsed.extraction : undefined,
      ),
    );
    if (parsed.ok) return { ok: true, value: parsed.value, answer: result.text, attempts };
    const callsLeft = attempts.length < JOB_OFFER_PHASE_MAX_CALLS;
    if (result.length) {
      if (lengthRetried || !callsLeft) return { ok: false, failure: "length", attempts };
      lengthRetried = true;
      kind = "length_retry";
      maxOutputTokens = Math.max(maxOutputTokens, JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS);
      continue;
    }
    if (parsed.incomplete && callsLeft && !stopRetried) {
      // Stopped before the object closed (empty, or cut): the same messages again.
      stopRetried = true;
      kind = "retry";
      continue;
    }
    if (repaired || !callsLeft) return { ok: false, failure: "schema", attempts };
    repaired = true;
    kind = "repair";
    messages = parsed.incomplete
      ? // Never the cut answer: the model would continue it instead of writing a whole object.
        [...messages, { role: "user", content: INCOMPLETE_REPAIR_NOTE }]
      : [
          ...messages,
          { role: "assistant", content: result.text },
          { role: "user", content: schemaRepairNote(parsed.issues) },
        ];
  }
}

/** Phase A's output cap. */
export const REQUIREMENTS_MAX_OUTPUT_TOKENS = JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS;

/** Phase C's output cap (S49). */
export const REPORT_MAX_OUTPUT_TOKENS = JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS;

/** The draft schema phase C must satisfy. */
export const ReportDraftSchema: z.ZodType<JobOfferReportDraft> = JobOfferReportDraftSchema;
