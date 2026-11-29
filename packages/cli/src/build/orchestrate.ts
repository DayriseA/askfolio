// `askfolio build` (docs/07-maintainer-cli.md §2.5; docs/04-snapshot-and-manifest.md §2-§7): the
// snapshot `.askfolio/snapshot/` built incrementally, project by project, from the files stage
// (task 08), the scan (task 09) and the cards written by a local agent (docs/04 §6.7, D23). For
// each selected project:
//
// 1. a missing pin, or one whose `ref` (or source) differs from `askfolio.yaml`, is resolved and
//    said so; the files stage fetches the pinned commit;
// 2. the files stage runs when `filesKey` differs from `lock.json` (or with `--force`), and its
//    filtered set is scanned, every tier, before any card is taken;
// 3. the card stage runs when `cardKey` differs (or with `--force`): the owner notes, when the
//    project declares them, are scanned, then the prepared card is taken (`cards/local/take.ts`),
//    written and scanned;
// 4. otherwise the directory is reused, after its tree hash is checked against `lock.json`.
//
// A project whose card is current also takes its prepared card when that card is current and
// differs from its record, and a stale prepared card is only a note (docs/04 §6.6, §6.7). A card
// that is missing or stale fails its project. The build makes no model call and reads no
// `ASKFOLIO_LLM_*` variable.
//
// A project is assembled in `.askfolio/work/<id>/` (`CARD.md`, `meta.json`, `files/`) and then
// replaces `.askfolio/snapshot/projects/<id>/`. A `summary-only` project's `files/` feed the checks
// of its card and its scan from `work/` and are deleted before the directory moves (AGENTS.md rule 8); its work
// directory is deleted whatever happens. A failing project keeps its previous directory and lock
// entry; the others still build. Then `PROFILE.md` is scanned and copied, `index.md` generated and
// scanned, `manifest.json` written, the snapshot validated, and `lock.json` written atomically.
//
// Decisions (S69): see `00-spec-feedback.md` and docs/07 §2.5 (re-pin on a source change, the
// hand-modification check whenever a part of the previous directory is reused, the card of a
// pending project, which failures update `configSha256`, exit codes and output). The owner notes
// of every project are read once, before the first project (D24): `cardKey` needs their hash, for
// the freshness of the projects not selected too; notes that cannot be used fail their project
// with `invalid_config` (exit 3) and leave it not fresh. A project that is not selected and stays
// in the snapshot is checked too (`Builder.retained`): its card against `limits.maxCardChars` and
// `card.forbiddenTerms` and its notes through the scan, so `configSha256` never records a
// configuration under which a retained project was not checked. Every card the snapshot keeps from
// the previous build is checked the same way (`#keptCardFits`), and a card the build takes is
// checked by `takeLocalCard` before it is written (D25: no file of the build holds a term). The
// card of a project not selected is checked against its current `card.forbiddenTerms` even when
// its lock entry is no longer current (`keptCardTerms`); `push` is the gate for every other
// sequence (docs/07 §2.6). No diff line printed holds a term of the project's current list.
//
// Decision (docs/04 §5.4, task 52, S102 (d)): `lock.json` records, per project, the findings the
// scans of its files and card accepted (`scans`). Whenever a build keeps files or a card without
// scanning them (a reused project, a card kept over new files, files kept under a new card, a
// project not selected), it applies the current `scan.allow` to that record (`recheckOrFail`), in
// memory: a removed entry fails the project at the next build as the scan would, without fetching or
// scanning anything. An entry without the record (an earlier CLI) has what is missing scanned once.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSIONS,
  type CardSource,
  cardProvenanceLine,
  INDEX_PATH,
  type LockFile,
  type LockProject,
  type LockScans,
  PROFILE_PATH,
  type ProjectConfig,
  type ProjectMeta,
  type ScanRecord,
} from "@askfolio/shared";
import { treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import { renameWithRetry, replaceDirectory, writeFileAtomic } from "../atomic-write.js";
import { computeCardKey } from "../cards/index.js";
import { forbiddenTermFindings, projectIndexLine, termFailure } from "../cards/limits.js";
import { probeLocalCard, takeLocalCard } from "../cards/local/take.js";
import { type OwnerNotes, readOwnerNotes } from "../cards/notes.js";
import { cardSize } from "../cards/render.js";
import type { CardJson } from "../cards/schema.js";
import { foldedTerms, maskedDiffLine } from "../cards/terms.js";
import type { CliContext } from "../environment.js";
import { CLI_EXIT_CODES, CliError, type CliErrorCode } from "../errors.js";
import { pinnedProject, UNBUILT_HASH, writeLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { pinProject, sameSource, shortCommit } from "../pin.js";
import {
  INDEX_TARGET,
  PROFILE_TARGET,
  printScanReport,
  recheckScan,
  reportScan,
  type ScanContext,
  type ScanInput,
  type ScannerRunner,
  type ScanResult,
  scanPassed,
  scanRecordOf,
  scanReportPath,
  scanTarget,
} from "../scan/index.js";
import { localSourcePath } from "../source.js";
import { cliVersion } from "../version.js";
import { STATE_DIR, type WorkspacePaths } from "../workspace.js";
import { cardDiff } from "./card-diff.js";
import { readCardRecord, writeCardRecord } from "./card-record.js";
import {
  byteOrder,
  filesKeyOf,
  formatBytes,
  printFilterCounts,
  realDirectory,
  runFilesStage,
} from "./filter.js";
import { oneLine } from "./index-md.js";
import {
  indexText,
  projectDir,
  readOptionalText,
  removeUndeclaredProjects,
  snapshotProjects,
  writeManifest,
} from "./manifest.js";
import {
  CARD_FILE,
  META_FILE,
  metaText,
  projectMeta,
  readProjectMeta,
  readProjectMetaState,
} from "./meta.js";

/**
 * The cards of a build: `local`, each card it must write taken from its prepared directory, or
 * `none` for `--no-cards`.
 */
export type CardsMode = "local" | "none";

export type BuildOptions = {
  /** Ids named by `--project`; empty for every project. */
  readonly projects: readonly string[];
  readonly force: boolean;
  readonly cards: CardsMode;
};

/** What tests inject through the command's programmatic entry point. */
export type BuildServices = {
  /** Runs gitleaks and trufflehog; spawns them by default. */
  readonly scannerRunner?: ScannerRunner;
};

export type BuildInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  /** SHA-256 of the exact bytes of `askfolio.yaml` the build read. */
  readonly configSha256: string;
  readonly lock: LockFile;
  readonly context: CliContext;
  readonly output: Output;
  readonly services: BuildServices;
  readonly options: BuildOptions;
};

/** One project of the `--json` document (docs/07 §2.5). */
export type ProjectResult = {
  readonly id: string;
  readonly status: "built" | "reused" | "failed";
  readonly filesRebuilt: boolean;
  readonly cardRebuilt: boolean;
  /** The writer of the project's card after the build; `null` when the project has none. */
  readonly cardSource: CardSource | null;
  readonly error?: { readonly code: CliErrorCode; readonly message: string };
};

export type BuildResult = {
  readonly cards: CardsMode;
  readonly projects: readonly ProjectResult[];
  readonly cardsChanged: readonly string[];
  /** The lines printed with `·`: re-pins, stale prepared cards that were not needed. */
  readonly notes: readonly string[];
  readonly snapshot: string;
};

/** `true` for the placeholder `CARD.md` of `build --no-cards` (docs/04 §6.4). */
function isPlaceholder(markdown: string): boolean {
  return markdown.split("\n", 3)[2]?.startsWith("> Card pending:") === true;
}

/**
 * Refuses a card the snapshot keeps when it, or the line `index.md` gives the project, holds a
 * term of the project's current `card.forbiddenTerms` (D25, docs/04 §6.3). `shown` is the project
 * as the directory was built (its id, title and tier, which the line of `index.md` shows); the
 * line is computed from `languages` and `card` (its card record, `null` without a current one),
 * as `index.md` computes it.
 */
function keptCardTerms(
  project: ProjectConfig,
  shown: Pick<ProjectConfig, "id" | "title" | "tier">,
  markdown: string,
  languages: readonly string[],
  card: CardJson | null,
): CliError | null {
  const findings = forbiddenTermFindings({
    project: { id: shown.id, title: shown.title, tier: shown.tier, card: project.card },
    markdown,
    indexLine: projectIndexLine(shown, languages, card),
    languages,
    card,
  });
  if (findings.length === 0) return null;
  return new CliError(
    "card_invalid",
    `projects/${project.id}/CARD.md is kept from the previous build: ${termFailure(project.id, findings)}`,
  );
}

/** `true` when the project declares terms its card must not hold (D25). */
function declaresTerms(project: ProjectConfig): boolean {
  return (project.card?.forbiddenTerms ?? []).length > 0;
}

/**
 * Runs the re-checks of a kept directory (`checks`: the recorded scans under the current
 * `scan.allow`, the notes) after its card was found to hold a term (`termError`), so that the term
 * never hides them (task 53 review): both are reported, in one message whose code is the first in
 * the build's exit priority (a revoked allowance, exit 5, before a term, exit 6). The same
 * combination carries a failed notes scan (`termError` then being that failure) over the checks
 * of a kept card, so the term those checks find is reported with it.
 */
async function alongTermError<T>(termError: CliError | null, checks: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await checks();
  } catch (error) {
    if (termError === null) throw error;
    const other = asCliError(error);
    const [first, second] =
      priority(other) <= priority(termError) ? [other, termError] : [termError, other];
    const Failure = other instanceof DirectoryError ? DirectoryError : CliError;
    throw new Failure(first.code, `${first.message}; and ${second.message}`);
  }
  if (termError !== null) throw termError;
  return result;
}

