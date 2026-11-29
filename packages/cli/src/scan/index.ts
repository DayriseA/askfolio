// The secret and personal-data scan (docs/04-snapshot-and-manifest.md §5; docs/02 §10, §11:
// secrets are scanned before anything leaves the owner's machine). `scanTarget` checks one target,
// a project's filtered set, `PROFILE.md`, a generated card, `index.md` or a project's owner notes,
// with the built-in rules,
// then gitleaks, then trufflehog (as `scan.tools` says), applies `scan.allow` and returns
// structured results; `reportScan` prints the §5.4 report and writes the JSON file. The build
// (task 11) turns any finding into `secrets_found` (exit 5). Nothing here prints or stores a
// matched text.
//
// External scanners run on the filtered work directory of a project, never on its repository or
// the cache. The other targets are single files: they are copied into a private temporary
// directory (`<n>/<file name>`) and the scanners run on that copy.
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import {
  type AskfolioConfig,
  DeclaredProjectIdSchema,
  type EnvInput,
  type ScanRecord,
  type ToolMode,
} from "@askfolio/shared";
import { byteOrder } from "../build/filter.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import { applyAllowlist, type ScanKind, unusedAllowEntries } from "./allowlist.js";
import { scanText } from "./builtin.js";
import {
  type RawFinding,
  type ScannerName,
  type ScannerRunner,
  type ScanView,
  scannerError,
  spawnScanner,
} from "./external.js";
import { runGitleaks } from "./gitleaks.js";
import {
  printScanReport,
  type ScanFinding,
  type ScannerStatus,
  type ScanResult,
  type ScanWarning,
  writeScanReport,
} from "./report.js";
import { BUILTIN_PREFIX } from "./rules.js";
import { runTrufflehog } from "./trufflehog.js";

export { type AllowedFinding, CARD_PATH, type ScanKind } from "./allowlist.js";
export { type RuleMatch, scanText, type TextScan, type TextScanOptions } from "./builtin.js";
export type { ScannerRun, ScannerRunner } from "./external.js";
export {
  formatScanReport,
  printScanReport,
  type ScanFinding,
  type ScannerStatus,
  type ScanResult,
  type ScanWarning,
  scanPassed,
  scanReportPath,
  writeScanReport,
} from "./report.js";
export { BUILTIN_RULES, fingerprintOf, previewOf } from "./rules.js";

/** The target name of the profile scan. */
export const PROFILE_TARGET = "profile";
/** The target name of the `index.md` scan: a name no project id can take. */
export const INDEX_TARGET = "index.md";

export type ScanInput = {
  /** A project id (kinds `project`, `card`, `notes`), `profile` or `index.md`. */
  readonly target: string;
  /** The directory `files` are relative to: the filtered work directory, the workspace, … */
  readonly root: string;
  /** POSIX paths relative to `root`; they are the paths of the findings. */
  readonly files: readonly string[];
  readonly kind: ScanKind;
  /**
   * The `card.notes` path of the project (kinds `project` and `notes`): the allow entries with that
   * path apply to the notes scan only.
   */
  readonly notesPath?: string | null;
  /** The path whose built-in rules apply to every file, when not their own (`TextScanOptions`). */
  readonly rulesOf?: string;
  /**
   * Kind `notes`: the entries the files scan of the same project used in this command, or `null`
   * when it did not run (`unusedAllowEntries`).
   */
  readonly otherUsed?: ReadonlySet<number> | null;
};

export type ScanContext = {
  /** `owner.emails`, `scan.tools` and `scan.allow` apply. */
  readonly config: AskfolioConfig;
  /** The environment the scanners run with (`PATH`). */
  readonly env: EnvInput;
  readonly output: Output;
  /** Runs the external scanners; spawns them by default. */
  readonly runner?: ScannerRunner;
};

/** Checks the target name against its kind: a misuse is an internal error. */
function checkTarget(input: ScanInput): void {
  const expected =
    input.kind === "profile" ? PROFILE_TARGET : input.kind === "index" ? INDEX_TARGET : null;
  const valid =
    expected === null
      ? DeclaredProjectIdSchema.safeParse(input.target).success
      : input.target === expected;
  if (!valid) {
    throw new CliError("internal_error", `invalid scan target "${input.target}" for ${input.kind}`);
  }
}

/** A relative POSIX path without `.` or empty segments; anything else is an internal error. */
function normalisePath(path: string): string {
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || segments.length === 0) {
    throw new CliError("internal_error", `scan paths must be relative POSIX paths: "${path}"`);
  }
  return segments.join("/");
}

