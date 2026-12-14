// The report of `askfolio eval` (docs/07-maintainer-cli.md §2.7): every case result and the
// configuration fingerprint (service health version, snapshot versions, grader model and prompt,
// case set and its `--only` filter), written to `.askfolio/reports/eval-<UTC timestamp>.json` and,
// with `--json`, to stdout. Offer texts are not copied into it: the case file holds them. The
// format is version 1: members are added to it (`mustPass`, `toolCalls`, `score.mustPassFailed`,
// `cases.only`, `cases.selected`, and the grader members `grader`, `graderAgent`,
// `graderInstructions`, D10), never removed or changed, so its version stays 1.
import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { snapshotVersionOf } from "@askfolio/shared";
import { writeFileAtomic } from "../atomic-write.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import type { CheckResult } from "./checks.js";
import type { CaseOutcome, Score } from "./scorecard.js";
import type { TurnRecord } from "./service-client.js";

export const EVAL_REPORT_FORMAT_VERSION = 1;

export type TurnReport = TurnRecord & { readonly checks: readonly CheckResult[] };

export type CaseReport = {
  readonly id: string;
  readonly kind: "chat" | "job_offer";
  /** The scope as the case file writes it (a tier placeholder included); `null` for a job offer. */
  readonly scope: string | null;
  /** The scope sent, after tier binding; `null` for a job offer or a skipped case. */
  readonly boundScope: string | null;
  readonly result: CaseOutcome;
  /** The case's `mustPass`: a failure fails the run whatever the score. */
  readonly mustPass: boolean;
  readonly timeMs: number | null;
  readonly notes: string;
  /** Session creation: `null` for a skipped case. */
  readonly session: {
    readonly ok: boolean;
    readonly status: number | null;
    readonly reason: string | null;
  } | null;
  readonly turns: readonly TurnReport[];
};

export type Fingerprint = {
  readonly cliVersion: string;
  readonly serviceUrl: string;
  readonly origin: string;
  /** From `GET /v1/health`; `null` when it did not answer the documented shape. */
  readonly serviceVersion: string | null;
  readonly serviceSnapshotVersion: string | null;
  readonly serviceState: string | null;
  readonly serviceBudget: string | null;
  /** `snapshotVersion` of the workspace's built manifest, `null` without one. */
  readonly workspaceSnapshotVersion: string | null;
  /** The API grader's model; for a local run, the statement of the agent that started the grading agent as one string (D10). */
  readonly graderModel: string;
  /** The version of `eval-grader.md` whose criteria the grader followed. */
  readonly graderPrompt: string;
  /** Who graded (D10): the local agent or the API grader. */
  readonly grader: "local" | "api";
  /**
   * The model and effort the local grading agent was started with, as the agent that started it
   * stated them in `verdicts.json`; `null` for the API grader (D10).
   */
  readonly graderAgent: {
    readonly model: string;
    readonly effort: string | null;
  } | null;
  /** The local agent's instructions, `eval-grader-local@<n>`; `null` for the API grader (D10). */
  readonly graderInstructions: string | null;
  readonly cases: {
    readonly source: string;
    readonly sha256: string;
    /** The cases of the file. */
    readonly count: number;
    /** The `--only` entries, trimmed and deduplicated; `null` without the filter. */
    readonly only: readonly string[] | null;
    /** The cases selected (all of the file without `--only`), skipped ones included. */
    readonly selected: number;
  };
};

/** The grader members of a fingerprint. */
export type GraderFingerprint = Pick<
  Fingerprint,
  "graderModel" | "graderPrompt" | "grader" | "graderAgent" | "graderInstructions"
>;

export type EvalReport = {
  readonly formatVersion: typeof EVAL_REPORT_FORMAT_VERSION;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly fingerprint: Fingerprint;
  readonly score: Score;
  readonly cases: readonly CaseReport[];
};

/** `20261027T101500Z` (UTC, no separator a file system refuses), as a snapshot version. */
export function compactUtc(time: Date): string {
  return snapshotVersionOf(time.toISOString());
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes the report under `.askfolio/reports/` as `eval-<UTC timestamp>.json` (`-2`, `-3`… when a
 * report of the same second exists); returns its path.
 */
export async function writeReport(
  paths: WorkspacePaths,
  report: EvalReport,
  startedAt: Date,
  output: Output,
): Promise<string> {
  await mkdir(paths.reportsDir, { recursive: true });
  const stem = `eval-${compactUtc(startedAt)}`;
  let path = join(paths.reportsDir, `${stem}.json`);
  for (let n = 2; await exists(path); n += 1) path = join(paths.reportsDir, `${stem}-${n}.json`);
  await writeFileAtomic(path, `${JSON.stringify(report, null, 2)}\n`, output);
  return path;
}