/** The language names of a project's stack, as `index.md` lists them (docs/04 §7). */
function languagesOf(source: Pick<ProjectMeta, "stack">): string[] {
  return source.stack.languages.map((language) => language.name);
}

/** The exit priority of failures (docs/07 §2.5: 5, then 7, 6, 4), then the others. */
const EXIT_PRIORITY: readonly number[] = [5, 7, 6, 4, 8, 3, 2, 1];

/** The text written as `CARD.md` of a project built with `--no-cards` before it had any card. */
export function pendingCard(project: ProjectConfig): string {
  const provenance = cardProvenanceLine({
    cardSource: "none",
    cardPromptVersion: CARD_PROMPT_VERSIONS[project.tier],
    tier: project.tier,
  });
  return `# ${oneLine(project.title)}\n\n${provenance}\n`;
}

/**
 * Whether the `meta.json` of a project directory passes the current schema and line 3 of its
 * `CARD.md` is the provenance line it gives (docs/04 §3.3 rule 5, §6.4).
 */
async function provenanceCurrent(dir: string): Promise<boolean> {
  const meta = await readProjectMeta(dir);
  if (meta === null) return false;
  const card = await readOptionalText(join(dir, CARD_FILE));
  return card !== null && card.split("\n", 3)[2] === cardProvenanceLine(meta);
}

/**
 * A failure of a project directory in the snapshot whose message already names the command that
 * repairs it (`build --project <id> --force`): the check of a project not selected adds no other.
 */
class DirectoryError extends CliError {}

/** The message of a reused directory whose tree hash differs from `lock.json` (docs/04 §6.5). */
export function modifiedByHand(id: string): CliError {
  return new DirectoryError(
    "snapshot_invalid",
    `projects/${id} was modified by hand; run askfolio build --project ${id} --force`,
  );
}

/**
 * The files of a summary-only project, filtered again to scan them for a lock entry without the
 * record of their scan (task 52), are not those of its last build.
 */
function filteredDifferently(id: string): CliError {
  return new DirectoryError(
    "snapshot_invalid",
    `the files of ${id} filtered again differ from its last build; run askfolio build --project ${id} --force`,
  );
}

/**
 * The message of a reused directory whose tree hash is the one `lock.json` records but whose
 * `meta.json` does not parse or pass the current schema (task 51): written by another version of
 * the CLI (for example one that recorded `cardModel`), or damaged with its lock entry; the files of
 * such a directory are not reused, and `--force` builds them again. A `meta.json` that cannot be
 * read from the file system (missing, or a read error) is classified as missing, and the directory
 * as modified by hand.
 */
export function metaUnreadable(id: string): CliError {
  return new DirectoryError(
    "snapshot_invalid",
    `projects/${id}/${META_FILE} cannot be read by this version of the CLI (written by another version, or damaged); run askfolio build --project ${id} --force`,
  );
}

/**
 * Whether the tree hash of `dir` is `dirHash`, the one `lock.json` records. A directory that
 * cannot be hashed (a file of it cannot be read, `EACCES`) is not the one the build wrote: it is
 * not intact, so it gets the message of a directory modified by hand (docs/07 §2.5). Only for
 * callers that refuse the directory on `false`; one that would replace it hashes it itself.
 */
async function sameTree(dir: string, dirHash: string): Promise<boolean> {
  try {
    return (await treeHash(dir)) === dirHash;
  } catch {
    return false;
  }
}

/**
 * The message of a directory intact for `lock.json` whose `CARD.md` line 3 is not the provenance
 * line of its `meta.json` (docs/04 §6.4): a placeholder of an earlier CLI, which `--no-cards`
 * replaces, or another card, which the project's prepared card replaces (task 51 review).
 */
export function outdatedProvenance(id: string, cardSource: CardSource): CliError {
  return new DirectoryError(
    "snapshot_invalid",
    cardSource === "none"
      ? `projects/${id}/${CARD_FILE} holds the placeholder of another version of the CLI; run askfolio build --project ${id} --no-cards, or write its card (askfolio card check ${id}), then askfolio build --project ${id}`
      : `projects/${id}/${CARD_FILE} does not hold the provenance line of this version of the CLI (written by another version, or damaged); run askfolio build --project ${id} once its prepared card is current (askfolio card check ${id})`,
  );
}

/** UTC ISO 8601, whole seconds. */
export function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError("internal_error", `unexpected error: ${(error as Error)?.message ?? error}`, {
    cause: error,
  });
}

