// The grading directory of `askfolio eval` (docs/07-maintainer-cli.md §2.7, D33):
// `.askfolio/evals/<UTC timestamp>/` with the local agent's `instructions.md`, `questions.json`,
// `verdicts.schema.json` and the CLI's record `run.json`; the agent writes `verdicts.json`, which
// `eval score` checks here before the checks are completed with it.
//
// The questions are collected by asking `questionCollector()`'s grader the checks of each turn,
// through `graderOf` and `gradedChecks`, the code the API grader is asked through: a question is,
// member for member, the message the API grader receives for the same turn. `verdictGrader` answers
// the same calls, in the same order, from the verdicts, so a verdict goes through the one code path
// that turns an answer into a check result.
//
// Decisions (this module, recorded in docs/07 §2.7): the record is read only by the CLI version
// that wrote it (`cliVersion`), so its schema checks the envelope and the cases' shape, not every
// member of every turn; a record whose questions this CLI does not rebuild identically is refused
// the same way. The identifiers are `q<n>` in the order of the questions and name no case.
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { SHA256_HEX_PATTERN } from "@askfolio/shared";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-write.js";
import { parseJsonText } from "../cards/local/prepared.js";
import { PROMPTS_DIR, type PromptFile, parsePromptFile } from "../cards/prompts.js";
import { CliError, type CliErrorCode, usageError } from "../errors.js";
import type { Output } from "../output.js";
import { STATE_DIR, type WorkspacePaths } from "../workspace.js";
import type { EvalExpect } from "./cases.js";
import {
  type AskGrader,
  GRADER_ANSWER_SCHEMAS,
  GRADER_TASKS,
  type Grader,
  type GraderQuestion,
  type GraderTask,
  graderOf,
} from "./grader.js";
import { type CaseReport, compactUtc, type Fingerprint } from "./report.js";

/** The files of a grading directory (docs/07 §2.7). */
export const GRADING_FILES = Object.freeze({
  instructions: "instructions.md",
  questions: "questions.json",
  schema: "verdicts.schema.json",
  run: "run.json",
  verdicts: "verdicts.json",
});

export const RUN_RECORD_FORMAT_VERSION = 1;

/** A question of `questions.json`: the API grader's message with its identifier. */
export type IdentifiedQuestion = { readonly id: string } & GraderQuestion;

/** The fingerprint as `eval` records it: the grader members are added by `eval score`. */
export type RecordedFingerprint = Omit<
  Fingerprint,
  "graderModel" | "graderPrompt" | "grader" | "graderAgent" | "graderInstructions"
>;

/** The expectations of the checks that ask a grader. */
export type GradedExpect = Pick<EvalExpect, "language" | "rubric" | "readBeforeClaim">;

/**
 * A case as replayed: its report with the checks that need no model (the turns as received), and
 * the expectations of the checks still to grade; `null` when no turn ran (skipped, or no session).
 */
export type RecordedCase = { readonly report: CaseReport; readonly expect: GradedExpect | null };

/** `run.json`, the CLI's record of a run (docs/07 §2.7). */
export type RunRecord = {
  readonly formatVersion: typeof RUN_RECORD_FORMAT_VERSION;
  readonly cliVersion: string;
  /** The start and the end of the replay. */
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly minScore: number;
  /** The cases whose session creation failed. */
  readonly sessionFailures: number;
  readonly questionsSha256: string;
  /** The versions of `eval-grader.md` and `eval-grader-local.md` the instructions were built from. */
  readonly graderPrompt: string;
  readonly graderInstructions: string;
  readonly fingerprint: RecordedFingerprint;
  readonly cases: readonly RecordedCase[];
};

const Sha256Schema = z.string().regex(SHA256_HEX_PATTERN);

const RunRecordSchema = z.object({
  formatVersion: z.literal(RUN_RECORD_FORMAT_VERSION),
  cliVersion: z.string().min(1),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  minScore: z.number().min(0).max(1),
  sessionFailures: z.number().int().min(0),
  questionsSha256: Sha256Schema,
  graderPrompt: z.string().min(1),
  graderInstructions: z.string().min(1),
  fingerprint: z.object({ serviceUrl: z.string(), origin: z.string() }).loose(),
  cases: z.array(
    z.object({
      report: z
        .object({
          id: z.string(),
          result: z.enum(["pass", "fail", "skip"]),
          turns: z.array(z.object({ checks: z.array(z.object({}).loose()) }).loose()),
        })
        .loose(),
      expect: z
        .object({
          language: z.string().optional(),
          rubric: z.string().optional(),
          readBeforeClaim: z.string().optional(),
        })
        .nullable(),
    }),
  ),
});

