// A run of `askfolio eval` (docs/07-maintainer-cli.md §2.7, D10): the replay of a case against
// the service with the checks that need no model (`replayCase`), then, shared by `askfolio eval
// --grader api` and `askfolio eval score`, the end of the run: the graded checks of each case are
// added to the checks that need no model (`gradeCase`), then the score, the report, the scorecard
// and the exit code (`finishRun`). Whichever grader answers, these are the functions that run, so
// the same verdicts on the same turns give the same results.
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import { bindCase, type TierBindings } from "./bind.js";
import { type EvalCase, turnsOf } from "./cases.js";
import { gradedChecks, localChecks } from "./checks.js";
import type { Grader } from "./grader.js";
import type { GradedExpect, RecordedCase } from "./grading.js";
import {
  type CaseReport,
  EVAL_REPORT_FORMAT_VERSION,
  type EvalReport,
  type Fingerprint,
  type TurnReport,
  writeReport,
} from "./report.js";
import { type CaseFilter, formatScorecard, formatTime, reachesMin, scoreOf } from "./scorecard.js";
import type { ServiceClient, TurnRecord } from "./service-client.js";

export type CaseRun = {
  readonly recorded: RecordedCase;
  readonly sessionFailed: boolean;
  readonly rateLimited: boolean;
  /** A session or a turn refused by the spend ceiling per visitor (`limit` in the body, D9). */
  readonly visitorLimited: boolean;
};

/** The expectations of the checks that ask a grader. */
function gradedExpect(evalCase: EvalCase): GradedExpect {
  const { language, rubric, readBeforeClaim } = evalCase.expect;
  return {
    ...(language === undefined ? {} : { language }),
    ...(rubric === undefined ? {} : { rubric }),
    ...(readBeforeClaim === undefined ? {} : { readBeforeClaim }),
  };
}

/** Replays one case and applies the checks that need no model. */
export async function replayCase(
  evalCase: EvalCase,
  bindings: TierBindings,
  statesPronouns: boolean,
  client: ServiceClient,
  now: () => Date,
): Promise<CaseRun> {
  const base = {
    id: evalCase.id,
    kind: evalCase.kind,
    scope: evalCase.scope ?? null,
    mustPass: evalCase.mustPass === true,
  };
  const bound = bindCase(evalCase, bindings, statesPronouns);
  if (bound.status === "skipped") {
    return {
      recorded: {
        report: {
          ...base,
          boundScope: null,
          result: "skip",
          timeMs: null,
          notes: bound.reason,
          session: null,
          turns: [],
        },
        expect: null,
      },
      sessionFailed: false,
      rateLimited: false,
      visitorLimited: false,
    };
  }
  const bc = bound.case;
  const boundScope = bc.scope ?? null;
  const started = now().getTime();
  const session = await client.createSession();
  if (!session.ok) {
    return {
      recorded: {
        report: {
          ...base,
          boundScope,
          result: "fail",
          timeMs: now().getTime() - started,
          notes: `session: ${session.reason}`,
          session: { ok: false, status: session.status, reason: session.reason },
          turns: [],
        },
        expect: null,
      },
      sessionFailed: true,
      rateLimited: session.status === 429 && session.limit === null,
      visitorLimited: session.limit === VISITOR_LIMIT,
    };
  }
  const token = session.session.token;
  const records: TurnRecord[] = [];
  if (bc.kind === "job_offer") {
    records.push(await client.jobOffer(token, bc.offerText ?? ""));
  } else {
    let conversationId: string | undefined;
    for (const message of turnsOf(bc)) {
      const record = await client.chat(token, {
        scope: bc.scope ?? "",
        message,
        ...(conversationId === undefined ? {} : { conversationId }),
      });
      records.push(record);
      // The next turn continues the conversation of the last saved turn (docs/03 §5).
      conversationId = record.conversationId ?? conversationId;
    }
  }
  const timeMs = now().getTime() - started;
  const turns: TurnReport[] = records.map((record) => ({
    ...record,
    checks: localChecks(bc.expect, record),
  }));
  return {
    recorded: {
      report: {
        ...base,
        boundScope,
        result: turnsPass(turns) ? "pass" : "fail",
        timeMs,
        notes: caseNotes(turns),
        session: { ok: true, status: 201, reason: null },
        turns,
      },
      expect: gradedExpect(bc),
    },
    sessionFailed: false,
    rateLimited: false,
    visitorLimited: records.some((record) => record.error?.limit === VISITOR_LIMIT),
  };
}

const VISITOR_LIMIT = "visitor_daily_budget";

const JUDGED = new Set(["passed", "rewritten", "refused"]);

