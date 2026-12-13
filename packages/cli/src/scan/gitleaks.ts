// gitleaks (docs/04 §5.2): `gitleaks dir` over the scanned directory with the exact command line
// of the specification. `--config` points at a temporary `gitleaks.toml` that only extends the
// default rules, `--gitleaks-ignore-path` at an empty file and `--ignore-gitleaks-allow` is set, so
// a `.gitleaks.toml`, `.gitleaksignore` or `gitleaks:allow` comment inside the scanned tree cannot
// silence a finding. The JSON report goes to a temporary file (`--report-path`), redacted
// (`--redact`). Exit 0 is clean, 99 means findings, anything else is a scanner error; so is a
// report that does not parse or does not agree with the exit code.
//
// A finding's fingerprint is computed like a built-in one: the matched span is re-read from the
// file at the reported lines and columns and hashed in memory. Columns are 1-based byte
// columns, end inclusive, exact on line 1; on every later line gitleaks reports both one byte too
// far right (it counts from the preceding newline; checked with gitleaks 8.30.1): the start column
// is corrected when the match starts after line 1, the end column when it ends after line 1. The
// redacted `Match` (the secret replaced with `REDACTED`; entirely `REDACTED` for rules without a
// secret group) must fit the span; when the corrected span does not, the other combinations are
// tried, and a finding that fits none cannot be located and fails the scan.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EnvInput } from "@askfolio/shared";
import {
  mapReportedPath,
  type RawFinding,
  type ScannerRunner,
  type ScanView,
  scannerError,
} from "./external.js";
import { fingerprintOf, previewOf } from "./rules.js";

/** Exit code of `--exit-code` when gitleaks finds leaks. */
export const GITLEAKS_FINDINGS_EXIT = 99;
/** The temporary configuration: the default rules, nothing else. */
export const GITLEAKS_CONFIG = "[extend]\nuseDefault = true\n";
/** Placeholder gitleaks writes in place of the secret with `--redact`. */
const REDACTED = "REDACTED";

export type GitleaksFiles = {
  readonly config: string;
  readonly ignore: string;
  readonly report: string;
};

/** The temporary files of a run, in `tmp`. */
export function gitleaksFiles(tmp: string): GitleaksFiles {
  return {
    config: join(tmp, "gitleaks.toml"),
    ignore: join(tmp, "empty"),
    report: join(tmp, "gitleaks.json"),
  };
}

/** The command line of docs/04 §5.2, as an argument array. */
export function gitleaksArgs(dir: string, files: GitleaksFiles): string[] {
  return [
    "dir",
    dir,
    "--config",
    files.config,
    "--gitleaks-ignore-path",
    files.ignore,
    "--ignore-gitleaks-allow",
    "--no-banner",
    "--redact",
    "--report-format",
    "json",
    "--report-path",
    files.report,
    "--exit-code",
    String(GITLEAKS_FINDINGS_EXIT),
  ];
}

/** The fields of a gitleaks finding the scan uses. */
export type GitleaksFinding = {
  readonly ruleId: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn: number;
  readonly endColumn: number;
  /** The redacted match. */
  readonly match: string;
};

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/** Parses the JSON report; `null` when it is not an array of well-formed findings. */
export function parseGitleaksReport(text: string): GitleaksFinding[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const findings: GitleaksFinding[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item !== "object" || item === null) return null;
    const entry = item as Record<string, unknown>;
    const { RuleID, File, StartLine, EndLine, StartColumn, EndColumn, Match } = entry;
    if (typeof RuleID !== "string" || RuleID.trim() === "") return null;
    if (typeof File !== "string" || File === "" || typeof Match !== "string") return null;
    if (!positive(StartLine) || !positive(EndLine) || !positive(StartColumn)) return null;
    if (!positive(EndColumn) || EndLine < StartLine) return null;
    if (EndLine === StartLine && EndColumn < StartColumn) return null;
    findings.push({
      ruleId: RuleID.trim().replace(/\s+/g, "-"),
      file: File,
      startLine: StartLine,
      endLine: EndLine,
      startColumn: StartColumn,
      endColumn: EndColumn,
      match: Match,
    });
  }
  return findings;
}

/** The lines of a file as bytes: split on LF, a trailing CR removed. */
export function byteLines(content: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (;;) {
    const end = content.indexOf(0x0a, start);
    const line = content.subarray(start, end === -1 ? content.length : end);
    lines.push(line.at(-1) === 0x0d ? line.subarray(0, -1) : line);
    if (end === -1) return lines;
    start = end + 1;
  }
}

const LF = Buffer.from([0x0a]);