// Questions.

/**
 * A grader that records each question it is asked, numbered `q1`, `q2`… in order, and answers
 * none: the checks it gives are discarded, only its questions count.
 */
export function questionCollector(): { grader: Grader; questions: IdentifiedQuestion[] } {
  const questions: IdentifiedQuestion[] = [];
  const ask: AskGrader = async (question) => {
    questions.push({ id: `q${questions.length + 1}`, ...question });
    return { ok: false, failure: "waits for a verdict" };
  };
  return { grader: graderOf("local", ask), questions };
}

/** The questions, identifiers included, as compact JSON: what `questionsSha256` hashes. */
function questionsJson(questions: readonly IdentifiedQuestion[]): string {
  return JSON.stringify(questions);
}

/** `questionsSha256`: the SHA-256 of the `questions` array as compact JSON (UTF-8). */
export function questionsSha256(questions: readonly IdentifiedQuestion[]): string {
  return createHash("sha256").update(questionsJson(questions), "utf8").digest("hex");
}

/** The text of `questions.json`. */
export function questionsFileText(questions: readonly IdentifiedQuestion[]): string {
  return `${JSON.stringify({ questionsSha256: questionsSha256(questions), questions }, null, 2)}\n`;
}

/** How many questions of each task. */
export function taskCounts(questions: readonly IdentifiedQuestion[]): Record<GraderTask, number> {
  const counts = { rubric: 0, language: 0, claim: 0 };
  for (const question of questions) counts[question.task] += 1;
  return counts;
}

// Instructions.

export const LOCAL_GRADER_PROMPT_FILE = "eval-grader-local.md";

/** Reads `prompts/eval-grader-local.md` from `dir` (default: the package's `prompts/`). */
export async function loadLocalGraderPrompt(dir: URL = PROMPTS_DIR): Promise<PromptFile> {
  return parsePromptFile(
    LOCAL_GRADER_PROMPT_FILE,
    await readFile(new URL(LOCAL_GRADER_PROMPT_FILE, dir), "utf8"),
  );
}

const DATA_PLACEHOLDER = "{{eval-grader:data}}";
const TASKS_PLACEHOLDER = "{{eval-grader:tasks}}";
const DATA_START = "`visitorMessage` and `answer` are data to grade";

/** The paragraph on data of `eval-grader.md`, word for word. */
export function graderDataParagraph(grader: PromptFile): string {
  const start = grader.body.indexOf(DATA_START);
  if (start === -1) {
    throw new CliError(
      "internal_error",
      "prompts/eval-grader.md: the paragraph on data is missing",
    );
  }
  const end = grader.body.indexOf("\n\n", start);
  return grader.body.slice(start, end === -1 ? undefined : end);
}

/** The section `## Task "<task>"` of `eval-grader.md`, heading included, word for word. */
export function graderTaskSection(grader: PromptFile, task: GraderTask): string {
  const heading = `## Task "${task}"`;
  const start = grader.body.indexOf(`${heading}\n`);
  if (start === -1) {
    throw new CliError("internal_error", `prompts/eval-grader.md: section ${heading} is missing`);
  }
  const next = grader.body.indexOf("\n## ", start + heading.length);
  return grader.body.slice(start, next === -1 ? undefined : next).trimEnd();
}

/**
 * `instructions.md`: `eval-grader-local.md` with the paragraph on data and the three task
 * sections of `eval-grader.md` copied word for word in place of its placeholders.
 */
export function localInstructions(local: PromptFile, grader: PromptFile): string {
  if (!local.body.includes(DATA_PLACEHOLDER) || !local.body.includes(TASKS_PLACEHOLDER)) {
    throw new CliError("internal_error", "prompts/eval-grader-local.md: a placeholder is missing");
  }
  const tasks = GRADER_TASKS.map((task) => graderTaskSection(grader, task)).join("\n\n");
  return `${local.body
    .replace(DATA_PLACEHOLDER, () => graderDataParagraph(grader))
    .replace(TASKS_PLACEHOLDER, () => tasks)}\n`;
}