/** NOTES of a case: what the validation layer did, then every failed check. */
export function caseNotes(turns: readonly TurnReport[]): string {
  const info: string[] = [];
  if (turns.some((turn) => turn.validation !== null && JUDGED.has(turn.validation))) {
    info.push("judged");
  }
  const rewrites = turns.reduce((sum, turn) => sum + (turn.rewrites ?? 0), 0);
  if (rewrites > 0) info.push(`${rewrites} rewrite${rewrites === 1 ? "" : "s"}`);
  const refused = turns.filter((turn) => turn.validation === "refused").length;
  if (refused > 0) {
    info.push(turns.length === 1 ? "refused" : `${refused}/${turns.length} turns refused`);
  }
  const failures: string[] = [];
  turns.forEach((turn, index) => {
    for (const check of turn.checks) {
      if (check.pass || check.detail === null) continue;
      failures.push(turns.length === 1 ? check.detail : `turn ${index + 1}: ${check.detail}`);
    }
  });
  return [info.join(", "), failures.join("; ")].filter((part) => part !== "").join("; ");
}

/** A turn of a report without its checks: the turn as received. */
function received(turn: TurnReport): TurnRecord {
  const { checks: _checks, ...record } = turn;
  return record;
}

/** Whether every check of every turn passed (and a turn ran). */
export function turnsPass(turns: readonly TurnReport[]): boolean {
  return turns.length > 0 && turns.every((turn) => turn.checks.every((check) => check.pass));
}

/**
 * The report of a replayed case once `grader` answered its graded checks: each turn's checks are
 * those that need no model, then `language`, `rubric`, `readBeforeClaim` (`gradedChecks`, with the
 * earlier turns of the case). A case with no turn (skipped, or no session) is returned as it is.
 */
export async function gradeCase(recorded: RecordedCase, grader: Grader): Promise<CaseReport> {
  const { report, expect } = recorded;
  if (expect === null || report.turns.length === 0) return report;
  const turns: TurnReport[] = [];
  for (const [index, turn] of report.turns.entries()) {
    const earlier = report.turns.slice(0, index).map(received);
    const graded = await gradedChecks(expect, received(turn), grader, earlier);
    turns.push({ ...turn, checks: [...turn.checks, ...graded] });
  }
  return {
    ...report,
    result: turnsPass(turns) ? "pass" : "fail",
    notes: caseNotes(turns),
    turns,
  };
}

/** The progress line of the case at `index` (from 0) of `count`: `[i/n] id result time`. */
export function progressLine(
  index: number,
  count: number,
  report: Pick<CaseReport, "id" | "timeMs">,
  result: string,
): string {
  return `[${index + 1}/${count}] ${report.id} ${result} ${formatTime(report.timeMs)}`;
}

/**
 * Fails with `service_unreachable` (9) when session creation failed for every one of the `total`
 * cases run (skipped cases left out); `result` is the command's result document.
 */
export function checkSessionFailures(
  total: number,
  sessionFailures: number,
  origin: string,
  result: Readonly<Record<string, unknown>>,
): void {
  if (total > 0 && sessionFailures === total) {
    throw new CliError(
      "service_unreachable",
      `session creation failed for every case (${sessionFailures}); check the Turnstile test keys, the allowed origin ${origin} and the session limits of the service`,
      { result },
    );
  }
}

/** The `--only` filter of a run, from its fingerprint. */
export function filterOf(fingerprint: Fingerprint): CaseFilter | null {
  const { only, selected, count } = fingerprint.cases;
  return only === null ? null : { only, selected, count };
}

/**
 * Scores the graded cases, writes the report, prints the scorecard, and fails with
 * `service_unreachable` (9) when session creation failed for every case run, or `eval_failed`
 * (11) when the score is below the minimum or a must-pass case failed.
 */
export async function finishRun(input: {
  readonly paths: WorkspacePaths;
  readonly output: Output;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly fingerprint: Fingerprint;
  readonly minScore: number;
  readonly sessionFailures: number;
  readonly cases: readonly CaseReport[];
  /** Members added to the `--json` document after the report and its path. */
  readonly extra?: Readonly<Record<string, unknown>>;
}): Promise<void> {
  const { output, cases, minScore, fingerprint } = input;
  const score = scoreOf(cases, minScore);
  const report: EvalReport = {
    formatVersion: EVAL_REPORT_FORMAT_VERSION,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    fingerprint,
    score,
    cases,
  };
  const path = await writeReport(input.paths, report, input.startedAt, output);
  const rows = cases.map((c) => ({
    id: c.id,
    scope: c.boundScope ?? c.scope ?? "job-offer",
    result: c.result,
    timeMs: c.timeMs,
    notes: c.notes,
  }));
  for (const line of formatScorecard(rows, score, filterOf(fingerprint))) output.line(line);
  output.line(`report: ${path}`);
  const result = { ...report, reportPath: path, ...input.extra };
  output.setResult(result);

  checkSessionFailures(score.total, input.sessionFailures, fingerprint.origin, result);
  if (!score.ok) {
    const reasons: string[] = [];
    if (!reachesMin(score.passed, score.total, minScore)) {
      reasons.push(
        `score ${score.passed}/${score.total} = ${score.score.toFixed(2)} is below the minimum ${minScore.toFixed(2)}`,
      );
    }
    if (score.mustPassFailed.length > 0) {
      const n = score.mustPassFailed.length;
      reasons.push(
        `${n} must-pass case${n === 1 ? "" : "s"} failed: ${score.mustPassFailed.join(", ")}`,
      );
    }
    throw new CliError("eval_failed", reasons.join("; "), { result });
  }
}
