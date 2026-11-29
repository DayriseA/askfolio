// The scorecard of `askfolio eval` (docs/07-maintainer-cli.md §2.7): one row per case, columns
// CASE, SCOPE, RESULT, TIME and NOTES, then `Score p/t = x (min y) ✔|✖`, then, for a run filtered
// with `--only`, `Only <entries>: <n> of <m> cases`, and, when must-pass cases failed,
// `Must-pass failed: <ids>` (task 56). Skipped cases are listed and left out of the score. Columns
// are at least as wide as in the document's example and grow to fit a longer value with two spaces
// after it; trailing spaces are trimmed.
import { EVAL_NOTES_MAX_CHARS } from "@askfolio/shared";

export type CaseOutcome = "pass" | "fail" | "skip";

export type ScorecardRow = {
  readonly id: string;
  readonly scope: string;
  readonly result: CaseOutcome;
  /** `null` for a skipped case. */
  readonly timeMs: number | null;
  readonly notes: string;
};

export type Score = {
  readonly passed: number;
  /** Cases run: skipped ones are not counted. */
  readonly total: number;
  readonly skipped: number;
  /** `passed / total`, 0 when no case ran. */
  readonly score: number;
  readonly minScore: number;
  /** The must-pass cases that ran and failed, in run order (task 56). */
  readonly mustPassFailed: readonly string[];
  /** The score reaches `minScore` and no must-pass case failed. */
  readonly ok: boolean;
};

/** The `--only` filter of a run, as the scorecard and the report show it (task 56). */
export type CaseFilter = {
  /** The entries, trimmed and deduplicated, in the order given. */
  readonly only: readonly string[];
  /** The cases selected, skipped ones included. */
  readonly selected: number;
  /** The cases of the file. */
  readonly count: number;
};

/** Minimum widths of CASE, SCOPE, RESULT and TIME, those of the §2.7 example. */
const MIN_WIDTHS = [19, 25, 8, 7] as const;
const GAP = 2;

/** Whether `passed` of `total` reaches `minScore`; no case run never does. */
export function reachesMin(passed: number, total: number, minScore: number): boolean {
  // Compared as a fraction, so 9/10 reaches a minimum of 0.9.
  return total > 0 && passed >= minScore * total - 1e-9;
}

export function scoreOf(
  rows: readonly {
    readonly id?: string;
    readonly result: CaseOutcome;
    readonly mustPass?: boolean;
  }[],
  minScore: number,
): Score {
  const run = rows.filter((row) => row.result !== "skip");
  const passed = run.filter((row) => row.result === "pass").length;
  const total = run.length;
  // A skipped must-pass case fails nothing: only the cases that ran count.
  const mustPassFailed = run
    .filter((row) => row.mustPass === true && row.result === "fail")
    .map((row) => row.id ?? "");
  return {
    passed,
    total,
    skipped: rows.length - total,
    score: total === 0 ? 0 : passed / total,
    minScore,
    mustPassFailed,
    ok: reachesMin(passed, total, minScore) && mustPassFailed.length === 0,
  };
}

/** `6.2s`, or `-` for a skipped case. */
export function formatTime(timeMs: number | null): string {
  return timeMs === null ? "-" : `${(timeMs / 1000).toFixed(1)}s`;
}

/** NOTES cut to `EVAL_NOTES_MAX_CHARS` code points, ending with `…` when cut. */
export function shortNotes(notes: string): string {
  const points = Array.from(notes.replace(/\s+/g, " "));
  return points.length <= EVAL_NOTES_MAX_CHARS
    ? points.join("")
    : `${points.slice(0, EVAL_NOTES_MAX_CHARS - 1).join("")}…`;
}

export function scoreLine(score: Score): string {
  return `Score ${score.passed}/${score.total} = ${score.score.toFixed(2)} (min ${score.minScore.toFixed(2)})  ${score.ok ? "✔" : "✖"}`;
}

/** The lines after the score: the `--only` filter, then the must-pass cases that failed. */
export function scoreNotes(score: Score, filter: CaseFilter | null): string[] {
  const lines: string[] = [];
  if (filter !== null) {
    lines.push(`Only ${filter.only.join(",")}: ${filter.selected} of ${filter.count} cases`);
  }
  if (score.mustPassFailed.length > 0) {
    lines.push(`Must-pass failed: ${score.mustPassFailed.join(", ")}`);
  }
  return lines;
}

/** The whole scorecard, one string per line. */
export function formatScorecard(
  rows: readonly ScorecardRow[],
  score: Score,
  filter: CaseFilter | null = null,
): string[] {
  const cells = rows.map((row) => [
    row.id,
    row.scope,
    row.result,
    formatTime(row.timeMs),
    shortNotes(row.notes),
  ]);
  const header = ["CASE", "SCOPE", "RESULT", "TIME", "NOTES"];
  const widths = MIN_WIDTHS.map((min, column) =>
    Math.max(min, ...[header, ...cells].map((line) => Array.from(line[column] ?? "").length + GAP)),
  );
  const render = (line: readonly string[]): string =>
    line
      .map((cell, column) => {
        const width = widths[column];
        return width === undefined ? cell : cell + " ".repeat(width - Array.from(cell).length);
      })
      .join("")
      .trimEnd();
  return [render(header), ...cells.map(render), scoreLine(score), ...scoreNotes(score, filter)];
}
