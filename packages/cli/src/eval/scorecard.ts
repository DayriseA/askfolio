// The scorecard of `askfolio eval` (docs/07-maintainer-cli.md §2.7): one row per case, columns
// CASE, SCOPE, RESULT, TIME and NOTES, then `Score p/t = x (min y) ✔|✖`. Skipped cases are listed
// and left out of the score. Columns are at least as wide as in the document's example and grow
// to fit a longer value with two spaces after it; trailing spaces are trimmed.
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
  readonly ok: boolean;
};

/** Minimum widths of CASE, SCOPE, RESULT and TIME, those of the §2.7 example. */
const MIN_WIDTHS = [19, 25, 8, 7] as const;
const GAP = 2;

export function scoreOf(
  rows: readonly { readonly result: CaseOutcome }[],
  minScore: number,
): Score {
  const run = rows.filter((row) => row.result !== "skip");
  const passed = run.filter((row) => row.result === "pass").length;
  const total = run.length;
  return {
    passed,
    total,
    skipped: rows.length - total,
    score: total === 0 ? 0 : passed / total,
    minScore,
    // Compared as a fraction, so 9/10 reaches a minimum of 0.9.
    ok: total > 0 && passed >= minScore * total - 1e-9,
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

/** The whole scorecard, one string per line. */
export function formatScorecard(rows: readonly ScorecardRow[], score: Score): string[] {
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
  return [render(header), ...cells.map(render), scoreLine(score)];
}
