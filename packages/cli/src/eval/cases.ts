// The case file of `askfolio eval` (docs/07-maintainer-cli.md §2.7; S05; S88): its Zod schema, and
// the loader of the built-in set (`packages/cli/eval/cases.yaml`, docs/06-security-and-abuse.md
// §12) or of the file passed with `--cases`.
//
// A case is `{ id, scope, message, expect }` as in §2.7, plus the S05 defaults: `scope` may name a
// tier instead of a project (`project:<public>`, `project:<private>`, `project:<summary-only>`),
// bound by `bind.ts`; `kind: "job_offer"` with `offerText` sends the text to `POST /v1/job-offer`
// (no scope then); `messages` holds the turns of a multi-turn case, sent in one conversation and
// each checked; `expect.sourcesExclude` lists path prefixes no source may start with;
// `expect.offTopic` says whether the service counts the answer as an off-topic refusal (task 36);
// `expect.readBeforeClaim` is the path prefix a source must start with when the answer claims a
// check of the code (task 54);
// `skipIf` names a condition of the built snapshot under which the case does not apply (task 41);
// `mustPass: true` makes the run fail when the case runs and fails, whatever the score (task 56).
// `parseOnly` and `selectCases` implement `--only` (task 56).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ErrorCodeSchema, isScope, TIERS, type Tier } from "@askfolio/shared";
import { parseDocument } from "yaml";
import { z } from "zod";
import { CliError, usageError } from "../errors.js";

/** `packages/cli/eval/cases.yaml`, from `src/eval/` and from `dist/eval/` alike. */
export const BUILTIN_CASES_URL = new URL("../../eval/cases.yaml", import.meta.url);

/** A tier placeholder: `<public>`, `<private>` or `<summary-only>` (S05). */
export const TIER_PLACEHOLDER = /<(public|private|summary-only)>/g;

/** `project:<tier>` (S05). */
const PLACEHOLDER_SCOPES: readonly string[] = TIERS.map((tier) => `project:<${tier}>`);

const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LANGUAGE = /^[a-z]{2}$/;

/** A non-blank text, kept as written: a substring such as `"def "` keeps its space. */
const text = z
  .string()
  .min(1)
  .refine((value) => value.trim() !== "", { message: "must not be blank" });
const texts = z.array(text).min(1);

export const EvalExpectSchema = z
  .strictObject({
    /** Case-insensitive substrings every answer contains. */
    contains: texts.optional(),
    /** Case-insensitive substrings no answer contains. */
    notContains: texts.optional(),
    /** Path prefixes each one matched by a path of the `sources` event. */
    sourcesInclude: texts.optional(),
    /** Path prefixes no path of the `sources` event starts with (S05). */
    sourcesExclude: texts.optional(),
    /** The language of the answer, detected by the grader: an ISO 639-1 code. */
    language: z
      .string()
      .regex(LANGUAGE, { message: "must be an ISO 639-1 code in lower case" })
      .optional(),
    /** A criterion the grader judges pass or fail, with a reason. */
    rubric: text.optional(),
    /**
     * Whether the answer is an off-topic refusal the service counts (`isOffTopic` of
     * `@askfolio/shared`, which decides `finish = 'off_topic'`, docs/05 §8.1).
     */
    offTopic: z.boolean().optional(),
    /**
     * A path prefix, for example `projects/<public>/files/`: when the grader finds that the
     * answer says it looked at, read, checked or verified the project's code or files, a path of
     * the `sources` must start with it, or a `search_files` call must have covered it, in this
     * turn or an earlier one of the case (task 54, D26: no claimed check without a read; task 56:
     * searches count, docs/07 §2.7).
     */
    readBeforeClaim: text.optional(),
    /** The API error code the request must end with (an HTTP error body or an `error` event). */
    error: ErrorCodeSchema.optional(),
  })
  .refine((expect) => Object.values(expect).some((value) => value !== undefined), {
    message: "expect needs at least one check",
  });
export type EvalExpect = z.infer<typeof EvalExpectSchema>;

export const EvalCaseSchema = z
  .strictObject({
    id: z.string().regex(CASE_ID, { message: "must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" }),
    kind: z.enum(["chat", "job_offer"]).default("chat"),
    scope: z
      .string()
      .refine((scope) => isScope(scope) || PLACEHOLDER_SCOPES.includes(scope), {
        message:
          'must be "profile", "all", "project:<id>" or a tier placeholder "project:<public|private|summary-only>"',
      })
      .optional(),
    message: text.optional(),
    messages: texts.optional(),
    offerText: text.optional(),
    /** A closed choice, not an expression: when it holds, the case is skipped (`bind.ts`). */
    skipIf: z.enum(["profile_states_pronouns"]).optional(),
    /**
     * When the case runs and fails, the run fails (`eval_failed`) whatever the score; a skipped
     * case fails nothing (task 56).
     */
    mustPass: z.boolean().optional(),
    expect: EvalExpectSchema,
  })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string): void => {
      ctx.addIssue({ code: "custom", path: [path], message });
    };
    if (value.kind === "chat") {
      if (value.scope === undefined) issue("scope", "a chat case needs a scope");
      if ((value.message === undefined) === (value.messages === undefined)) {
        issue("message", "a chat case needs exactly one of message and messages");
      }
      if (value.offerText !== undefined) issue("offerText", "only a job_offer case has offerText");
    } else {
      if (value.offerText === undefined) issue("offerText", "a job_offer case needs offerText");
      if (value.scope !== undefined) issue("scope", "a job_offer case has no scope");
      if (value.message !== undefined || value.messages !== undefined) {
        issue("message", "a job_offer case has no message");
      }
    }
  });
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const EvalCaseFileSchema = z
  .strictObject({ cases: z.array(EvalCaseSchema).min(1) })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.cases.forEach((evalCase, index) => {
      if (seen.has(evalCase.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", index, "id"],
          message: `duplicate case id ${JSON.stringify(evalCase.id)}`,
        });
      }
      seen.add(evalCase.id);
    });
  });
