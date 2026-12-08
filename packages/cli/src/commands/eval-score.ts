// `askfolio eval score [<directory>] [--grader local|api] [--model <id>]`
// (docs/07-maintainer-cli.md §2.7, §3.9; D33): completes a run of `askfolio eval` from its grading
// directory, the latest of `.askfolio/evals/` without an argument. With the local grader it checks
// the agent's `verdicts.json` against the run's questions and refuses, naming each identifier,
// verdicts that are missing (`verdicts_missing`, exit 6) or invalid (`verdicts_invalid`, exit 6),
// writing nothing; with `--grader api` it asks the API grader the same questions instead. Then the
// checks are completed through the code `eval --grader api` uses, and the scorecard, the report
// and the exit code (0, 11, 9) are those of that path. A directory this version cannot score is a
// usage error (exit 2). No service request, no workspace lock; it never changes the directory.

import { resolve } from "node:path";
import type { CliConfig } from "@askfolio/shared";
import type { CliContext } from "../environment.js";
import { CliError, usageError } from "../errors.js";
import type { Grader } from "../eval/grader.js";
import {
  checkVerdicts,
  declaredModel,
  GRADING_FILES,
  gradingDisplay,
  latestGradingDir,
  questionCollector,
  questionsSha256,
  readRunRecord,
  readVerdictsText,
  verdictGrader,
} from "../eval/grading.js";
import type { CaseReport } from "../eval/report.js";
import { finishRun, gradeCase } from "../eval/score.js";
import { formatTime } from "../eval/scorecard.js";
import type { Output } from "../output.js";
import { cliVersion } from "../version.js";
import { findWorkspace } from "../workspace.js";
import { apiGrader, type EvalServices, type GraderFingerprint, withGrader } from "./eval.js";

export type EvalScoreOptions = {
  readonly workspace: string | undefined;
  readonly directory: string | undefined;
  readonly model: string | undefined;
};

/** `graderModel` of a local run in which no question waited for a verdict. */
export const NO_QUESTION_MODEL = "none (no question to grade)";

export async function evalScoreCommand(
  context: CliContext,
  config: CliConfig<"eval score"> | CliConfig<"eval score --grader api">,
  options: EvalScoreOptions,
  output: Output,
  services: EvalServices = {},
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  const dir =
    options.directory === undefined
      ? await latestGradingDir(paths)
      : resolve(context.cwd, options.directory);
  const shown = gradingDisplay(paths, dir, context.cwd, options.workspace);
  const label = shown.dir;
  const record = await readRunRecord(dir, label, cliVersion());

  // The run's questions, rebuilt by the code that wrote them.
  const collector = questionCollector();
  for (const recorded of record.cases) await gradeCase(recorded, collector.grader);
  const questions = collector.questions;
  if (questionsSha256(questions) !== record.questionsSha256) {
    throw usageError(
      `${label} is not a grading directory this CLI can score: its questions are not those this CLI asks for its turns; run: askfolio eval`,
    );
  }

  let grader: Grader;
  let graderFingerprint: GraderFingerprint;
  if (config.command === "eval score --grader api") {
    const api = await apiGrader(config, options.model, services);
    grader = api.grader;
    graderFingerprint = api.fingerprint;
  } else {
    // The versions the agent's instructions were built from, recorded by `eval`.
    const { graderPrompt, graderInstructions } = record;
    if (questions.length === 0) {
      // Nothing to grade: verdicts.json is not read (docs/07 §2.7).
      grader = verdictGrader([], new Map(), NO_QUESTION_MODEL);
      graderFingerprint = {
        graderModel: NO_QUESTION_MODEL,
        graderPrompt,
        grader: "local",
        graderAgent: null,
        graderInstructions,
      };
    } else {
      const text = await readVerdictsText(dir);
      const check = checkVerdicts(text, questions);
      if (!check.ok) {
        const next = `then run: ${shown.scoreCommand}`;
        const lines =
          text === null
            ? [
                `no ${GRADING_FILES.verdicts} in ${label}: have a separate agent write it following ${shown.file(GRADING_FILES.instructions)}, add its "grader" (the model and effort you started it with), ${next}`,
              ]
            : [
                ...check.problems.map((problem) => problem.message),
                `Fix ${shown.file(GRADING_FILES.verdicts)}, ${next}`,
              ];
        throw new CliError(check.code, lines.join("\n"), {
          result: {
            gradingDir: label,
            questions: questions.length,
            verdicts: check.count,
            problems: check.problems,
          },
        });
      }
      const model = declaredModel(check.agent);
      grader = verdictGrader(questions, check.verdicts, model);
      graderFingerprint = {
        graderModel: model,
        graderPrompt,
        grader: "local",
        graderAgent: check.agent,
        graderInstructions,
      };
    }
  }

  const cases: CaseReport[] = [];
  const api = graderFingerprint.grader === "api";
  for (const [index, recorded] of record.cases.entries()) {
    const report = await gradeCase(recorded, grader);
    cases.push(report);
    // The API grader takes time: one progress line per case, as `eval --grader api` prints.
    if (api) {
      output.progress(
        `[${index + 1}/${record.cases.length}] ${report.id} ${report.result} ${formatTime(report.timeMs)}`,
      );
    }
  }
  await finishRun({
    paths,
    output,
    startedAt: new Date(record.startedAt),
    finishedAt: context.now(),
    fingerprint: withGrader(record.fingerprint, graderFingerprint),
    minScore: record.minScore,
    sessionFailures: record.sessionFailures,
    cases,
    extra: { gradingDir: label },
  });
}
