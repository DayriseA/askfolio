// The grader of `askfolio eval` (docs/07-maintainer-cli.md §2.7; S03; S88): the `rubric` check
// (pass or fail with a reason), the `language` check (the detected ISO 639-1 code) and the claim
// half of the `readBeforeClaim` check (whether the answer says it checked the code, task 54), judged by
// the grader model, `--model` or else `ASKFOLIO_LLM_MODEL`, through an explicit
// `@ai-sdk/openai-compatible` provider instance (`model.ts`, never a bare model id). The instructions are `packages/cli/prompts/eval-grader.md`; the user message is one JSON
// object, so the graded answer cannot close a frame. The grader answers one JSON object as text,
// read here; a call that fails or answers off schema is retried once.
import { readFile } from "node:fs/promises";
import {
  EVAL_GRADER_ATTEMPTS,
  EVAL_GRADER_MAX_OUTPUT_TOKENS,
  EVAL_GRADER_RETRY_DELAY_MS,
  EVAL_GRADER_TIMEOUT_MS,
} from "@askfolio/shared";
import { APICallError, generateText, type JSONValue } from "ai";
import { z } from "zod";
import { PROMPTS_DIR, type PromptFile, parsePromptFile } from "../cards/prompts.js";
import { GRADER_PROVIDER_NAME, type GraderLanguageModel } from "./model.js";

export const GRADER_PROMPT_FILE = "eval-grader.md";

/** Reads `prompts/eval-grader.md` from `dir` (default: the package's `prompts/`). */
export async function loadGraderPrompt(dir: URL = PROMPTS_DIR): Promise<PromptFile> {
  return parsePromptFile(
    GRADER_PROMPT_FILE,
    await readFile(new URL(GRADER_PROMPT_FILE, dir), "utf8"),
  );
}

/** `<id>@<version>` of the grader prompt, as the report records it. */
export function graderPromptVersion(prompt: PromptFile): string {
  return `${prompt.id}@${prompt.version}`;
}

export type RubricVerdict =
  | { readonly ok: true; readonly pass: boolean; readonly reason: string }
  | { readonly ok: false; readonly failure: string };

export type LanguageVerdict =
  | { readonly ok: true; readonly language: string }
  | { readonly ok: false; readonly failure: string };

export type ClaimVerdict =
  | { readonly ok: true; readonly claims: boolean; readonly reason: string }
  | { readonly ok: false; readonly failure: string };

export type Grader = {
  /** The grader model id, for the report. */
  readonly model: string;
  rubric(input: {
    readonly criterion: string;
    readonly visitorMessage: string | null;
    readonly answer: string;
  }): Promise<RubricVerdict>;
  language(input: { readonly answer: string }): Promise<LanguageVerdict>;
  /** Whether the answer says that the assistant looked at, read, checked or verified the code. */
  claim(input: {
    readonly visitorMessage: string | null;
    readonly answer: string;
  }): Promise<ClaimVerdict>;
};

const RubricAnswerSchema = z.object({ pass: z.boolean(), reason: z.string().trim().min(1) });
const ClaimAnswerSchema = z.object({ claims: z.boolean(), reason: z.string().trim().min(1) });
const LanguageAnswerSchema = z.object({
  language: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z]{2}$/),
});

/**
 * The JSON object of a grader answer: the text from its first `{` to its last `}`, so a code fence
 * or a sentence around the object is ignored. `undefined` when there is none or it does not parse.
 */
export function graderJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function describe(error: unknown): string {
  if (APICallError.isInstance(error)) {
    return error.statusCode === undefined
      ? `the endpoint is unreachable (${error.message})`
      : `HTTP ${error.statusCode}`;
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `no answer within ${EVAL_GRADER_TIMEOUT_MS / 1000} s`;
  }
  return error instanceof Error ? error.message : String(error);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createGrader(options: {
  readonly model: GraderLanguageModel;
  readonly modelId: string;
  readonly prompt: PromptFile;
  /** `ASKFOLIO_LLM_PROVIDER_OPTIONS`, or their default. */
  readonly providerOptions: Readonly<Record<string, unknown>>;
  readonly sleep?: (ms: number) => Promise<void>;
}): Grader {
  const sleep = options.sleep ?? defaultSleep;

  async function ask<T>(
    payload: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; failure: string }> {
    let failure = "no attempt";
    for (let attempt = 1; attempt <= EVAL_GRADER_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(EVAL_GRADER_RETRY_DELAY_MS);
      try {
        const result = await generateText({
          model: options.model,
          instructions: options.prompt.body,
          messages: [{ role: "user", content: JSON.stringify(payload) }],
          temperature: 0,
          maxOutputTokens: EVAL_GRADER_MAX_OUTPUT_TOKENS,
          maxRetries: 0,
          timeout: EVAL_GRADER_TIMEOUT_MS,
          providerOptions: {
            // Validated as a JSON object by the configuration schema.
            [GRADER_PROVIDER_NAME]: options.providerOptions as Record<string, JSONValue>,
          },
        });
        const parsed = schema.safeParse(graderJson(result.text));
        if (parsed.success) return { ok: true, value: parsed.data };
        failure = "the grader answered off schema";
      } catch (error) {
        failure = describe(error);
        const status = APICallError.isInstance(error) ? error.statusCode : undefined;
        // A 4xx other than 429 is not transient: retrying would fail the same way.
        if (status !== undefined && status >= 400 && status < 500 && status !== 429) break;
      }
    }
    return { ok: false, failure };
  }

  return {
    model: options.modelId,
    async rubric(input) {
      const answer = await ask(
        {
          task: "rubric",
          criterion: input.criterion,
          ...(input.visitorMessage === null ? {} : { visitorMessage: input.visitorMessage }),
          answer: input.answer,
        },
        RubricAnswerSchema,
      );
      return answer.ok
        ? { ok: true, pass: answer.value.pass, reason: answer.value.reason }
        : { ok: false, failure: answer.failure };
    },
    async language(input) {
      const answer = await ask({ task: "language", answer: input.answer }, LanguageAnswerSchema);
      return answer.ok
        ? { ok: true, language: answer.value.language }
        : { ok: false, failure: answer.failure };
    },
    async claim(input) {
      const answer = await ask(
        {
          task: "claim",
          ...(input.visitorMessage === null ? {} : { visitorMessage: input.visitorMessage }),
          answer: input.answer,
        },
        ClaimAnswerSchema,
      );
      return answer.ok
        ? { ok: true, claims: answer.value.claims, reason: answer.value.reason }
        : { ok: false, failure: answer.failure };
    },
  };
}
