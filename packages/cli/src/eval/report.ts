// The report of `askfolio eval` (docs/07-maintainer-cli.md §2.7): every case result and the
// configuration fingerprint (service health version, snapshot versions, grader model and prompt,
// case set), written to `.askfolio/reports/eval-<UTC timestamp>.json` and, with `--json`, to
// stdout. Offer texts are not copied into it: the case file holds them.
import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import type { CheckResult } from "./checks.js";
import type { TurnRecord } from "./runner.js";
import type { CaseOutcome, Score } from "./scorecard.js";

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
  readonly graderModel: string;
  readonly graderPrompt: string;
  readonly cases: { readonly source: string; readonly sha256: string; readonly count: number };
};

export type EvalReport = {
  readonly formatVersion: typeof EVAL_REPORT_FORMAT_VERSION;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly fingerprint: Fingerprint;
  readonly score: Score;
  readonly cases: readonly CaseReport[];
};

/** `20261027T101500Z` (UTC, no separator a file system refuses). */
export function compactUtc(time: Date): string {
  return `${time.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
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
