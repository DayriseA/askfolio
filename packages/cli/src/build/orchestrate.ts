// `askfolio build` (docs/07-maintainer-cli.md §2.5; docs/04-snapshot-and-manifest.md §2-§7): the
// snapshot `.askfolio/snapshot/` built incrementally, project by project, from the files stage
// (task 08), the scan (task 09) and card generation (task 10). For each selected project:
//
// 1. a missing pin, or one whose `ref` (or source) differs from `askfolio.yaml`, is resolved and
//    said so; the files stage fetches the pinned commit;
// 2. the files stage runs when `filesKey` differs from `lock.json` (or with `--force`), and its
//    filtered set is scanned, every tier, before any card call;
// 3. the card stage runs when `cardKey`, recomputed for the card's recorded writer, differs (or
//    with `--force`): the writer `--cards` names writes the card (the API, or the prepared local
//    card, `cards/local/take.ts`), then it is written and scanned;
// 4. otherwise the directory is reused, after its tree hash is checked against `lock.json`.
//
// With `--cards local`, a project whose card is current also takes its prepared card when that
// card is current and differs from its record, and a stale prepared card is only a note (docs/04
// §6.6, §6.7). A local card that is missing or stale fails its project: the build never falls back
// to the API. `ASKFOLIO_LLM_API_KEY` is checked only when a card must be written through the API.
//
// A project is assembled in `.askfolio/work/<id>/` (`CARD.md`, `meta.json`, `files/`) and then
// replaces `.askfolio/snapshot/projects/<id>/`. A `summary-only` project's `files/` feed its card
// and its scan from `work/` and are deleted before the directory moves (AGENTS.md rule 8); its work
// directory is deleted whatever happens. A failing project keeps its previous directory and lock
// entry; the others still build. Then `PROFILE.md` is scanned and copied, `index.md` generated and
// scanned, `manifest.json` written, the snapshot validated, and `lock.json` written atomically.
//
// Decisions (S69): see `00-spec-feedback.md` and docs/07 §2.5 (re-pin on a source change, the
// hand-modification check whenever a part of the previous directory is reused, the card of a
// pending project, which failures update `configSha256`, exit codes and output).
import { existsSync } from "node:fs";
import { cp, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSIONS,
  type CardSource,
  type CliConfig,
  cardProvenanceLine,
  INDEX_PATH,
  LOCAL_AGENT_CARD_MODEL,
  type LockFile,
  type LockProject,
  PROFILE_PATH,
  type ProjectConfig,
  type ProjectMeta,
  UNBUILT_CARD_MODEL,
} from "@askfolio/shared";
import { sha256File, treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import { renameWithRetry, replaceDirectory, writeFileAtomic } from "../atomic-write.js";
import {
  type CardLanguageModel,
  type CardLlmConfig,
  type CardWriter,
  cardLlmConfigOf,
  computeCardKey,
  createCardModel,
  generateCard,
} from "../cards/index.js";
import { probeLocalCard, takeLocalCard } from "../cards/local/take.js";
import type { CliContext } from "../environment.js";
import { CLI_EXIT_CODES, CliError, type CliErrorCode } from "../errors.js";
import { pinnedProject, UNBUILT_HASH, writeLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { pinProject, sameSource, shortCommit } from "../pin.js";
import {
  INDEX_TARGET,
  PROFILE_TARGET,
  reportScan,
  type ScanContext,
  type ScanInput,
  type ScannerRunner,
  scanPassed,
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
  readPreviousMeta,
  readProjectMeta,
} from "./meta.js";

/** Who writes the cards a build must write: `--cards api|local`, or `none` for `--no-cards`. */
export type CardsMode = "api" | "local" | "none";

export type BuildOptions = {
  /** Ids named by `--project`; empty for every project. */
  readonly projects: readonly string[];
  readonly force: boolean;
  readonly cards: CardsMode;
};

/** What tests inject through the command's programmatic entry point. */
export type BuildServices = {
  /** Builds the card model; `createCardModel` by default. */
  readonly createModel?: (config: CardLlmConfig) => CardLanguageModel;
  /** Runs gitleaks and trufflehog; spawns them by default. */
  readonly scannerRunner?: ScannerRunner;
  /** Waits between card call retries. */
  readonly sleep?: (ms: number) => Promise<void>;
};

export type BuildInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  /** SHA-256 of the exact bytes of `askfolio.yaml` the build read. */
  readonly configSha256: string;
  readonly cli: CliConfig<"build">;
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

/** The exit priority of failures (docs/07 §2.5: 5, then 7, 6, 4), then the others. */
const EXIT_PRIORITY: readonly number[] = [5, 7, 6, 4, 8, 3, 2, 1];

/** The text written as `CARD.md` of a project built with `--no-cards` before it had any card. */
export function pendingCard(project: ProjectConfig): string {
  const provenance = cardProvenanceLine({
    cardSource: "none",
    cardModel: UNBUILT_CARD_MODEL,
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

/** The message of a reused directory whose tree hash differs from `lock.json` (docs/04 §6.5). */
export function modifiedByHand(id: string): CliError {
  return new CliError(
    "snapshot_invalid",
    `projects/${id} was modified by hand; run askfolio build --project ${id} --force`,
  );
}

/** The failure of a card the build must write through the API without a key (docs/07 §2.5). */
export function missingKeyError(id: string): CliError {
  return new CliError(
    "invalid_request",
    `ASKFOLIO_LLM_API_KEY is not set, and the card of ${id} must be written through the API (--cards api); set the variable, or have a local agent write the card: askfolio card prepare ${id}, then askfolio build --cards local`,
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

/**
 * Scans one target as the build does (docs/04 §5): prints its report and writes its JSON; throws
 * `secrets_found` on findings. Shared with `card prepare`.
 */
export async function scanOrFail(
  paths: WorkspacePaths,
  input: ScanInput,
  context: ScanContext,
): Promise<void> {
  const { output } = context;
  const result = await scanTarget(input, context);
  await reportScan(paths, result, output);
  if (!scanPassed(result)) {
    const report = relative(paths.root, scanReportPath(paths, input.target, input.kind))
      .split(sep)
      .join("/");
    const count = `${result.findings.length} ${result.findings.length === 1 ? "finding" : "findings"}`;
    throw new CliError(
      "secrets_found",
      `secret scan failed for ${input.target}${input.kind === "card" ? " (CARD.md)" : ""}: ${count}; see ${report}`,
    );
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
  #model: CardLanguageModel | undefined;
  readonly #pinNotes = new Map<string, string | null>();
  readonly #notes = new Map<string, string[]>();

  /** The re-pin note of a project this build handled (`pinStep`), or `null`. */
  pinNote(id: string): string | null {
    return this.#pinNotes.get(id) ?? null;
  }

  /** The other notes of a project this build handled (a stale prepared card it did not need). */
  notes(id: string): readonly string[] {
    return this.#notes.get(id) ?? [];
  }

  constructor(input: BuildInput) {
    this.#input = input;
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

  /**
   * The card model, created for the first card written through the API; `invalid_request` when
   * `ASKFOLIO_LLM_API_KEY` is not set (docs/07 §1.3, §2.5: the key is required only then).
   */
  #modelOf(id: string): CardLanguageModel {
    if (this.#model === undefined) {
      const llm = cardLlmConfigOf(this.#input.cli);
      if (llm === null) throw missingKeyError(id);
      this.#model = (this.#input.services.createModel ?? createCardModel)(llm);
    }
    return this.#model;
  }

  /** Scans one target, prints its report and writes its JSON; throws `secrets_found` on findings. */
  async scan(input: ScanInput): Promise<void> {
    await scanOrFail(this.#input.paths, input, this.#scan);
  }

  /**
   * `cardKey` for the writer `source` (docs/04 §6.6): the build compares the key of the writer
   * `lock.json` records, so `--cards` never makes a current card stale. A placeholder (`none`) has
   * the key `UNBUILT_HASH`, which no computed key equals.
   */
  #cardKeyOf(project: ProjectConfig, filesHash: string, source: CardSource): string {
    const writer: CardWriter =
      source === "local"
        ? { source: "local" }
        : { source: "api", model: this.#input.cli.cardModel };
    return computeCardKey({
      filesHash,
      project,
      ownerName: this.#input.config.owner.name,
      cardPromptVersion: CARD_PROMPT_VERSIONS[project.tier],
      writer,
    });
  }

  /** Whether a lock entry describes the project as `askfolio.yaml` declares it now. */
  isFresh(project: ProjectConfig, entry: LockProject | undefined): boolean {
    const { config, paths } = this.#input;
    if (entry === undefined || entry.filesHash === null || entry.dirHash === null) return false;
    return (
      entry.ref === (project.ref ?? config.defaults.ref) &&
      sameSource(entry, project) &&
      entry.tier === project.tier &&
      entry.filesKey === filesKeyOf(config, project, entry.commit) &&
      (entry.cardPending ||
        entry.cardKey === this.#cardKeyOf(project, entry.filesHash, entry.cardSource)) &&
      existsSync(projectDir(paths, project.id))
    );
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
    const dir = projectDir(paths, id);

    const { entry: pinned, note } = await pinStep(this.#input, project, original);
    this.#pinNotes.set(id, note);
    const entry: LockProject = { ...pinned, tier };
    const filesKey = filesKeyOf(config, project, entry.commit);
    const record = await readCardRecord(paths, id, tier);
    const recordCurrent = (key: string) => record !== null && record.cardKey === key;
    const recorded = entry.cardSource;
    const noCards = options.cards === "none";

    // --cards local, for a project whose card is current: its prepared card is taken when it is
    // current and differs from the record, and a stale one is a note (docs/04 §6.6, §6.7). Looked
    // at once, with the build's files.
    let probed = false;
    let takeLocal = false;
    const probe = async (files: { filesKey: string; filesHash: string }): Promise<void> => {
      if (options.cards !== "local" || probed || record === null) return;
      probed = true;
      const result = await probeLocalCard({
        paths,
        config,
        project,
        entry,
        filesKey: files.filesKey,
        filesHash: files.filesHash,
        recorded: record.card,
      });
      if (result.kind === "take") takeLocal = true;
      if (result.kind === "note") this.#notes.set(id, [result.note]);
    };

    let intact = false;
    const checkIntact = async (): Promise<void> => {
      if (intact) return;
      const same =
        existsSync(dir) && entry.dirHash !== null && (await treeHash(dir)) === entry.dirHash;
      if (!same) throw modifiedByHand(id);
      intact = true;
    };

    // A directory whose meta.json fails the current schema (no `cardSource`, written before
    // task 30) or whose CARD.md line 3 is not its provenance line cannot be kept as it is: its card
    // is due again (the API writer, or the placeholder under --no-cards); its files stay reused.
    const cardOutdated = existsSync(dir) && !(await provenanceCurrent(dir));

    const needFiles = options.force || entry.filesHash === null || filesKey !== entry.filesKey;
    if (!needFiles && entry.filesHash !== null) {
      const cardKey = this.#cardKeyOf(project, entry.filesHash, recorded);
      let needCard =
        options.force || cardOutdated || cardKey !== entry.cardKey || !recordCurrent(entry.cardKey);
      if (!needCard) {
        await probe({ filesKey, filesHash: entry.filesHash });
        needCard = takeLocal;
      }
      if (!needCard || (noCards && !cardOutdated)) {
        // Nothing in the directory changes: it is reused as it is.
        await checkIntact();
        const pending = needCard;
        return {
          result: {
            id,
            status: "reused",
            filesRebuilt: false,
            cardRebuilt: false,
            cardSource: entry.cardSource,
          },
          entry: { ...entry, cardPending: pending },
          line: pending ? "reused   card · pending (--no-cards)" : "reused",
          diff: [],
        };
      }
    }

    // Something changes: the directory is assembled in work/<id>/.
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
    await realDirectory(work);
    const generateNow = (key: string) =>
      options.force ||
      cardOutdated ||
      takeLocal ||
      key !== entry.cardKey ||
      !recordCurrent(entry.cardKey);
    let files: FilesState;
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
      await this.scan({
        target: id,
        root: stageResult.filesDir,
        files: stageResult.report.kept,
        kind: "project",
      });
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
      const previous = await readPreviousMeta(dir);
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

    const cardKey = this.#cardKeyOf(project, files.filesHash, recorded);
    if (!generateNow(cardKey)) await probe(files);
    const cardPath = join(work, CARD_FILE);
    const facts = { stats: files.stats, stack: files.stack, committedAt: entry.committedAt };
    let card: {
      text: string;
      cardKey: string;
      cardPromptVersion: string;
      cardModel: string;
      cardSource: CardSource;
      pending: boolean;
      state: "generated" | "local" | "kept" | "pending";
    };
    let generatedRecord: Parameters<typeof writeCardRecord>[1] | null = null;
    if (generateNow(cardKey) && options.cards === "local") {
      // The prepared card, checked against this build's own filtered set; never the API.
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
      });
      await writeFileAtomic(cardPath, taken.markdown, output);
      await this.scan({ target: id, root: work, files: [CARD_FILE], kind: "card" });
      card = {
        text: taken.markdown,
        cardKey: taken.cardKey,
        cardPromptVersion: taken.cardPromptVersion,
        cardModel: LOCAL_AGENT_CARD_MODEL,
        cardSource: "local",
        pending: false,
        state: "local",
      };
      generatedRecord = {
        id,
        cardKey: taken.cardKey,
        cardPromptVersion: taken.cardPromptVersion,
        cardModel: LOCAL_AGENT_CARD_MODEL,
        cardSource: "local",
        card: taken.card,
      };
    } else if (generateNow(cardKey) && options.cards === "api") {
      const model = this.#modelOf(id);
      const generated = await generateCard({
        config,
        project,
        facts,
        paths: files.kept,
        filesDir: files.filesDir,
        model,
        cardModel: this.#input.cli.cardModel,
        providerOptions: this.#input.cli.llmProviderOptions,
        output,
        ...(this.#input.services.sleep === undefined ? {} : { sleep: this.#input.services.sleep }),
      });
      await writeFileAtomic(cardPath, generated.markdown, output);
      await this.scan({ target: id, root: work, files: [CARD_FILE], kind: "card" });
      card = {
        text: generated.markdown,
        cardKey,
        cardPromptVersion: generated.cardPromptVersion,
        cardModel: this.#input.cli.cardModel,
        cardSource: "api",
        pending: false,
        state: "generated",
      };
      generatedRecord = {
        id,
        cardKey,
        cardPromptVersion: generated.cardPromptVersion,
        cardModel: this.#input.cli.cardModel,
        cardSource: "api",
        card: generated.card,
      };
    } else if (!generateNow(cardKey)) {
      // The files changed but not the card's inputs: the previous card is kept.
      await checkIntact();
      card = {
        text: await readFile(join(dir, CARD_FILE), "utf8"),
        cardKey: entry.cardKey,
        cardPromptVersion: entry.cardPromptVersion,
        cardModel: entry.cardModel,
        cardSource: entry.cardSource,
        pending: false,
        state: "kept",
      };
    } else {
      // --no-cards: the previous card when it is intact and of the same tier, else a placeholder.
      const previous = await this.#previousCard(dir, entry, tier);
      card =
        previous === null
          ? {
              text: pendingCard(project),
              cardKey: UNBUILT_HASH,
              cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
              cardModel: UNBUILT_CARD_MODEL,
              cardSource: "none",
              pending: true,
              state: "pending",
            }
          : {
              text: previous,
              cardKey: entry.cardKey,
              cardPromptVersion: entry.cardPromptVersion,
              cardModel: entry.cardModel,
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
      cardModel: card.cardModel,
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
    if (generatedRecord !== null) await writeCardRecord(paths, generatedRecord, output);
    await realDirectory(join(paths.snapshotDir, "projects"));
    await replaceDirectory(work, dir, `${work}.previous`, output);

    const filesPart = !files.ran
      ? "files · unchanged"
      : tier === "summary-only"
        ? "files ✔ (dropped, summary-only)"
        : `files ✔ ${files.stats.fileCount} ${files.stats.fileCount === 1 ? "file" : "files"}, ${formatBytes(files.stats.bytes)}`;
    const cardPart =
      card.state === "generated"
        ? `card ✔ regenerated (${card.cardPromptVersion})`
        : card.state === "local"
          ? `card ✔ local (${card.cardPromptVersion})`
          : card.state === "kept"
            ? "card · unchanged"
            : "card · pending (--no-cards)";
    return {
      result: {
        id,
        status: "built",
        filesRebuilt: files.ran,
        cardRebuilt: card.state === "generated" || card.state === "local",
        cardSource: card.cardSource,
      },
      entry: {
        ...entry,
        filesKey: files.filesKey,
        filesHash: files.filesHash,
        cardKey: card.cardKey,
        cardPromptVersion: card.cardPromptVersion,
        cardModel: card.cardModel,
        cardSource: card.cardSource,
        cardPending: card.pending,
        dirHash,
        builtAt: this.#builtAt,
      },
      line: `${filesPart}   ${cardPart}`,
      diff: cardDiff(`projects/${id}/${CARD_FILE}`, previousCard, card.text),
    };
  }

  /**
   * The previous `CARD.md` when its directory is intact, its card is of `tier`, and its line 3 is
   * the provenance line of its `meta.json` (a card written before that line existed is replaced by
   * the placeholder, so the snapshot stays valid, docs/04 §3.3 rule 5).
   */
  async #previousCard(dir: string, entry: LockProject, tier: string): Promise<string | null> {
    if (!existsSync(dir) || entry.dirHash === null) return null;
    if ((await treeHash(dir)) !== entry.dirHash) return null;
    const meta = await readProjectMeta(dir);
    if (meta === null || !meta.cardPromptVersion.startsWith(`card-${tier}@`)) return null;
    if (meta.cardPromptVersion !== entry.cardPromptVersion) return null;
    const card = await readOptionalText(join(dir, CARD_FILE));
    if (card === null || card.split("\n", 3)[2] !== cardProvenanceLine(meta)) return null;
    return card;
  }

  /** Scans `PROFILE.md` and copies it into the snapshot; returns the SHA-256 of what it copied. */
  async profile(): Promise<string> {
    const { paths, config, output } = this.#input;
    const source = localSourcePath(paths.root, config.profile);
    const scanned = scanFileOf(paths.root, source);
    await this.scan({
      target: PROFILE_TARGET,
      root: scanned.root,
      files: [scanned.path],
      kind: "profile",
    });
    const bytes = await readFile(source);
    await realDirectory(join(paths.snapshotDir, "profile"));
    await writeFileAtomic(join(paths.snapshotDir, ...PROFILE_PATH.split("/")), bytes, output);
    return sha256File(join(paths.snapshotDir, ...PROFILE_PATH.split("/")));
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
  const builder = new Builder(input);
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

  const warnRemoval = (id: string) =>
    output.warn(`deleting projects/${id}/ of the snapshot: ${id} is not in askfolio.yaml`);
  for (const id of await removeUndeclaredProjects(paths, config, warnRemoval)) {
    output.line(`removed projects/${id}/ (not in askfolio.yaml)`);
  }
  for (const id of Object.keys(lock.projects)) {
    if (!declared.has(id)) delete lock.projects[id];
  }

  let profileSha256 = previous.profileSha256;
  try {
    profileSha256 = await builder.profile();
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