/**
 * The bytes from `startColumn - 1 - startShift` on the first line to `endColumn - endShift`
 * (exclusive) on the last, lines joined with LF.
 */
function span(
  lines: readonly Buffer[],
  finding: GitleaksFinding,
  startShift: number,
  endShift: number,
): Buffer | null {
  const first = lines[finding.startLine - 1];
  const last = lines[finding.endLine - 1];
  if (first === undefined || last === undefined) return null;
  const start = finding.startColumn - 1 - startShift;
  const end = finding.endColumn - endShift;
  if (start < 0 || start > first.length || end < 0 || end > last.length) return null;
  if (finding.startLine === finding.endLine) {
    return end > start ? first.subarray(start, end) : null;
  }
  const middle = lines.slice(finding.startLine, finding.endLine - 1);
  const parts = [first.subarray(start), ...middle, last.subarray(0, end)];
  return Buffer.concat(parts.flatMap((part, i) => (i === 0 ? [part] : [LF, part])));
}

/**
 * Column corrections (start, end) to try, in order: gitleaks' own convention first (one byte on
 * lines after the first), then the other combinations, for a release that reports otherwise.
 */
export function columnShifts(finding: GitleaksFinding): (readonly [number, number])[] {
  const expected = [finding.startLine > 1 ? 1 : 0, finding.endLine > 1 ? 1 : 0] as const;
  const all: (readonly [number, number])[] =
    finding.startLine === finding.endLine
      ? [
          [0, 0],
          [1, 1],
        ]
      : [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ];
  return [expected, ...all.filter(([start, end]) => start !== expected[0] || end !== expected[1])];
}

/** `true` when `text` is what the redacted `match` describes. */
function fitsMatch(text: string, match: string): boolean {
  if (!match.includes(REDACTED)) return text === match;
  const parts = match.split(REDACTED).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("[\\s\\S]+")}$`).test(text);
}

/** The matched text of a finding, re-read from the file's lines; `null` when it cannot be found. */
export function locateMatch(lines: readonly Buffer[], finding: GitleaksFinding): string | null {
  for (const [startShift, endShift] of columnShifts(finding)) {
    const bytes = span(lines, finding, startShift, endShift);
    if (bytes === null) continue;
    const text = bytes.toString("utf8");
    if (fitsMatch(text, finding.match)) return text;
  }
  return null;
}

export type GitleaksRun = {
  readonly view: ScanView;
  readonly tmp: string;
  readonly target: string;
  readonly runner: ScannerRunner;
  readonly env: EnvInput;
  /** The directory the finding paths are relative to. */
  readonly root: string;
};

async function readReport(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Runs gitleaks; `null` when it is not installed. */
export async function runGitleaks(run: GitleaksRun): Promise<RawFinding[] | null> {
  const files = gitleaksFiles(run.tmp);
  await writeFile(files.config, GITLEAKS_CONFIG);
  await writeFile(files.ignore, "");
  const result = await run.runner("gitleaks", gitleaksArgs(run.view.dir, files), {
    env: run.env,
    cwd: run.tmp,
  });
  if (result === null) return null;
  if (result.code !== 0 && result.code !== GITLEAKS_FINDINGS_EXIT) {
    throw scannerError("gitleaks", run.target, `exited with code ${result.code}`);
  }
  const report = await readReport(files.report);
  const parsed = report === null ? null : parseGitleaksReport(report);
  if (parsed === null) {
    throw scannerError("gitleaks", run.target, "wrote a report that cannot be parsed");
  }
  if ((result.code === 0) !== (parsed.length === 0)) {
    throw scannerError(
      "gitleaks",
      run.target,
      `exited with code ${result.code} but reported ${parsed.length} findings`,
    );
  }
  const findings: RawFinding[] = [];
  const lines = new Map<string, Buffer[]>();
  for (const finding of parsed) {
    const path = mapReportedPath(run.view, finding.file);
    if (path === null) {
      throw scannerError("gitleaks", run.target, "reported a file outside the scanned set");
    }
    let fileLines = lines.get(path);
    if (fileLines === undefined) {
      fileLines = byteLines(await readFile(join(run.root, ...path.split("/"))));
      lines.set(path, fileLines);
    }
    const text = locateMatch(fileLines, finding);
    if (text === null) {
      throw scannerError(
        "gitleaks",
        run.target,
        `reported ${finding.ruleId} at ${path}:${finding.startLine}, where its match cannot be located`,
      );
    }
    findings.push({
      path,
      line: finding.startLine,
      rule: `gitleaks:${finding.ruleId}`,
      fingerprint: fingerprintOf(text),
      preview: previewOf(text),
    });
  }
  return findings;
}