/** Built-in rules over every file: findings and `injection-phrase` matches. */
async function builtinScan(
  input: ScanInput,
  files: readonly string[],
  ownerEmails: readonly string[],
): Promise<{ findings: RawFinding[]; warnings: RawFinding[] }> {
  const findings: RawFinding[] = [];
  const warnings: RawFinding[] = [];
  for (const path of files) {
    const text = await readFile(join(input.root, ...path.split("/")), "utf8");
    const scan = scanText(text, {
      path,
      ownerEmails,
      ...(input.rulesOf === undefined ? {} : { rulesOf: input.rulesOf }),
    });
    for (const match of scan.findings) findings.push({ path, ...match });
    for (const match of scan.warnings) warnings.push({ path, ...match });
  }
  return { findings, warnings };
}

/** Where the external scanners run: the project's work directory, or a copy of the files. */
async function scannerView(
  input: ScanInput,
  files: readonly string[],
  tmp: string,
): Promise<ScanView> {
  if (input.kind === "project") {
    return { dir: input.root, realDir: await realpath(input.root) };
  }
  const dir = join(tmp, "files");
  const paths = new Map<string, string>();
  for (const [index, path] of files.entries()) {
    const name = posix.basename(path);
    await mkdir(join(dir, String(index)), { recursive: true });
    await copyFile(join(input.root, ...path.split("/")), join(dir, String(index), name));
    paths.set(`${index}/${name}`, path);
  }
  return { dir, realDir: await realpath(dir), paths };
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Runs one scanner as its mode says; returns its status and findings. */
async function external(
  name: ScannerName,
  mode: ToolMode,
  target: string,
  output: Output,
  run: () => Promise<RawFinding[] | null>,
): Promise<{ status: ScannerStatus; findings: RawFinding[] }> {
  if (mode === "off") return { status: "off", findings: [] };
  const started = Date.now();
  const findings = await run();
  if (findings === null) {
    if (mode === "required") {
      throw scannerError(name, target, `is not installed (scan.tools.${name} is required)`);
    }
    output.debug(`${name} not found on PATH; skipped (scan.tools.${name} is auto)`);
    return { status: "not-installed", findings: [] };
  }
  output.debug(`${name}: ${findings.length} findings in ${Date.now() - started} ms`);
  return { status: "ran", findings };
}

/** Merges findings with the same `(path, line, fingerprint)`, keeping every rule id. */
function deduplicate(target: string, findings: readonly RawFinding[]): ScanFinding[] {
  const merged = new Map<string, { finding: RawFinding; rules: string[] }>();
  for (const finding of findings) {
    const key = `${finding.path}\0${finding.line}\0${finding.fingerprint}`;
    const existing = merged.get(key);
    if (existing === undefined) merged.set(key, { finding, rules: [finding.rule] });
    else if (!existing.rules.includes(finding.rule)) existing.rules.push(finding.rule);
  }
  return [...merged.values()]
    .map(({ finding, rules }) => ({
      target,
      path: finding.path,
      line: finding.line,
      rules,
      fingerprint: finding.fingerprint,
      preview: finding.preview,
    }))
    .sort((a, b) => byteOrder(a.path, b.path) || a.line - b.line);
}

/**
 * Scans one target. Throws `secrets_found` when an external scanner fails, cannot be trusted, or
 * is `required` and not installed; otherwise returns the findings (any of them fails the build),
 * the accepted ones and the warnings.
 */
export async function scanTarget(input: ScanInput, context: ScanContext): Promise<ScanResult> {
  checkTarget(input);
  const { config, output } = context;
  const runner = context.runner ?? spawnScanner;
  const files = [...new Set(input.files.map(normalisePath))].sort(byteOrder);
  const builtin = await builtinScan(input, files, config.owner.emails);

  const tools = config.scan.tools;
  const notRun = (mode: ToolMode): { status: ScannerStatus; findings: RawFinding[] } => ({
    status: mode === "off" ? "off" : "skipped",
    findings: [],
  });
  let gitleaks = notRun(tools.gitleaks);
  let trufflehog = notRun(tools.trufflehog);
  if (files.length > 0 && (tools.gitleaks !== "off" || tools.trufflehog !== "off")) {
    const tmp = await mkdtemp(join(tmpdir(), "askfolio-scan-"));
    try {
      const view = await scannerView(input, files, tmp);
      const read = (path: string) => readFile(join(input.root, ...path.split("/")));
      gitleaks = await external("gitleaks", tools.gitleaks, input.target, output, () =>
        runGitleaks({
          view,
          tmp,
          target: input.target,
          runner,
          env: context.env,
          read,
          readReport: readOptional,
        }),
      );
      trufflehog = await external("trufflehog", tools.trufflehog, input.target, output, () =>
        runTrufflehog({ view, tmp, target: input.target, runner, env: context.env }),
      );
    } finally {
      await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  const entries = config.scan.allow;
  const notesPath = input.notesPath ?? null;
  const all = [...builtin.findings, ...gitleaks.findings, ...trufflehog.findings];
  const findings = applyAllowlist(all, entries, input.target, input.kind, notesPath);
  const phrases = applyAllowlist(builtin.warnings, entries, input.target, input.kind, notesPath);
  const used = new Set([...findings.used, ...phrases.used]);
  const warnings: ScanWarning[] = phrases.kept.map((match) => ({
    kind: "injection-phrase",
    ...match,
  }));
  const otherUsed = input.otherUsed ?? null;
  for (const index of unusedAllowEntries(
    entries,
    input.target,
    input.kind,
    used,
    notesPath,
    otherUsed,
  )) {
    const entry = entries[index];
    if (entry === undefined) continue;
    warnings.push({
      kind: "unused-allow-entry",
      entry: index + 1,
      path: entry.path,
      rule: entry.rule,
      fingerprint: entry.fingerprint,
    });
  }
  return {
    target: input.target,
    kind: input.kind,
    findings: deduplicate(input.target, findings.kept),
    warnings,
    allowed: [...findings.allowed, ...phrases.allowed],
    scanners: { gitleaks: gitleaks.status, trufflehog: trufflehog.status },
  };
}

/** The rule id of the warnings that never fail a scan (docs/04 §5.3). */
const INJECTION_PHRASE_RULE = `${BUILTIN_PREFIX}injection-phrase`;

/**
 * The record of a scan in `lock.json` (docs/04 §2, §5.4): the findings and warnings an allow entry
 * accepted, one per rule, without their preview (a match of four characters or fewer would be whole
 * in it), and what became of the external scanners. A scan that passed found nothing else that
 * fails, so the record holds every finding its target had. The findings are sorted (path, line,
 * rule, fingerprint; strings in byte order), so the record does not depend on the order in which
 * the scanners returned them and a build that changes nothing writes the same `lock.json`.
 */
export function scanRecordOf(result: ScanResult): ScanRecord {
  return {
    allowed: result.allowed
      .map(({ path, line, rule, fingerprint }) => ({ path, line, rule, fingerprint }))
      .sort(
        (a, b) =>
          byteOrder(a.path, b.path) ||
          a.line - b.line ||
          byteOrder(a.rule, b.rule) ||
          byteOrder(a.fingerprint, b.fingerprint),
      ),
    scanners: { gitleaks: result.scanners.gitleaks, trufflehog: result.scanners.trufflehog },
  };
}

/** The preview of a finding reported from a record, which keeps none (docs/04 §5.4). */
export const RECORDED_PREVIEW = "…";

/**
 * The current `scan.allow` applied to the recorded findings of a project's files (kind `project`),
 * its card (kind `card`) or the profile (kind `profile`), without the scanned text (docs/04 §5.4,
 * task 52): the entries are routed as in a scan (`applyAllowlist`), findings are merged as in a
 * scan, and the result is reported as a scan's, each finding with the preview `…`. Only
 * `scan.allow` is applied anew: every recorded finding counts, whatever `scan.tools` says now,
 * until a scan of the target replaces the record. Unused entries are not reported: only a scan
 * reports them.
 */
export function recheckScan(
  record: ScanRecord,
  target: string,
  kind: "project" | "card" | "profile",
  config: AskfolioConfig,
): ScanResult {
  const recorded = record.allowed.map((finding) => ({ ...finding, preview: RECORDED_PREVIEW }));
  const entries = config.scan.allow;
  const findings = applyAllowlist(
    recorded.filter((finding) => finding.rule !== INJECTION_PHRASE_RULE),
    entries,
    target,
    kind,
  );
  const phrases = applyAllowlist(
    recorded.filter((finding) => finding.rule === INJECTION_PHRASE_RULE),
    entries,
    target,
    kind,
  );
  return {
    target,
    kind,
    findings: deduplicate(target, findings.kept),
    warnings: phrases.kept.map((match) => ({ kind: "injection-phrase", ...match })),
    allowed: [...findings.allowed, ...phrases.allowed],
    scanners: { gitleaks: record.scanners.gitleaks, trufflehog: record.scanners.trufflehog },
  };
}

/**
 * Prints the report of a scan (the §5.4 block when it failed, warnings on stderr) and writes its
 * JSON file; returns the file's path.
 */
export async function reportScan(
  paths: WorkspacePaths,
  result: ScanResult,
  output: Output,
): Promise<string> {
  const file = await writeScanReport(paths, result, output);
  printScanReport(result, output);
  return file;
}
