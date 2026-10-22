// trufflehog (docs/04 §5.2): `trufflehog filesystem <dir> --results=verified --json --no-update
// --fail`. It reports verified secrets only; verification calls the issuing provider's API with
// the candidate secret (documented behaviour), and `--no-update` keeps the binary from updating
// itself. Results are JSON lines on stdout, holding the raw secret: each is parsed in memory, its
// raw value hashed into a fingerprint and a preview, and the output dropped. Exit 0 is clean, 183
// means findings (`--fail`), anything else is a scanner error; so is a line that is not a result,
// or a result count that does not agree with the exit code.
import type { EnvInput } from "@askfolio/shared";
import {
  mapReportedPath,
  type RawFinding,
  type ScannerRunner,
  type ScanView,
  scannerError,
} from "./external.js";
import { fingerprintOf, previewOf } from "./rules.js";

/** Exit code of `--fail` when trufflehog finds results. */
export const TRUFFLEHOG_FINDINGS_EXIT = 183;

/** The command line of docs/04 §5.2, as an argument array. */
export function trufflehogArgs(dir: string): string[] {
  return ["filesystem", dir, "--results=verified", "--json", "--no-update", "--fail"];
}

/** The fields of a trufflehog result the scan uses; `raw` must be dropped after hashing. */
export type TrufflehogResult = {
  readonly detector: string;
  readonly file: string;
  /** 1-based; 0 when trufflehog did not report one. */
  readonly line: number;
  readonly raw: string;
};

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Parses one JSON line; `null` when it is not a filesystem result. */
function parseResult(line: string): TrufflehogResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const result = record(parsed);
  const filesystem = record(record(record(result?.SourceMetadata)?.Data)?.Filesystem);
  if (result === null || filesystem === null) return null;
  const { DetectorName, Raw, RawV2 } = result;
  const { file, line: lineNumber } = filesystem;
  if (typeof DetectorName !== "string" || DetectorName.trim() === "") return null;
  if (typeof file !== "string" || file === "") return null;
  // Lines are 1-based (checked with trufflehog's image); 0 or no line means trufflehog could not
  // tell, and the finding is reported at line 0 rather than dropping the whole output.
  if (
    lineNumber !== undefined &&
    (typeof lineNumber !== "number" || !Number.isInteger(lineNumber) || lineNumber < 0)
  ) {
    return null;
  }
  const raw = typeof Raw === "string" && Raw !== "" ? Raw : RawV2;
  if (typeof raw !== "string" || raw === "") return null;
  return { detector: DetectorName.trim().replace(/\s+/g, "-"), file, line: lineNumber ?? 0, raw };
}

/** Parses the JSON lines of stdout; `null` when a non-empty line is not a result. */
export function parseTrufflehogOutput(stdout: string): TrufflehogResult[] | null {
  const results: TrufflehogResult[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const result = parseResult(line.trim());
    if (result === null) return null;
    results.push(result);
  }
  return results;
}

export type TrufflehogRun = {
  readonly view: ScanView;
  readonly tmp: string;
  readonly target: string;
  readonly runner: ScannerRunner;
  readonly env: EnvInput;
};

/** Runs trufflehog; `null` when it is not installed. */
export async function runTrufflehog(run: TrufflehogRun): Promise<RawFinding[] | null> {
  const result = await run.runner("trufflehog", trufflehogArgs(run.view.dir), {
    env: run.env,
    cwd: run.tmp,
  });
  if (result === null) return null;
  if (result.code !== 0 && result.code !== TRUFFLEHOG_FINDINGS_EXIT) {
    throw scannerError("trufflehog", run.target, `exited with code ${result.code}`);
  }
  const parsed = parseTrufflehogOutput(result.stdout);
  if (parsed === null) {
    throw scannerError("trufflehog", run.target, "printed output that cannot be parsed");
  }
  if ((result.code === 0) !== (parsed.length === 0)) {
    throw scannerError(
      "trufflehog",
      run.target,
      `exited with code ${result.code} but reported ${parsed.length} results`,
    );
  }
  return parsed.map((entry) => {
    const path = mapReportedPath(run.view, entry.file);
    if (path === null) {
      throw scannerError("trufflehog", run.target, "reported a file outside the scanned set");
    }
    return {
      path,
      line: entry.line,
      rule: `trufflehog:${entry.detector}`,
      fingerprint: fingerprintOf(entry.raw),
      preview: previewOf(entry.raw),
    };
  });
}