/**
 * Step 1 of the build (docs/07 §2.5), shared with `card prepare` (§2.9): the pin of `original`
 * when its `ref` and source are those of `askfolio.yaml`; otherwise the ref is resolved again,
 * as a new entry when the source changed (or there was none), keeping the build fields when only
 * the `ref` changed. `note` says so; the caller prints it once it knows whether the pin is
 * recorded (`pinNoteLine`).
 */
export async function pinStep(
  input: {
    readonly paths: WorkspacePaths;
    readonly config: AskfolioConfig;
    readonly context: CliContext;
    readonly output: Output;
  },
  project: ProjectConfig,
  original: LockProject | undefined,
): Promise<{ readonly entry: LockProject; readonly note: string | null }> {
  const { paths, config, context, output } = input;
  const ref = project.ref ?? config.defaults.ref;
  if (original !== undefined && original.ref === ref && sameSource(original, project)) {
    return { entry: original, note: null };
  }
  const { pin } = await pinProject(paths, project, ref, context, output);
  const short = shortCommit(pin.commit);
  if (original === undefined) {
    return { entry: pinnedProject(undefined, pin), note: `· ${project.id}: ${ref} → ${short}` };
  }
  if (!sameSource(original, project)) {
    return {
      entry: pinnedProject(undefined, pin),
      note: `· ${project.id}: source changed in askfolio.yaml; ${ref} → ${short}`,
    };
  }
  return {
    entry: pinnedProject(original, pin),
    note: `· ${project.id}: ref changed in askfolio.yaml (${original.ref} → ${ref}); ${ref} → ${short}`,
  };
}

/**
 * The line of a re-pin: `(pinned)` when the project's new lock entry is recorded, `(not
 * recorded)` when the project failed after it, so its entry stays as it was.
 */
export function pinNoteLine(note: string, recorded: boolean): string {
  return `${note} ${recorded ? "(pinned)" : "(not recorded: the project failed)"}`;
}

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
 * build does not scan again (docs/04 §5.4, task 52): a finding no longer accepted fails as the scan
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
 * Scans the owner notes of a project as `askfolio.yaml` names them (docs/04 §5.1, D24): the bytes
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

type ProjectOutcome = {
  readonly result: ProjectResult;
  /** The new lock entry; `undefined` when the project failed (its entry stays as it was). */
  readonly entry: LockProject | undefined;
  readonly line: string;
  readonly diff: readonly string[];
};

/** Files of the project as the card and `meta.json` see them. */
type FilesState = {
  readonly filesDir: string;
  readonly kept: readonly string[];
  readonly stack: ProjectMeta["stack"];
  readonly stats: ProjectMeta["stats"];
  readonly filesKey: string;
  readonly filesHash: string;
  /** The files stage ran in this build. */
  readonly ran: boolean;
};

class Builder {
  readonly #input: BuildInput;
  readonly #builtAt: string;
  readonly #scan: ScanContext;
  readonly #pinNotes = new Map<string, string | null>();
  readonly #notes = new Map<string, string[]>();
  /** The owner notes of every project of `askfolio.yaml`, or the error that reading them gave. */
  readonly #ownerNotes: ReadonlyMap<string, OwnerNotes | null | CliError>;

  /** The re-pin note of a project this build handled (`pinStep`), or `null`. */
  pinNote(id: string): string | null {
    return this.#pinNotes.get(id) ?? null;
  }

  /** The other notes of a project this build handled (a stale prepared card it did not need). */
  notes(id: string): readonly string[] {
    return this.#notes.get(id) ?? [];
  }