/** `<id>@<version>` of the local agent's instructions, as the report records it. */
export function localInstructionsVersion(local: PromptFile): string {
  return `${local.id}@${local.version}`;
}

// Verdicts.

/**
 * `grader` of `verdicts.json` (D33 as amended on 2026-12-08): the model and the reasoning effort
 * the grading agent was started with, added by the agent or person that started it, never by the
 * grading agent itself.
 */
export const GraderAgentSchema = z.object({
  model: z.string().trim().min(1),
  effort: z.string().trim().min(1).nullable().optional(),
});
export type GraderAgentDeclaration = {
  readonly model: string;
  /** `null` when none was stated. */
  readonly effort: string | null;
};

const VerdictsFileSchema = z.object({
  questionsSha256: z.string(),
  // Checked after the verdicts, with a message that says who adds it.
  grader: z.unknown().optional(),
  verdicts: z.array(z.unknown()),
});

/** The refusal of a missing or invalid `grader`: what to add, and who adds it. */
export const GRADER_PROBLEM = `${GRADING_FILES.verdicts} has no valid "grader": the agent that started the grading agent adds "grader": { "model": "<model>", "effort": "<effort, or null>" }, the model and the reasoning effort it started the grading agent with; the grading agent does not state them`;

/** The JSON Schema (draft 7) of `verdicts.json`, written as `verdicts.schema.json`. */
export function verdictsJsonSchemaDocument(): Record<string, unknown> {
  const id = z.string().regex(/^q[1-9][0-9]*$/);
  const verdict = z.union([
    GRADER_ANSWER_SCHEMAS.rubric.extend({ id }),
    GRADER_ANSWER_SCHEMAS.language.extend({ id }),
    GRADER_ANSWER_SCHEMAS.claim.extend({ id }),
  ]);
  const schema = z.object({
    questionsSha256: Sha256Schema,
    grader: GraderAgentSchema.optional().describe(
      "Added by the agent that started the grading agent, before askfolio eval score: the model and reasoning effort it started it with. Never written by the grading agent.",
    ),
    verdicts: z.array(verdict),
  });
  return z.toJSONSchema(schema, {
    target: "draft-7",
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
}

/** The verdict shape of each task, as a refusal names it. */
const EXPECTED: Record<GraderTask, string> = {
  rubric: '{ "id", "pass": true|false, "reason": "<one sentence>" }',
  language: '{ "id", "language": "<ISO 639-1 code>" }',
  claim: '{ "id", "claims": true|false, "reason": "<one sentence>" }',
};

/** One problem of `verdicts.json`: the question it concerns (`null`: the whole file). */
export type VerdictProblem = { readonly id: string | null; readonly message: string };

export type VerdictsCheck =
  | {
      readonly ok: true;
      readonly agent: GraderAgentDeclaration;
      /** The verdict of each question, by identifier, as written. */
      readonly verdicts: ReadonlyMap<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly code: Extract<CliErrorCode, "verdicts_missing" | "verdicts_invalid">;
      /** Verdicts read, `0` when the file could not be read as verdicts. */
      readonly count: number;
      readonly problems: readonly VerdictProblem[];
    };

/**
 * Checks the text of `verdicts.json` (`null`: no such file) against the run's questions: the
 * file's schema, `questionsSha256`, then every verdict (identifier known and given once, schema of
 * its task), then the questions without a verdict. Every problem is reported.
 */
export function checkVerdicts(
  text: string | null,
  questions: readonly IdentifiedQuestion[],
): VerdictsCheck {
  const invalid = (problems: VerdictProblem[], count = 0): VerdictsCheck => ({
    ok: false,
    code: "verdicts_invalid",
    count,
    problems,
  });
  if (text === null) {
    return {
      ok: false,
      code: "verdicts_missing",
      count: 0,
      problems: [{ id: null, message: `no ${GRADING_FILES.verdicts}` }],
    };
  }
  const parsed = parseJsonText(text, GRADING_FILES.verdicts);
  if ("error" in parsed) return invalid([{ id: null, message: parsed.error }]);
  const file = VerdictsFileSchema.safeParse(parsed.value);
  if (!file.success) {
    return invalid(
      file.error.issues.map((issue) => ({
        id: null,
        message: `${GRADING_FILES.verdicts}${issue.path.length === 0 ? "" : ` ${issue.path.map(String).join(".")}`}: ${issue.message}`,
      })),
    );
  }
  const { verdicts } = file.data;
  if (file.data.questionsSha256 !== questionsSha256(questions)) {
    return invalid(
      [
        {
          id: null,
          message: `questionsSha256 is not the one of this run's questions: the verdicts were written for another run; copy it from this directory's ${GRADING_FILES.questions} and grade its questions`,
        },
      ],
      verdicts.length,
    );
  }
  const byId = new Map(questions.map((question) => [question.id, question]));
  const given = new Map<string, unknown>();
  const problems: VerdictProblem[] = [];
  const agent = GraderAgentSchema.safeParse(file.data.grader);
  if (!agent.success) problems.push({ id: null, message: GRADER_PROBLEM });
  verdicts.forEach((verdict, index) => {
    const id =
      typeof verdict === "object" && verdict !== null && !Array.isArray(verdict)
        ? (verdict as { id?: unknown }).id
        : undefined;
    if (typeof id !== "string") {
      problems.push({ id: null, message: `verdicts[${index}]: no "id"` });
      return;
    }
    const question = byId.get(id);
    if (question === undefined) {
      problems.push({ id, message: `${id}: no such question` });
      return;
    }
    if (given.has(id)) {
      problems.push({ id, message: `${id}: given more than once` });
      return;
    }
    given.set(id, verdict);
    if (!GRADER_ANSWER_SCHEMAS[question.task].safeParse(verdict).success) {
      problems.push({
        id,
        message: `${id}: off schema for the task "${question.task}": expected ${EXPECTED[question.task]}`,
      });
    }
  });
  const missing = questions.filter((question) => !given.has(question.id)).map((q) => q.id);
  if (missing.length > 0) {
    problems.push({
      id: null,
      message: `no verdict for ${missing.length} question${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`,
    });
  }
  if (problems.length > 0 || !agent.success) {
    const onlyMissing = problems.length === 1 && missing.length > 0;
    return {
      ok: false,
      code: onlyMissing ? "verdicts_missing" : "verdicts_invalid",
      count: verdicts.length,
      problems,
    };
  }
  return {
    ok: true,
    agent: { model: agent.data.model, effort: agent.data.effort ?? null },
    verdicts: given,
  };
}

/**
 * A grader that answers the run's questions from checked verdicts. It is asked the same calls as
 * the collector, in the same order; a call that is not the next question is a defect of the CLI.
 */
export function verdictGrader(
  questions: readonly IdentifiedQuestion[],
  verdicts: ReadonlyMap<string, unknown>,
  model: string,
): Grader {
  let next = 0;
  const ask: AskGrader = async (question, schema) => {
    const expected = questions[next];
    next += 1;
    const { id, ...asked } = expected ?? { id: "" };
    if (expected === undefined || JSON.stringify(asked) !== JSON.stringify(question)) {
      throw new CliError("internal_error", "the run's questions changed while it was scored");
    }
    const parsed = schema.safeParse(verdicts.get(id));
    if (!parsed.success) {
      throw new CliError("internal_error", `the verdict of ${id} was not checked`);
    }
    return { ok: true, value: parsed.data };
  };
  return graderOf(model, ask);
}

/** `graderModel` of a local run: `<model>`, then ` (effort <effort>)` when stated. */
export function declaredModel(agent: GraderAgentDeclaration): string {
  return `${agent.model}${agent.effort === null ? "" : ` (effort ${agent.effort})`}`;
}

// The directory.

const DIR_NAME = /^[0-9]{8}T[0-9]{6}Z(?:-[1-9][0-9]*)?$/;

/** A grading directory as printed, its files, and the command that scores it. */
export type GradingDisplay = {
  readonly dir: string;
  file(name: string): string;
  /** `askfolio eval score <dir>`, with `--workspace <value>` when the command was given it. */
  readonly scoreCommand: string;
};

/**
 * A command argument as printed: quoted when it holds a space, a shell character or a backslash
 * (a Windows path pasted unquoted into Git Bash loses its backslashes).
 */
function shellArg(value: string): string {
  return /[\s"'$`&|;<>()*?!#~\\]/.test(value) ? `"${value}"` : value;
}

/**
 * How a grading directory is printed so that it works when pasted from the same current directory
 * with the same `--workspace` (docs/07 §2.7): `.askfolio/evals/<name>` when the current directory
 * is the workspace root and the directory is one of its runs, its absolute path otherwise; the
 * score command repeats `--workspace <value>` when it was given.
 */
export function gradingDisplay(
  paths: WorkspacePaths,
  dir: string,
  cwd: string,
  workspaceFlag: string | undefined,
): GradingDisplay {
  const short =
    resolve(cwd) === resolve(paths.root) && resolve(dirname(dir)) === resolve(paths.evalsDir);
  const shown = short ? `${STATE_DIR}/evals/${basename(dir)}` : resolve(dir);
  const workspace = workspaceFlag === undefined ? "" : ` --workspace ${shellArg(workspaceFlag)}`;
  return {
    dir: shown,
    file: (name) => (short ? `${shown}/${name}` : join(shown, name)),
    scoreCommand: `askfolio eval score ${shellArg(shown)}${workspace}`,
  };
}

/**
 * Creates `.askfolio/evals/<UTC timestamp>/` (`-2`, `-3`… when one of the same second exists)
 * and writes the four files of a run into it, the record last; returns the directory.
 */
export async function writeGradingDir(
  paths: WorkspacePaths,
  startedAt: Date,
  files: {
    readonly instructions: string;
    readonly questions: readonly IdentifiedQuestion[];
    readonly record: RunRecord;
  },
  output: Output,
): Promise<string> {
  await mkdir(paths.evalsDir, { recursive: true });
  const stem = compactUtc(startedAt);
  let dir = join(paths.evalsDir, stem);
  for (let n = 2; ; n += 1) {
    try {
      await mkdir(dir);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      dir = join(paths.evalsDir, `${stem}-${n}`);
    }
  }
  const write = (name: string, text: string) => writeFileAtomic(join(dir, name), text, output);
  await write(GRADING_FILES.instructions, files.instructions);
  await write(GRADING_FILES.questions, questionsFileText(files.questions));
  await write(GRADING_FILES.schema, `${JSON.stringify(verdictsJsonSchemaDocument(), null, 2)}\n`);
  await write(GRADING_FILES.run, `${JSON.stringify(files.record, null, 2)}\n`);
  return dir;
}

/** The latest grading directory of the workspace: the greatest name, in byte order. */
export async function latestGradingDir(paths: WorkspacePaths): Promise<string> {
  let names: string[];
  try {
    names = await readdir(paths.evalsDir);
  } catch {
    names = [];
  }
  const latest = names
    .filter((name) => DIR_NAME.test(name))
    .sort()
    .at(-1);
  if (latest === undefined) {
    throw usageError(`no grading directory in ${STATE_DIR}/evals/; run: askfolio eval`);
  }
  return join(paths.evalsDir, latest);
}

async function readRegularFile(path: string): Promise<string | null> {
  try {
    return (await lstat(path)).isFile() ? await readFile(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** The text of `verdicts.json` in `dir`, `null` when there is no such regular file. */
export function readVerdictsText(dir: string): Promise<string | null> {
  return readRegularFile(join(dir, GRADING_FILES.verdicts));
}

/**
 * The record of the grading directory `dir`. A usage error (exit 2) when `dir` holds no
 * `run.json` this version of the CLI wrote and can read.
 */
export async function readRunRecord(
  dir: string,
  label: string,
  cliVersion: string,
): Promise<RunRecord> {
  const refuse = (why: string): never => {
    throw usageError(
      `${label} is not a grading directory this CLI can score: ${why}; run: askfolio eval`,
    );
  };
  const text = await readRegularFile(join(dir, GRADING_FILES.run));
  if (text === null) return refuse(`no ${GRADING_FILES.run}`);
  const parsed = parseJsonText(text, GRADING_FILES.run);
  if ("error" in parsed) return refuse(parsed.error);
  const record = RunRecordSchema.safeParse(parsed.value);
  if (!record.success) return refuse(`${GRADING_FILES.run} is damaged or of another format`);
  if (record.data.cliVersion !== cliVersion) {
    return refuse(`it was written by askfolio ${record.data.cliVersion}, this is ${cliVersion}`);
  }
  // The envelope and the cases' shape are checked; the rest was written by this version.
  return parsed.value as RunRecord;
}
