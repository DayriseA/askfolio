// The scan as a step of a command (docs/04-snapshot-and-manifest.md §5): `build` and `card prepare`
// scan a target, print its report, write its JSON and fail with `secrets_found` on a finding
// (`scanOrFail`); the owner notes and `PROFILE.md` are scanned from the bytes the command read,
// written in a private temporary directory (`scanOwnerNotes`, `scanProfile`); the build re-checks
// the recorded scan of what it keeps under the current `scan.allow` (`recheckOrFail`, docs/04 §5.4).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { PROFILE_PATH, type ScanRecord } from "@askfolio/shared";
import { CARD_FILE } from "../build/meta.js";
import type { OwnerNotes } from "../cards/notes.js";
import { CliError } from "../errors.js";
import type { WorkspacePaths } from "../workspace.js";
import {
  PROFILE_TARGET,
  printScanReport,
  recheckScan,
  reportScan,
  type ScanContext,
  type ScanInput,
  type ScanResult,
  scanPassed,
  scanReportPath,
  scanTarget,
} from "./index.js";

/** What a scan of a project's card or notes names after the project id in its failure message. */
function scannedLabel(input: Pick<ScanInput, "kind" | "files">): string {
  if (input.kind === "card") return " (CARD.md)";
  if (input.kind === "notes") return ` (owner notes ${input.files[0] ?? ""})`;
  return "";
}

/** The `secrets_found` error of a scan that did not pass, naming its report. */
function scanFailure(
  paths: WorkspacePaths,
  input: Pick<ScanInput, "target" | "kind" | "files">,
  result: ScanResult,
): CliError {
  const report = relative(paths.root, scanReportPath(paths, input.target, input.kind))
    .split(sep)
    .join("/");
  const count = `${result.findings.length} ${result.findings.length === 1 ? "finding" : "findings"}`;
  return new CliError(
    "secrets_found",
    `secret scan failed for ${input.target}${scannedLabel(input)}: ${count}; see ${report}`,
  );
}

/**
 * Scans one target as the build does (docs/04 §5): prints its report and writes its JSON; throws
 * `secrets_found` on findings. Shared with `card prepare`.
 */
export async function scanOrFail(
  paths: WorkspacePaths,
  input: ScanInput,
  context: ScanContext,
): Promise<ScanResult> {
  const { output } = context;
  const result = await scanTarget(input, context);
  await reportScan(paths, result, output);
  if (!scanPassed(result)) throw scanFailure(paths, input, result);
  return result;
}

/**
 * Applies the current `scan.allow` to the recorded scan of a project's files or card, which this
 * build does not scan again (docs/04 §5.4): a finding no longer accepted fails as the scan
 * of the same content would, with its report printed and written and the same message; a passing
 * re-check writes no report and prints only the `injection-phrase` warnings no entry accepts any
 * more.
 */
export async function recheckOrFail(
  paths: WorkspacePaths,
  record: ScanRecord,
  target: string,
  kind: "project" | "card",
  context: ScanContext,
): Promise<void> {
  const result = recheckScan(record, target, kind, context.config);
  if (scanPassed(result)) {
    printScanReport(result, context.output);
    return;
  }
  await reportScan(paths, result, context.output);
  throw scanFailure(paths, { target, kind, files: kind === "card" ? [CARD_FILE] : [] }, result);
}

/** The 0-based positions of the `scan.allow` entries a scan used. */
export function usedEntries(result: ScanResult): Set<number> {
  return new Set(result.allowed.map((finding) => finding.entry - 1));
}

/**
 * Scans the owner notes of a project as `askfolio.yaml` names them (docs/04 §5.1, D6): the bytes
 * the command read (`readOwnerNotes`), never the file opened again, written at their declared path
 * in a private temporary directory, so the findings and the allow entries keep that path; with the
 * built-in rules of `PROFILE.md`, whatever the notes' name. `otherUsed`: the entries the files scan
 * of the project used in this command, or `null` when it did not run. Throws `secrets_found` on a
 * finding.
 */
export async function scanOwnerNotes(
  paths: WorkspacePaths,
  id: string,
  notes: OwnerNotes,
  context: ScanContext,
  otherUsed: ReadonlySet<number> | null,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-notes-"));
  try {
    const file = join(root, ...notes.path.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, notes.bytes);
    await scanOrFail(
      paths,
      {
        target: id,
        root,
        files: [notes.path],
        kind: "notes",
        notesPath: notes.path,
        rulesOf: basename(PROFILE_PATH),
        otherUsed,
      },
      context,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * The scanned file of a single-file target: its POSIX path relative to `root` (the path allow
 * entries name), or its name in its own directory when it lies outside `root`.
 */
function scanFileOf(root: string, file: string): { root: string; path: string } {
  const path = relative(root, file);
  if (path === "" || path.startsWith("..") || isAbsolute(path)) {
    return { root: dirname(file), path: basename(file) };
  }
  return { root, path: path.split(sep).join("/") };
}

/**
 * Scans `PROFILE.md` from `bytes`, the profile the build read once from `source`, written in a
 * private temporary directory at its path relative to the workspace root (`scanFileOf`), so the
 * bytes scanned are the bytes copied. Throws `secrets_found` on findings.
 */
export async function scanProfile(
  paths: WorkspacePaths,
  source: string,
  bytes: Uint8Array,
  context: ScanContext,
): Promise<ScanResult> {
  const scanned = scanFileOf(paths.root, source);
  const tmp = await mkdtemp(join(tmpdir(), "askfolio-profile-"));
  try {
    const file = join(tmp, ...scanned.path.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    return await scanOrFail(
      paths,
      {
        target: PROFILE_TARGET,
        root: tmp,
        files: [scanned.path],
        kind: "profile",
      },
      context,
    );
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}