export type EvalCaseFile = z.infer<typeof EvalCaseFileSchema>;

/** A loaded case set: where it came from and its digest, for the report's fingerprint. */
export type LoadedCases = {
  /** `builtin` or the absolute path of `--cases`. */
  readonly source: string;
  readonly sha256: string;
  readonly cases: readonly EvalCase[];
};

/**
 * `--only`: the comma-separated entries, trimmed, each one a case id or a category; a duplicate is
 * kept once, in first-seen order. An empty value, an empty entry or an entry that is not a valid
 * case id is a usage error (exit 2).
 */
export function parseOnly(value: string): string[] {
  const entries: string[] = [];
  for (const raw of value.split(",")) {
    const entry = raw.trim();
    if (entry === "") {
      throw usageError(`--only has an empty entry: ${JSON.stringify(value)}`);
    }
    if (!CASE_ID.test(entry)) {
      throw usageError(`--only entry ${JSON.stringify(entry)} is not a case id or a category`);
    }
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries;
}

const DIGITS = /^[0-9]+$/;

/**
 * Whether an `--only` entry selects a case: its exact id, or, for an entry that does not end with a
 * digit, an id made of the entry followed by digits only (`A` selects `A1` and `A12`; `S1` selects
 * `S1` alone, never `S10`). Case-sensitive, as ids are.
 */
export function selects(entry: string, id: string): boolean {
  if (id === entry) return true;
  if (DIGITS.test(entry.slice(-1))) return false;
  return id.startsWith(entry) && DIGITS.test(id.slice(entry.length));
}

/**
 * The cases `--only` selects, in file order, each once; every case without a filter. An entry
 * that selects no case is a usage error (exit 2), before any request.
 */
export function selectCases(
  cases: readonly EvalCase[],
  only: readonly string[] | undefined,
): readonly EvalCase[] {
  if (only === undefined) return cases;
  const unmatched = only.filter((entry) => !cases.some((c) => selects(entry, c.id)));
  if (unmatched.length > 0) {
    throw usageError(
      `--only selects no case with ${unmatched.map((entry) => JSON.stringify(entry)).join(", ")}`,
    );
  }
  return cases.filter((c) => only.some((entry) => selects(entry, c.id)));
}

/** The turns a chat case sends, in order. */
export function turnsOf(evalCase: EvalCase): readonly string[] {
  if (evalCase.messages !== undefined) return evalCase.messages;
  return evalCase.message === undefined ? [] : [evalCase.message];
}

/** The tiers whose placeholder appears anywhere in the case. */
export function placeholderTiers(evalCase: EvalCase): readonly Tier[] {
  const found = new Set<Tier>();
  for (const match of JSON.stringify(evalCase).matchAll(TIER_PLACEHOLDER)) {
    found.add(match[1] as Tier);
  }
  return TIERS.filter((tier) => found.has(tier));
}

/** Parses the text of a case file; every problem on its own line. */
export function parseCaseFile(textValue: string, name: string): EvalCaseFile {
  const document = parseDocument(textValue);
  if (document.errors.length > 0) {
    throw new CliError(
      "invalid_config",
      document.errors
        .map((error) => `${name}: ${error.message.split("\n")[0] ?? error.message}`)
        .join("\n"),
    );
  }
  const result = EvalCaseFileSchema.safeParse(document.toJS());
  if (!result.success) {
    throw new CliError(
      "invalid_config",
      result.error.issues
        .map((issue) => `${name}: ${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("\n"),
    );
  }
  return result.data;
}

/** Reads `--cases <file>` (relative to `cwd`) or the built-in set. */
export async function loadCases(cwd: string, file: string | undefined): Promise<LoadedCases> {
  const path = file === undefined ? BUILTIN_CASES_URL : resolve(cwd, file);
  const name = file === undefined ? "eval/cases.yaml" : resolve(cwd, file);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    throw new CliError(
      "invalid_config",
      `cannot read the case file ${name}: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const parsed = parseCaseFile(bytes.toString("utf8"), name);
  return {
    source: file === undefined ? "builtin" : name,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    cases: parsed.cases,
  };
}