  constructor(input: BuildInput, ownerNotes: ReadonlyMap<string, OwnerNotes | null | CliError>) {
    this.#input = input;
    this.#ownerNotes = ownerNotes;
    this.#builtAt = isoSeconds(input.context.now());
    this.#scan = {
      config: input.config,
      env: input.context.env,
      output: input.output,
      ...(input.services.scannerRunner === undefined
        ? {}
        : { runner: input.services.scannerRunner }),
    };
  }

  get builtAt(): string {
    return this.#builtAt;
  }

  /** Scans one target, prints its report and writes its JSON; throws `secrets_found` on findings. */
  async scan(input: ScanInput): Promise<ScanResult> {
    return scanOrFail(this.#input.paths, input, this.#scan);
  }

  /** Scans the owner notes of `id` (`scanOwnerNotes`). */
  async scanNotes(id: string, notes: OwnerNotes, otherUsed: ReadonlySet<number> | null) {
    await scanOwnerNotes(this.#input.paths, id, notes, this.#scan, otherUsed);
  }

  /**
   * The `meta.json` of a directory this build keeps, which says what the directory was built as
   * (its tier, the writer of its card) whatever the pin or `askfolio.yaml` say now. The caller has
   * checked the directory against its `dirHash`.
   */
  async #builtMeta(dir: string, id: string): Promise<ProjectMeta> {
    const state = await readProjectMetaState(dir);
    if (state.kind === "unreadable") throw metaUnreadable(id);
    if (state.kind === "missing" || state.meta.id !== id) throw modifiedByHand(id);
    return state.meta;
  }

  /**
   * The scan of the files of a directory this build keeps without scanning them (docs/04 §5.4,
   * task 52): the one `lock.json` records, re-checked under the current `scan.allow`. A lock entry
   * without that record (written by a CLI before task 52) has its files scanned once instead
   * (`#firstFilesScan`), never read as "no finding". `dir` is the kept directory, `filesDir` the
   * directory that holds its files (its own `files/`, or their copy in `work/`). Throws what the
   * scan would.
   */
  async #keptFiles(
    project: ProjectConfig,
    entry: LockProject,
    dir: string,
    filesDir: string = join(dir, "files"),
  ): Promise<ScanRecord> {
    const recorded = entry.scans?.files;
    if (recorded !== undefined) {
      await recheckOrFail(this.#input.paths, recorded, project.id, "project", this.#scan);
      return recorded;
    }
    const built = await this.#builtMeta(dir, project.id);
    const scanned = await this.#firstFilesScan(project, entry, built, filesDir);
    // The caller reuses the files under the key of the lock entry, so they can be filtered as built.
    if (scanned === null) throw filteredDifferently(project.id);
    return scanned;
  }

  /**
   * The first scan of the files of a kept directory whose lock entry has no record of it. Where
   * the files are is decided by the tier the directory was built with (`built`, its own
   * `meta.json`), never by the tier of the pin or of `askfolio.yaml`, which `project update` and an
   * edit change without building anything:
   * - built `public` or `private`: `filesDir` is scanned; a directory without it fails the project,
   *   an absent `files/` is never an empty record;
   * - built `summary-only`, whose files no directory keeps (rule 8): the files stage runs again as
   *   that build ran it, in `work/<id>/` from the cache (`#filterAgain`), which fetches the pinned
   *   commit once when the cache is gone. `null` when the configuration no longer filters the
   *   pinned commit as the entry's `filesKey` says (the filters, the limits or the commit changed):
   *   the files of the kept directory cannot be had again, and the record stays absent.
   */
  async #firstFilesScan(
    project: ProjectConfig,
    entry: LockProject,
    built: ProjectMeta,
    filesDir: string,
  ): Promise<ScanRecord | null> {
    const notesPath = this.#notesOf(project)?.path ?? null;
    if (built.tier === "summary-only") {
      const asBuilt: ProjectConfig = { ...project, tier: built.tier };
      if (
        entry.filesKey !==
        filesKeyOf(this.#input.config, asBuilt, entry.commit, this.#input.paths.root)
      )
        return null;
      return this.#filterAgain(asBuilt, entry, notesPath);
    }
    if (!existsSync(filesDir)) throw modifiedByHand(project.id);
    const files = (await walk(filesDir))
      .filter((file) => file.kind === "file")
      .map((file) => file.relative.toString("utf8"));
    const scanned = await this.scan({
      target: project.id,
      root: filesDir,
      files,
      kind: "project",
      notesPath,
    });
    return scanRecordOf(scanned);
  }

  /**
   * The files stage of a summary-only project run again, in `work/<id>/`, only to scan its files
   * for a lock entry without the record of their scan (`#firstFilesScan`); `project` is the project
   * with the tier its directory was built with. The commit is read from the cache, which a build
   * that built the project holds. Never called while `work/<id>/` holds a directory being
   * assembled: `work/<id>/` is deleted whatever happens (rule 8).
   */
  async #filterAgain(
    project: ProjectConfig,
    entry: LockProject,
    notesPath: string | null,
  ): Promise<ScanRecord> {
    const { paths, config, output } = this.#input;
    try {
      const stage = await runFilesStage({
        paths,
        config,
        project,
        lock: entry,
        git: { env: this.#input.context.env, output },
      });
      if (stage.filesHash !== entry.filesHash) throw filteredDifferently(project.id);
      const scanned = await this.scan({
        target: project.id,
        root: stage.filesDir,
        files: stage.report.kept,
        kind: "project",
        notesPath,
      });
      return scanRecordOf(scanned);
    } finally {
      await rm(join(paths.workDir, project.id), { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /**
   * The scan of the card of a directory this build keeps (task 52): the one `lock.json` records,
   * re-checked under the current `scan.allow`; for a lock entry without that record, `CARD.md` of
   * `dir` scanned once (`#firstCardScan`). `null` for the placeholder of `--no-cards`, which is not
   * scanned.
   */
  async #keptCard(
    project: ProjectConfig,
    entry: LockProject,
    dir: string,
  ): Promise<ScanRecord | null> {
    const scans = entry.scans;
    if (scans !== undefined) {
      if (scans.card !== null) {
        await recheckOrFail(this.#input.paths, scans.card, project.id, "card", this.#scan);
      }
      return scans.card;
    }
    return this.#firstCardScan(project.id, await this.#builtMeta(dir, project.id), dir);
  }

  /**
   * The first scan of the `CARD.md` a kept directory holds, for a lock entry without its record;
   * `null` for a placeholder, as the directory's own `meta.json` (`built`) names it.
   */
  async #firstCardScan(id: string, built: ProjectMeta, dir: string): Promise<ScanRecord | null> {
    if (built.cardSource === "none") return null;
    const scanned = await this.scan({ target: id, root: dir, files: [CARD_FILE], kind: "card" });
    return scanRecordOf(scanned);
  }

  /**
   * `cardKey` of the project (docs/04 §6.6). A placeholder (`none`) has the key `UNBUILT_HASH`,
   * which no computed key equals.
   */
  #cardKeyOf(project: ProjectConfig, filesHash: string, notes: OwnerNotes | null): string {
    return computeCardKey({
      filesHash,
      project,
      ownerName: this.#input.config.owner.name,
      notesSha256: notes?.sha256 ?? null,
      cardPromptVersion: CARD_PROMPT_VERSIONS[project.tier],
    });
  }

  /**
   * Refuses a card the build keeps from the previous snapshot when it is over the guardrail
   * `limits.maxCardChars` (docs/04 §6.3): the limit is not an input of `cardKey`, so lowering it
   * leaves the card current, and the build measures it again. Refuses it too when it, or the line
   * `index.md` will give the project, holds a term of `card.forbiddenTerms` (D25): the line is
   * computed from `languages` (those of the `meta.json` the directory will have) and `card` (its
   * current card record, `null` without one), as `index.md` computes it. The placeholder of
   * `--no-cards` is exempt from both: `push` refuses a pending card.
   */
  async #keptCardFits(
    project: ProjectConfig,
    markdown: string,
    indexInputs: () => Promise<{ languages: readonly string[]; card: CardJson | null }>,
  ): Promise<CliError | null> {
    if (isPlaceholder(markdown)) return null;
    const max = this.#input.config.defaults.limits.maxCardChars;
    const size = cardSize(markdown);
    if (size.chars > max) {
      throw new CliError(
        "card_invalid",
        `projects/${project.id}/CARD.md holds ${size.chars} characters, over limits.maxCardChars (${max}); shorten .askfolio/cards/${project.id}/card.json and run: askfolio card check ${project.id}, or raise defaults.limits.maxCardChars in askfolio.yaml`,
      );
    }
    // Read only for a project that declares terms: a workspace without them reads what it read
    // before task 53.
    if (!declaresTerms(project)) return null;
    const { languages, card } = await indexInputs();
    return keptCardTerms(project, project, markdown, languages, card);
  }

  /** The owner notes of `project`; throws the error reading them gave. */
  #notesOf(project: ProjectConfig): OwnerNotes | null {
    const notes = this.#ownerNotes.get(project.id) ?? null;
    if (notes instanceof CliError) throw notes;
    return notes;
  }

  /** Whether a lock entry describes the project as `askfolio.yaml` declares it now. */
  isFresh(project: ProjectConfig, entry: LockProject | undefined): boolean {
    const { config, paths } = this.#input;
    if (entry === undefined || entry.filesHash === null || entry.dirHash === null) return false;
    const notes = this.#ownerNotes.get(project.id) ?? null;
    if (notes instanceof CliError) return false;
    return (
      entry.ref === (project.ref ?? config.defaults.ref) &&
      sameSource(entry, project) &&
      entry.tier === project.tier &&
      entry.filesKey === filesKeyOf(config, project, entry.commit, paths.root) &&
      (entry.cardPending || entry.cardKey === this.#cardKeyOf(project, entry.filesHash, notes)) &&
      existsSync(projectDir(paths, project.id))
    );
  }

  /**
   * Checks a project this build did not select and whose directory the snapshot retains (docs/07
   * §2.5): its owner notes must be usable and, when its lock entry is fresh, its card is measured
   * against the guardrail and its notes are scanned, both under the configuration of this build,
   * neither being an input of its keys. A build records the configuration as built only when every
   * retained project passes, so a targeted build never makes an unchecked project pushable. The
   * recorded scans of its files and card are re-checked under the current `scan.allow` for every
   * retained directory, its lock entry current or not (task 52); returns its lock entry with those
   * records when the entry had none and both were made here (`#firstFilesScan`, `#firstCardScan`),
   * else `undefined`. Throws what the project's own build would report.
   */
  async retained(
    project: ProjectConfig,
    entry: LockProject | undefined,
  ): Promise<LockProject | undefined> {
    const dir = projectDir(this.#input.paths, project.id);
    if (entry === undefined || entry.dirHash === null || !existsSync(dir)) return undefined;
    const dirHash = entry.dirHash;
    // Unusable notes leave the project not fresh; said here rather than by a later push.
    const notes = this.#notesOf(project);
    // A directory whose meta.json this CLI cannot use is left out of manifest.json, which the
    // validation then reports without its cause: the cause and its command are named here, as the
    // project's own build names them (task 51 review).
    const intact = () => sameTree(dir, dirHash);
    const meta = await readProjectMetaState(dir);
    if (meta.kind !== "meta" || meta.meta.id !== project.id) {
      throw meta.kind !== "missing" && (await intact())
        ? metaUnreadable(project.id)
        : modifiedByHand(project.id);
    }
    // Only a regular file is read: the snapshot validation reports anything else (docs/04 §3.3).
    const cardPath = join(dir, CARD_FILE);
    const isFile = await lstat(cardPath).then(
      (stat) => stat.isFile(),
      () => false,
    );
    const card = isFile ? await readOptionalText(cardPath) : null;
    // A card or placeholder of another version of the CLI: the validation's rule 5 would name the
    // line only; the command that replaces it is named here.
    if (card !== null && card.split("\n", 3)[2] !== cardProvenanceLine(meta.meta)) {
      if (!(await intact())) throw modifiedByHand(project.id);
      throw outdatedProvenance(project.id, meta.meta.cardSource);
    }
    const fresh = this.isFresh(project, entry);
    let termError: CliError | null = null;
    if (card !== null) {
      const indexInputs = async () => {
        const record = await readCardRecord(this.#input.paths, project.id, meta.meta.tier);
        const built = record !== null && record.cardKey === entry.cardKey ? record.card : null;
        return { languages: languagesOf(meta.meta), card: built };
      };
      if (fresh) termError = await this.#keptCardFits(project, card, indexInputs);
      // The owner's limit as it is now, whether or not the card's key is current (D25): a term
      // added after the card was built leaves the project stale, and its card and line of
      // index.md, as the snapshot keeps them, are refused (the title and tier of its meta.json).
      else if (declaresTerms(project) && !isPlaceholder(card)) {
        const { languages, card: built } = await indexInputs();
        termError = keptCardTerms(project, meta.meta, card, languages, built);
      }
    }
    // A term never hides the re-checks below: both are reported (`alongTermError`).
    return alongTermError(termError, async () => {
      // The recorded scans describe the directory the snapshot keeps, whatever the configuration
      // would rebuild: they are re-checked for every retained directory, current or not (task 52).
      const recorded = entry.scans;
      if (recorded !== undefined) {
        await this.#keptFiles(project, entry, dir);
        if (fresh && notes !== null) await this.scanNotes(project.id, notes, null);
        await this.#keptCard(project, entry, dir);
        return undefined;
      }
      // An entry without them has them made once, from the directory itself: it must be the one
      // the entry describes, and its own meta.json says what it was built as. The card it holds is
      // scanned even when its files cannot be had again (`#firstFilesScan`): the entry then stays
      // without a record, which push refuses, but a finding of the card is reported by this build.
      if (!(await intact())) throw modifiedByHand(project.id);
      const files = await this.#firstFilesScan(project, entry, meta.meta, join(dir, "files"));
      if (fresh && notes !== null) await this.scanNotes(project.id, notes, null);
      const cardScan = await this.#firstCardScan(project.id, meta.meta, dir);
      return files === null ? undefined : { ...entry, scans: { files, card: cardScan } };
    });
  }

  /** Builds one project; never throws for a failure of the project itself. */
  async project(
    project: ProjectConfig,
    original: LockProject | undefined,
  ): Promise<ProjectOutcome> {
    const { paths } = this.#input;
    const work = join(paths.workDir, project.id);
    try {
      return await this.#project(project, original, work);
    } catch (error) {
      const failure = asCliError(error);
      return {
        result: {
          id: project.id,
          status: "failed",
          filesRebuilt: false,
          cardRebuilt: false,
          // The previous directory stays, with the card of its previous lock entry.
          cardSource:
            original !== undefined && original.dirHash !== null ? original.cardSource : null,
          error: { code: failure.code, message: failure.message },
        },
        entry: undefined,
        line: `✖ ${failure.code}`,
        diff: [],
      };
    } finally {
      // Rule 8: a summary-only project's files never outlive the build, even after a failure.
      await rm(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  async #project(
    project: ProjectConfig,
    original: LockProject | undefined,
    work: string,
  ): Promise<ProjectOutcome> {
    const { paths, config, options, output } = this.#input;
    const { id, tier } = project;
    const terms = foldedTerms(project.card?.forbiddenTerms);
    const dir = projectDir(paths, id);
    const notes = this.#notesOf(project);
    const notesPath = notes?.path ?? null;

    const { entry: pinned, note } = await pinStep(this.#input, project, original);
    this.#pinNotes.set(id, note);
    const entry: LockProject = { ...pinned, tier };
    const filesKey = filesKeyOf(config, project, entry.commit, paths.root);
    const record = await readCardRecord(paths, id, tier);
    const recordCurrent = (key: string) => record !== null && record.cardKey === key;
    /** The card `index.md` describes the project with when its lock entry keeps `cardKey`. */
    const indexCard = (): CardJson | null =>
      record !== null && recordCurrent(entry.cardKey) ? record.card : null;
    const noCards = options.cards === "none";

    // For a project whose card is current: its prepared card is taken when it is current and
    // differs from the record, and a stale one is a note (docs/04 §6.6, §6.7). Looked at once, with
    // the build's files; never under --no-cards.
    let probed = false;
    let takeLocal = false;
    const probe = async (files: { filesKey: string; filesHash: string }): Promise<void> => {
      if (noCards || probed || record === null) return;
      probed = true;
      const result = await probeLocalCard({
        paths,
        config,
        project,
        entry,
        filesKey: files.filesKey,
        filesHash: files.filesHash,
        notes,
        recorded: record.card,
      });
      if (result.kind === "take") takeLocal = true;
      if (result.kind === "note") this.#notes.set(id, [result.note]);
    };

    let intact = false;
    const checkIntact = async (): Promise<void> => {
      if (intact) return;
      const same =
        existsSync(dir) && entry.dirHash !== null && (await sameTree(dir, entry.dirHash));
      if (!same) throw modifiedByHand(id);
      intact = true;
    };

    // A directory whose meta.json fails the current schema or whose CARD.md line 3 is not its
    // provenance line cannot be kept as it is: its card is due again (the prepared card, or the
    // placeholder under --no-cards).
    const cardOutdated = existsSync(dir) && !(await provenanceCurrent(dir));

    const needFiles = options.force || entry.filesHash === null || filesKey !== entry.filesKey;
    if (!needFiles && entry.filesHash !== null) {
      const cardKey = this.#cardKeyOf(project, entry.filesHash, notes);
      let needCard =
        options.force || cardOutdated || cardKey !== entry.cardKey || !recordCurrent(entry.cardKey);
      if (!needCard) {
        await probe({ filesKey, filesHash: entry.filesHash });
        needCard = takeLocal;
      }
      if (!needCard || (noCards && !cardOutdated)) {
        // Nothing in the directory changes: it is reused as it is, once its card is measured
        // against the guardrail, the recorded scans of its files and card re-checked under the
        // current scan.allow and its notes scanned, as every build does (docs/04 §5.1, §5.4, §6.3).
        await checkIntact();
        const termError = await this.#keptCardFits(
          project,
          await readFile(join(dir, CARD_FILE), "utf8"),
          async () => {
            const kept = await readProjectMeta(dir);
            return { languages: kept === null ? [] : languagesOf(kept), card: indexCard() };
          },
        );
        const scans: LockScans = await alongTermError(termError, async () => {
          const filesScan = await this.#keptFiles(project, entry, dir);
          if (notes !== null) await this.scanNotes(id, notes, null);
          return { files: filesScan, card: await this.#keptCard(project, entry, dir) };
        });
        const pending = needCard;
        return {
          result: {
            id,
            status: "reused",
            filesRebuilt: false,
            cardRebuilt: false,
            cardSource: entry.cardSource,
          },
          entry: { ...entry, cardPending: pending, scans },
          line: pending ? "reused   card · pending (--no-cards)" : "reused",
          diff: [],
        };
      }
    }

    // Something changes: the directory is assembled in work/<id>/.
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
    await realDirectory(work);
    const cardDue = (key: string) =>
      options.force ||
      cardOutdated ||
      takeLocal ||
      key !== entry.cardKey ||
      !recordCurrent(entry.cardKey);
    let files: FilesState;
    let filesUsed: ReadonlySet<number> | null = null;
    let filesScan: ScanRecord;
    // Past the reuse above, a card is due whenever the files stage does not have to run: a
    // summary-only project then filters its files again, since only work/ ever holds them.
    if (needFiles || tier === "summary-only") {
      const stageResult = await runFilesStage({
        paths,
        config,
        project,
        lock: entry,
        git: { env: this.#input.context.env, output },
      });
      printFilterCounts(stageResult.report, output);
      const scanned = await this.scan({
        target: id,
        root: stageResult.filesDir,
        files: stageResult.report.kept,
        kind: "project",
        notesPath,
      });
      filesUsed = usedEntries(scanned);
      filesScan = scanRecordOf(scanned);
      files = {
        filesDir: stageResult.filesDir,
        kept: stageResult.report.kept,
        stack: stageResult.stack,
        stats: stageResult.stats,
        filesKey: stageResult.filesKey,
        filesHash: stageResult.filesHash,
        ran: true,
      };
    } else {
      // public or private: the card changes, the files are those of the previous directory.
      await checkIntact();
      const state = await readProjectMetaState(dir);
      // The directory is the one lock.json records: a meta.json it cannot read was written so.
      if (state.kind === "unreadable") throw metaUnreadable(id);
      const previous = state.kind === "meta" ? state.meta : null;
      const filesDir = join(work, "files");
      if (previous === null || entry.filesHash === null || !existsSync(join(dir, "files"))) {
        throw modifiedByHand(id);
      }
      await cp(join(dir, "files"), filesDir, {
        recursive: true,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
      });
      if ((await treeHash(filesDir)) !== entry.filesHash) throw modifiedByHand(id);
      const kept = (await walk(filesDir))
        .filter((file) => file.kind === "file")
        .map((file) => file.relative.toString("utf8"))
        .sort(byteOrder);
      // Files not scanned again: their recorded scan, under the current scan.allow.
      filesScan = await this.#keptFiles(project, entry, dir, filesDir);
      files = {
        filesDir,
        kept,
        stack: previous.stack,
        stats: previous.stats,
        filesKey,
        filesHash: entry.filesHash,
        ran: false,
      };
    }

    const cardKey = this.#cardKeyOf(project, files.filesHash, notes);
    if (!cardDue(cardKey)) await probe(files);
    const cardPath = join(work, CARD_FILE);
    const facts = { stats: files.stats, stack: files.stack, committedAt: entry.committedAt };
    let card: {
      text: string;
      cardKey: string;
      cardPromptVersion: string;
      cardSource: CardSource;
      pending: boolean;
      state: "local" | "kept" | "pending";
    };
    let takenRecord: Parameters<typeof writeCardRecord>[1] | null = null;
    let cardScan: ScanRecord | null;
    // The owner notes are scanned in every build of the project, like the profile, before a card
    // is taken (docs/04 §5.1). A failure stops the project here, as before task 53, unless the
    // project keeps its card and declares terms: that card is then still checked, and a term it
    // holds is reported with the notes' failure (`alongTermError`, docs/04 §6.3).
    let notesError: CliError | null = null;
    if (notes !== null) {
      try {
        await this.scanNotes(id, notes, filesUsed);
      } catch (error) {
        if ((cardDue(cardKey) && !noCards) || !declaresTerms(project)) throw error;
        notesError = asCliError(error);
      }
    }
    if (cardDue(cardKey) && !noCards) {
      // The prepared card, checked against this build's own filtered set.
      const taken = await takeLocalCard({
        paths,
        config,
        project,
        entry,
        filesKey: files.filesKey,
        filesHash: files.filesHash,
        filesDir: files.filesDir,
        kept: files.kept,
        facts,
        notes,
      });
      await writeFileAtomic(cardPath, taken.markdown, output);
      cardScan = scanRecordOf(
        await this.scan({ target: id, root: work, files: [CARD_FILE], kind: "card" }),
      );
      card = {
        text: taken.markdown,
        cardKey: taken.cardKey,
        cardPromptVersion: taken.cardPromptVersion,
        cardSource: "local",
        pending: false,
        state: "local",
      };
      takenRecord = {
        id,
        cardKey: taken.cardKey,
        cardPromptVersion: taken.cardPromptVersion,
        cardSource: "local",
        card: taken.card,
      };
    } else if (!cardDue(cardKey)) {
      // The files changed but not the card's inputs: the previous card is kept, within the
      // guardrail.
      const { kept, scan } = await alongTermError(notesError, async () => {
        await checkIntact();
        const kept = await readFile(join(dir, CARD_FILE), "utf8");
        const termError = await this.#keptCardFits(project, kept, async () => ({
          languages: languagesOf(files),
          card: indexCard(),
        }));
        const scan = await alongTermError(termError, () => this.#keptCard(project, entry, dir));
        return { kept, scan };
      });
      cardScan = scan;
      card = {
        text: kept,
        cardKey: entry.cardKey,
        cardPromptVersion: entry.cardPromptVersion,
        cardSource: entry.cardSource,
        pending: false,
        state: "kept",
      };
    } else {
      // --no-cards: the previous card when it is intact and of the same tier, else a placeholder.
      // A previous card is a real card: only the placeholder is exempt from the guardrail.
      const { previous, scan } = await alongTermError(notesError, async () => {
        const previous = await this.#previousCard(dir, entry, tier);
        const termError =
          previous === null
            ? null
            : await this.#keptCardFits(project, previous, async () => ({
                languages: languagesOf(files),
                card: indexCard(),
              }));
        const scan =
          previous === null
            ? null
            : await alongTermError(termError, () => this.#keptCard(project, entry, dir));
        return { previous, scan };
      });
      cardScan = scan;
      card =
        previous === null
          ? {
              text: pendingCard(project),
              cardKey: UNBUILT_HASH,
              cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
              cardSource: "none",
              pending: true,
              state: "pending",
            }
          : {
              text: previous,
              cardKey: entry.cardKey,
              cardPromptVersion: entry.cardPromptVersion,
              cardSource: entry.cardSource,
              pending: true,
              state: "pending",
            };
    }
    if (card.state === "kept" || card.state === "pending") {
      await writeFileAtomic(cardPath, card.text, output);
    }

    const meta = projectMeta({
      project,
      lock: entry,
      stack: files.stack,
      stats: files.stats,
      builtAt: this.#builtAt,
      cardPromptVersion: card.cardPromptVersion,
      cardSource: card.cardSource,
    });
    await writeFileAtomic(join(work, META_FILE), metaText(meta), output);
    if (tier === "summary-only") {
      // Rule 8: summary-only files never enter the snapshot.
      await rm(join(work, "files"), { recursive: true, force: true, maxRetries: 3 });
      if (existsSync(join(work, "files"))) {
        throw new CliError("internal_error", `could not delete the files of ${id} from work/`);
      }
    }
    const dirHash = await treeHash(work);
    const previousCard = await readOptionalText(join(dir, CARD_FILE));
    if (takenRecord !== null) await writeCardRecord(paths, takenRecord, output);
    await realDirectory(join(paths.snapshotDir, "projects"));
    await replaceDirectory(work, dir, `${work}.previous`, output);

    const filesPart = !files.ran
      ? "files · unchanged"
      : tier === "summary-only"
        ? "files ✔ (dropped, summary-only)"
        : `files ✔ ${files.stats.fileCount} ${files.stats.fileCount === 1 ? "file" : "files"}, ${formatBytes(files.stats.bytes)}`;
    const cardPart =
      card.state === "local"
        ? `card ✔ local (${card.cardPromptVersion})`
        : card.state === "kept"
          ? "card · unchanged"
          : "card · pending (--no-cards)";
    return {
      result: {
        id,
        status: "built",
        filesRebuilt: files.ran,
        cardRebuilt: card.state === "local",
        cardSource: card.cardSource,
      },
      entry: {
        ...entry,
        filesKey: files.filesKey,
        filesHash: files.filesHash,
        cardKey: card.cardKey,
        cardPromptVersion: card.cardPromptVersion,
        cardSource: card.cardSource,
        cardPending: card.pending,
        dirHash,
        builtAt: this.#builtAt,
        scans: { files: filesScan, card: cardScan },
      },
      line: `${filesPart}   ${cardPart}`,
      // No diff line shows a term of the project's current card.forbiddenTerms (D25).
      diff: cardDiff(`projects/${id}/${CARD_FILE}`, previousCard, card.text).map((line) =>
        maskedDiffLine(line, terms),
      ),
    };
  }

  /**
   * The previous `CARD.md` when its directory is intact, its card is of `tier`, and its line 3 is
   * the provenance line of its `meta.json` (a card written before that line existed is replaced by
   * the placeholder, so the snapshot stays valid, docs/04 §3.3 rule 5).
   */
  async #previousCard(dir: string, entry: LockProject, tier: string): Promise<string | null> {
    if (!existsSync(dir) || entry.dirHash === null) return null;
    // Not `sameTree`: a directory that cannot be hashed fails the project here, before anything
    // is replaced. Read as "not intact", it would be swapped for a new one that the lock does not
    // describe when the old one cannot be deleted either (task 51 review).
    if ((await treeHash(dir)) !== entry.dirHash) return null;
    const meta = await readProjectMeta(dir);
    if (meta === null || !meta.cardPromptVersion.startsWith(`card-${tier}@`)) return null;
    if (meta.cardPromptVersion !== entry.cardPromptVersion) return null;
    const card = await readOptionalText(join(dir, CARD_FILE));
    if (card === null || card.split("\n", 3)[2] !== cardProvenanceLine(meta)) return null;
    return card;
  }

  /** Scans `PROFILE.md` and copies it into the snapshot; returns the SHA-256 of what it copied. */
  async profile(): Promise<{ readonly sha256: string; readonly scan: ScanRecord }> {
    const { paths, config, output } = this.#input;
    const source = localSourcePath(paths.root, config.profile);
    const scanned = scanFileOf(paths.root, source);
    // The profile is read once: the bytes scanned are the bytes copied, so the record of the scan
    // (lock.json `profileScan`) describes the profile the snapshot holds (task 52).
    const bytes = await readFile(source);
    const tmp = await mkdtemp(join(tmpdir(), "askfolio-profile-"));
    let result: ScanResult;
    try {
      const file = join(tmp, ...scanned.path.split("/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      result = await this.scan({
        target: PROFILE_TARGET,
        root: tmp,
        files: [scanned.path],
        kind: "profile",
      });
    } finally {
      await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
    await realDirectory(join(paths.snapshotDir, "profile"));
    await writeFileAtomic(join(paths.snapshotDir, ...PROFILE_PATH.split("/")), bytes, output);
    // The digest of those same bytes, not of a second read of what was written: the record and
    // the digest cannot describe two files.
    return {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      scan: scanRecordOf(result),
    };
  }

  /** Generates and scans `index.md`, then writes it into the snapshot. */
  async index(lock: LockFile): Promise<void> {
    const { paths, config, output } = this.#input;
    const projects = await snapshotProjects(paths, config);
    const text = await indexText(paths, config, projects, lock);
    const draft = join(paths.workDir, INDEX_PATH);
    try {
      await writeFileAtomic(draft, text, output);
      await this.scan({
        target: INDEX_TARGET,
        root: paths.workDir,
        files: [INDEX_PATH],
        kind: "index",
      });
    } finally {
      await rm(draft, { force: true });
    }
    await writeFileAtomic(join(paths.snapshotDir, INDEX_PATH), text, output);
  }
}

/** A project directory left at its backup path by an interrupted replacement is moved back. */
async function restoreInterrupted(
  paths: WorkspacePaths,
  config: AskfolioConfig,
  output: Output,
): Promise<void> {
  for (const project of config.projects) {
    const backup = join(paths.workDir, `${project.id}.previous`);
    if (!existsSync(backup)) continue;
    const dir = projectDir(paths, project.id);
    if (existsSync(dir)) {
      await rm(backup, { recursive: true, force: true, maxRetries: 3 });
    } else {
      output.warn(`restoring projects/${project.id}/ after an interrupted build`);
      await renameWithRetry(backup, dir);
    }
  }
}

/**
 * Deletes what a crashed build left in `work/` (a summary-only project's files among them), keeping
 * the `<id>.previous` backups, which `restoreInterrupted` handles first.
 */
async function clearWork(paths: WorkspacePaths, output: Output): Promise<void> {
  for (const name of await readdir(paths.workDir)) {
    if (name.endsWith(".previous")) continue;
    output.debug(`deleting ${STATE_DIR}/work/${name}, left by an interrupted build`);
    await rm(join(paths.workDir, name), { recursive: true, force: true, maxRetries: 3 });
  }
}

function priority(error: CliError): number {
  const index = EXIT_PRIORITY.indexOf(CLI_EXIT_CODES[error.code]);
  return index === -1 ? EXIT_PRIORITY.length : index;
}

/** The failure whose exit code comes first in the build's exit priority (5, 7, 6, 4, 8, …). */
export function mostSevere<T extends { readonly error: CliError }>(failures: readonly T[]): T {
  const first = [...failures].sort((a, b) => priority(a.error) - priority(b.error))[0];
  if (first === undefined) throw new Error("mostSevere: no failure");
  return first;
}

/**
 * Runs the build. Returns the result document; throws a `CliError` carrying it (`result`) when
 * a project, the profile, the index or the snapshot validation failed.
 */
export async function runBuild(input: BuildInput): Promise<BuildResult> {
  const { paths, config, options, output } = input;
  for (const dir of [paths.stateDir, paths.workDir, paths.reportsDir, paths.snapshotDir]) {
    await realDirectory(dir);
  }
  await realDirectory(join(paths.snapshotDir, "projects"));

  const declared = new Set(config.projects.map((project) => project.id));
  const unknown = options.projects.filter((id) => !declared.has(id));
  if (unknown.length > 0) {
    throw new CliError(
      "invalid_config",
      unknown.map((id) => `unknown project id ${JSON.stringify(id)}`).join("\n"),
    );
  }
  const selected =
    options.projects.length === 0
      ? config.projects
      : config.projects.filter((project) => options.projects.includes(project.id));

  await restoreInterrupted(paths, config, output);
  await clearWork(paths, output);
  const ownerNotes = new Map<string, OwnerNotes | null | CliError>();
  for (const project of config.projects) {
    try {
      ownerNotes.set(project.id, await readOwnerNotes(paths, config, project));
    } catch (error) {
      ownerNotes.set(project.id, asCliError(error));
    }
  }
  const builder = new Builder(input, ownerNotes);
  const previous = input.lock;
  const lock: LockFile = { ...previous, projects: { ...previous.projects } };
  const failures: { label: string; error: CliError }[] = [];
  const results: ProjectResult[] = [];
  const diffs: (readonly string[])[] = [];
  const cardsChanged: string[] = [];
  const notes: string[] = [];
  const width = Math.max(0, ...selected.map((project) => project.id.length)) + 3;

  for (const project of selected) {
    const outcome = await builder.project(project, lock.projects[project.id]);
    const note = builder.pinNote(project.id);
    if (note !== null) {
      const line = pinNoteLine(note, outcome.entry !== undefined);
      notes.push(line);
      output.line(line);
    }
    results.push(outcome.result);
    output.line(`${project.id.padEnd(width)}${outcome.line}`);
    for (const line of builder.notes(project.id)) {
      notes.push(line);
      output.line(line);
    }
    if (outcome.entry === undefined) {
      const error = outcome.result.error;
      if (error !== undefined) {
        failures.push({ label: project.id, error: new CliError(error.code, error.message) });
      }
      continue;
    }
    lock.projects[project.id] = outcome.entry;
    if (outcome.diff.length > 0) {
      diffs.push(outcome.diff);
      cardsChanged.push(project.id);
    }
  }

  // The projects not selected stay in the snapshot as they are: each is checked under the
  // configuration of this build before that configuration is recorded as built.
  const chosen = new Set(selected.map((project) => project.id));
  for (const project of config.projects) {
    if (chosen.has(project.id)) continue;
    try {
      const recorded = await builder.retained(project, lock.projects[project.id]);
      if (recorded !== undefined) lock.projects[project.id] = recorded;
    } catch (error) {
      const failure = asCliError(error);
      failures.push({
        label: `${project.id} (not selected, kept from the previous build)`,
        error:
          failure instanceof DirectoryError
            ? failure
            : new CliError(
                failure.code,
                `${failure.message}; then run: askfolio build --project ${project.id}`,
              ),
      });
    }
  }

  const warnRemoval = (id: string) =>
    output.warn(`deleting projects/${id}/ of the snapshot: ${id} is not in askfolio.yaml`);
  for (const id of await removeUndeclaredProjects(paths, config, warnRemoval)) {
    output.line(`removed projects/${id}/ (not in askfolio.yaml)`);
  }
  for (const id of Object.keys(lock.projects)) {
    if (!declared.has(id)) delete lock.projects[id];
  }

  // The profile and the record of its scan change together: a profile that failed its scan is not
  // copied, and the previous one keeps its record.
  let profileSha256 = previous.profileSha256;
  let profileScan = previous.profileScan;
  try {
    ({ sha256: profileSha256, scan: profileScan } = await builder.profile());
  } catch (error) {
    failures.push({ label: PROFILE_TARGET, error: asCliError(error) });
  }
  try {
    await builder.index(lock);
  } catch (error) {
    failures.push({ label: INDEX_PATH, error: asCliError(error) });
  }
  const manifest = await writeManifest(
    paths,
    {
      config,
      projects: await snapshotProjects(paths, config),
      builtAt: builder.builtAt,
      cliVersion: cliVersion(),
    },
    output,
  );
  if (manifest === null) {
    failures.push({
      label: "snapshot",
      error: new CliError(
        "snapshot_invalid",
        `manifest.json not written: ${PROFILE_PATH} or ${INDEX_PATH} is missing from the snapshot`,
      ),
    });
  } else {
    const validation = await validateSnapshot(paths.snapshotDir, { supportedFormatVersions: [1] });
    if (!validation.ok) {
      failures.push({
        label: "snapshot",
        error: new CliError(
          "snapshot_invalid",
          `${STATE_DIR}/snapshot is invalid:\n${validation.violations
            .map((violation) => `  rule ${violation.rule}: ${violation.path}: ${violation.message}`)
            .join("\n")}`,
        ),
      });
    }
  }

  // configSha256 records the configuration only when the snapshot is complete for it: every
  // project of askfolio.yaml built (or pending) from its current inputs, profile, index and
  // validation passed. Otherwise the previous value stays, so push reports build_stale (S69).
  const complete =
    failures.length === 0 &&
    config.projects.every((project) => builder.isFresh(project, lock.projects[project.id]));
  await writeLockFile(
    paths,
    {
      ...lock,
      configSha256: complete ? input.configSha256 : previous.configSha256,
      profileSha256,
      ...(profileScan === undefined ? {} : { profileScan }),
    },
    config.projects.map((project) => project.id),
    output,
  );

  for (const diff of diffs) {
    output.line("");
    for (const line of diff) output.line(line);
  }
  output.line("");
  const changed = `${cardsChanged.length} ${cardsChanged.length === 1 ? "card" : "cards"} changed.`;
  if (failures.length > 0) output.line(changed);
  else if (cardsChanged.length > 0) {
    output.line(`${changed} Review them, then run: askfolio push --target <target>`);
  } else output.line(`${changed} Run: askfolio push --target <target>`);

  const result: BuildResult = {
    cards: options.cards,
    projects: results,
    cardsChanged,
    notes,
    snapshot: `${STATE_DIR}/snapshot`,
  };
  if (failures.length > 0) {
    const first = mostSevere(failures);
    throw new CliError(
      first.error.code,
      failures.map((failure) => `${failure.label}: ${failure.error.message}`).join("\n"),
      { result },
    );
  }
  return result;
}
