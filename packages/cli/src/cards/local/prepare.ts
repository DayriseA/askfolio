// `askfolio card prepare (<id>... | --all)` (docs/07-maintainer-cli.md §2.9, docs/04 §6.7): the
// inputs a local agent writes a card from. For each project, in `askfolio.yaml` order, under the
// workspace lock the command holds: the pin step of `build` (a pin that moves is recorded in
// `lock.json`, no other lock field changes), the fetch, the files stage and its scan, exactly as the
// build runs them (`pinStep`, `runFilesStage`, `scanOrFail`), in `.askfolio/work/<id>/`; then that
// work directory, completed with `instructions.md`, `card.schema.json`, `input.json`, the owner
// notes as `owner-notes.md` when the project declares them (read first, then scanned after the
// files, D24), and `prepare.json`, replaces `.askfolio/cards/<id>/` atomically, an existing
// `card.json` moved to `previous-card.json` (without one, an existing `previous-card.json` is
// kept). No model call; nothing under `.askfolio/snapshot/` is read or written, so
// the filtered copy of a `summary-only` project stays under `.askfolio/cards/` (AGENTS.md rule 8).
// A project that fails keeps its previous prepared directory and the others still prepare.
//
// Decisions (this module, docs/07 §2.9): `previous-card.json` is the `card.json` this prepare
// found; a prepare that finds none keeps the `previous-card.json` it finds (task 51, so a second
// prepare before any card is written does not lose the card the first kept), and leaves none
// when it finds neither; only a regular file is moved or kept, and a lookup or a copy that fails
// for another reason than an absent entry fails the project before the directory is replaced; the
// backup of an interrupted prepare is deleted only beside a real directory at the live path; a
// failed project's entry has `dir`, `fileCount` and `bytes` `null`; `input.json` and
// `prepare.json` end with a newline.
import { copyFile, lstat, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSIONS,
  type LockFile,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import { renameWithRetry, replaceDirectory, writeFileAtomic } from "../../atomic-write.js";
import {
  formatBytes,
  printFilterCounts,
  realDirectory,
  runFilesStage,
} from "../../build/filter.js";
import {
  asCliError,
  type BuildServices,
  mostSevere,
  pinNoteLine,
  pinStep,
  scanOrFail,
  scanOwnerNotes,
  usedEntries,
} from "../../build/orchestrate.js";
import type { CliContext } from "../../environment.js";
import { CliError, type CliErrorCode } from "../../errors.js";
import { writeLockFile } from "../../lock-file.js";
import type { Output } from "../../output.js";
import type { ScanContext } from "../../scan/index.js";
import { cliVersion } from "../../version.js";
import { STATE_DIR, type WorkspacePaths } from "../../workspace.js";
import { computeCardKey, ownerInputsSha256 } from "../card-key.js";
import { readOwnerNotes } from "../notes.js";
import { CARD_PROMPT_FILES, PROMPTS_DIR, parseCardPrompt } from "../prompts.js";
import { cardJsonSchemaDocument } from "../schema.js";
import {
  inputJsonText,
  PREPARED_FILES,
  type PreparedCard,
  PreparedCardSchema,
  preparedBackup,
  preparedDir,
  preparedLabel,
} from "./prepared.js";

export type PrepareInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  /** `lock.json`, or an empty lock when there is none. */
  readonly lock: LockFile;
  readonly context: CliContext;
  readonly output: Output;
  readonly services: Pick<BuildServices, "scannerRunner">;
  /** The selected projects, in `askfolio.yaml` order. */
  readonly projects: readonly ProjectConfig[];
};

/** One project of the `--json` document (docs/07 §2.9). */
export type PreparedProjectResult = {
  readonly id: string;
  readonly tier: Tier;
  readonly status: "prepared" | "failed";
  readonly dir: string | null;
  readonly cardPromptVersion: string;
  readonly fileCount: number | null;
  readonly bytes: number | null;
  readonly previousCard: boolean;
  /** The `card.notes` path whose content was copied as `owner-notes.md`, or `null`. */
  readonly ownerNotes: string | null;
  readonly error?: { readonly code: CliErrorCode; readonly message: string };
};

export type PrepareResult = { readonly projects: readonly PreparedProjectResult[] };

/** UTC ISO 8601, whole seconds. */
function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The system error code of a failed file operation (`EACCES`, `ENOSPC`), or `error`. */
const systemCode = (error: unknown): string =>
  (error as NodeJS.ErrnoException | null)?.code ?? "error";

/**
 * The failure of a lookup in the prepared directory or beside it, before anything is replaced:
 * the previous prepared directory stays as it was (task 51 review).
 */
function inspectionError(id: string, label: string, error: unknown): CliError {
  return new CliError(
    "internal_error",
    `cannot inspect ${label} (${systemCode(error)}); the prepared directory of ${id} was left as it was; fix the access to ${label}, then run: askfolio card prepare ${id}`,
    { cause: error },
  );
}

/** The failure of the copy of the previous card into the new directory, before the replacement. */
function copyError(id: string, label: string, error: unknown): CliError {
  return new CliError(
    "internal_error",
    `cannot copy ${label} to ${STATE_DIR}/work/${id}/${PREPARED_FILES.previousCard} (${systemCode(error)}); the prepared directory of ${id} was left as it was; fix the cause the error code names, then run: askfolio card prepare ${id}`,
    { cause: error },
  );
}

/**
 * What `path` is: `absent` only when it does not exist (`ENOENT`, or `ENOTDIR` for a parent that
 * is not a directory), `file` for a regular file, `directory` for a real directory, `other` for
 * anything else that exists (a symbolic link, dangling or not, is `other`). Any other error of
 * the lookup (`EACCES` on a directory that cannot be searched) fails the project, naming `label`:
 * a card the CLI could not see is never taken for absent.
 */
async function entryKind(
  id: string,
  path: string,
  label: string,
): Promise<"absent" | "file" | "directory" | "other"> {
  try {
    const stat = await lstat(path);
    return stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "other";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "absent";
    throw inspectionError(id, label, error);
  }
}

/**
 * A prepared directory an interrupted replacement left at its backup path is moved back. The
 * backup is deleted only beside a real directory at the live path, the new prepared directory of
 * the interrupted run. Beside anything else (a file, a symbolic link, dangling or not) the backup
 * may hold the only copy of the card: it is kept, and the project fails, naming both paths.
 */
async function restoreInterrupted(paths: WorkspacePaths, id: string, output: Output) {
  const backup = preparedBackup(paths, id);
  const backupLabel = `${preparedLabel(id)}.previous`;
  if ((await entryKind(id, backup, backupLabel)) === "absent") return;
  const live = await entryKind(id, preparedDir(paths, id), `${preparedLabel(id)}/`);
  if (live === "directory") {
    await rm(backup, { recursive: true, force: true, maxRetries: 3 });
    return;
  }
  const kept = `${backupLabel}, the prepared directory an interrupted card prepare left (it may hold the only copy of the card), was kept`;
  if (live !== "absent") {
    throw new CliError(
      "internal_error",
      `cannot restore ${backupLabel} to ${preparedLabel(id)}, which exists and is not a directory; ${kept}; move or remove ${preparedLabel(id)}, then run: askfolio card prepare ${id}`,
    );
  }
  output.warn(`restoring ${preparedLabel(id)}/ after an interrupted card prepare`);
  try {
    await renameWithRetry(backup, preparedDir(paths, id));
  } catch (error) {
    throw new CliError(
      "internal_error",
      `cannot restore ${backupLabel} to ${preparedLabel(id)} (${systemCode(error)}); ${kept}; fix the access to both paths, then run: askfolio card prepare ${id}`,
      { cause: error },
    );
  }
}

type Outcome = {
  readonly result: PreparedProjectResult;
  /** The line after the padded id. */
  readonly line: string;
};

class Preparer {
  readonly #input: PrepareInput;
  readonly #scan: ScanContext;
  readonly #preparedAt: string;
  /** The lock as this run leaves it: the moved pins of the projects that prepared. */
  readonly lock: LockFile;
  pinsMoved = false;
  readonly #pinNotes = new Map<string, string | null>();

  /** The re-pin note of a project this run handled, or `null`. */
  pinNote(id: string): string | null {
    return this.#pinNotes.get(id) ?? null;
  }

  constructor(input: PrepareInput) {
    this.#input = input;
    this.#preparedAt = isoSeconds(input.context.now());
    this.lock = { ...input.lock, projects: { ...input.lock.projects } };
    this.#scan = {
      config: input.config,
      env: input.context.env,
      output: input.output,
      ...(input.services.scannerRunner === undefined
        ? {}
        : { runner: input.services.scannerRunner }),
    };
  }

  async project(project: ProjectConfig): Promise<Outcome> {
    const { paths } = this.#input;
    const work = join(paths.workDir, project.id);
    try {
      return await this.#project(project);
    } catch (error) {
      const failure = asCliError(error);
      return {
        result: {
          id: project.id,
          tier: project.tier,
          status: "failed",
          dir: null,
          cardPromptVersion: CARD_PROMPT_VERSIONS[project.tier],
          fileCount: null,
          bytes: null,
          previousCard: false,
          ownerNotes: null,
          error: { code: failure.code, message: failure.message },
        },
        line: failure.code,
      };
    } finally {
      // The work directory never outlives the run (it holds a summary-only project's files).
      await rm(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  async #project(project: ProjectConfig): Promise<Outcome> {
    const { paths, config, context, output } = this.#input;
    const { id, tier } = project;
    const original = this.lock.projects[id];
    // The owner notes first: a declared file that cannot be used fails before any fetch.
    const notes = await readOwnerNotes(paths, config, project);
    const notesPath = notes?.path ?? null;

    // Step 1 of the build, then its files stage and scan, all before anything is written here.
    const { entry: pinned, note } = await pinStep(this.#input, project, original);
    this.#pinNotes.set(id, note);
    const entry = { ...pinned, tier };
    const stage = await runFilesStage({
      paths,
      config,
      project,
      lock: entry,
      git: { env: context.env, output },
    });
    printFilterCounts(stage.report, output);
    const scanned = await scanOrFail(
      paths,
      { target: id, root: stage.filesDir, files: stage.report.kept, kind: "project", notesPath },
      this.#scan,
    );
    // The notes as read above, the bytes copied below: scanned, never the file opened again.
    if (notes !== null) {
      await scanOwnerNotes(paths, id, notes, this.#scan, usedEntries(scanned));
    }

    // work/<id>/ holds files/; it becomes the prepared directory.
    const work = dirname(stage.filesDir);
    const promptBytes = await readFile(new URL(CARD_PROMPT_FILES[tier], PROMPTS_DIR));
    const prompt = parseCardPrompt(tier, promptBytes.toString("utf8"));
    if (prompt.cardPromptVersion !== CARD_PROMPT_VERSIONS[tier]) {
      throw new CliError(
        "internal_error",
        `prompts/${CARD_PROMPT_FILES[tier]} is ${prompt.cardPromptVersion}, the CLI expects ${CARD_PROMPT_VERSIONS[tier]}`,
      );
    }
    const facts = { stats: stage.stats, stack: stage.stack, committedAt: entry.committedAt };
    const prepare: PreparedCard = PreparedCardSchema.parse({
      formatVersion: 1,
      id,
      tier,
      title: project.title,
      commit: entry.commit,
      filesKey: stage.filesKey,
      filesHash: stage.filesHash,
      cardPromptVersion: prompt.cardPromptVersion,
      cardKey: computeCardKey({
        filesHash: stage.filesHash,
        project,
        ownerName: config.owner.name,
        notesSha256: notes?.sha256 ?? null,
        cardPromptVersion: prompt.cardPromptVersion,
      }),
      ownerInputsSha256: ownerInputsSha256(project, config.owner.name, notes?.sha256 ?? null),
      ownerNotesSha256: notes?.sha256 ?? null,
      cliVersion: cliVersion(),
      preparedAt: this.#preparedAt,
    } satisfies PreparedCard);
    const write = (name: string, content: string | Uint8Array) =>
      writeFileAtomic(join(work, name), content, output);
    await write(PREPARED_FILES.instructions, promptBytes);
    await write(
      PREPARED_FILES.schema,
      `${JSON.stringify(cardJsonSchemaDocument(tier), null, 2)}\n`,
    );
    await write(
      PREPARED_FILES.input,
      inputJsonText(project, config.owner.name, facts, stage.report.kept, notes !== null),
    );
    if (notes !== null) await write(PREPARED_FILES.ownerNotes, notes.bytes);

    // The card.json the previous preparation holds becomes previous-card.json; without one, the
    // previous-card.json it holds is kept.
    await realDirectory(paths.cardsDir);
    await restoreInterrupted(paths, id, output);
    const dir = preparedDir(paths, id);
    const kindOf = (name: string) => entryKind(id, join(dir, name), preparedLabel(id, name));
    const previousCard = (await kindOf(PREPARED_FILES.card)) === "file";
    const keptPrevious = !previousCard && (await kindOf(PREPARED_FILES.previousCard)) === "file";
    if (previousCard || keptPrevious) {
      const source = previousCard ? PREPARED_FILES.card : PREPARED_FILES.previousCard;
      try {
        await copyFile(join(dir, source), join(work, PREPARED_FILES.previousCard));
      } catch (error) {
        throw copyError(id, preparedLabel(id, source), error);
      }
    }
    // prepare.json last: a directory without it is not prepared.
    await write(PREPARED_FILES.prepare, `${JSON.stringify(prepare, null, 2)}\n`);
    await replaceDirectory(work, dir, preparedBackup(paths, id), output);

    if (pinned !== original) {
      this.lock.projects[id] = pinned;
      this.pinsMoved = true;
    }
    const files = `${stage.stats.fileCount} ${stage.stats.fileCount === 1 ? "file" : "files"}`;
    const withNotes = notes === null ? "" : `, owner notes ${notes.path}`;
    const moved = previousCard
      ? "; card.json moved to previous-card.json"
      : keptPrevious
        ? "; previous-card.json kept"
        : "";
    return {
      result: {
        id,
        tier,
        status: "prepared",
        dir: preparedLabel(id),
        cardPromptVersion: prompt.cardPromptVersion,
        fileCount: stage.stats.fileCount,
        bytes: stage.stats.bytes,
        previousCard,
        ownerNotes: notesPath,
      },
      line: `prepared ${preparedLabel(id)} (${prompt.cardPromptVersion}, ${files}, ${formatBytes(stage.stats.bytes)}${withNotes}${moved})`,
    };
  }
}

/**
 * Runs `card prepare` on the selected projects. Returns the result document; throws a
 * `CliError` carrying it (`result`) when a project failed, with the code of the highest-priority
 * failure (5, then 7, then 4).
 */
export async function runPrepare(input: PrepareInput): Promise<PrepareResult> {
  const { paths, config, output } = input;
  for (const dir of [paths.stateDir, paths.workDir, paths.reportsDir, paths.cardsDir]) {
    await realDirectory(dir);
  }
  const preparer = new Preparer(input);
  const width = Math.max(0, ...input.projects.map((project) => project.id.length)) + 3;
  const results: PreparedProjectResult[] = [];
  const failures: { id: string; error: CliError }[] = [];
  for (const project of input.projects) {
    const outcome = await preparer.project(project);
    results.push(outcome.result);
    const note = preparer.pinNote(project.id);
    if (note !== null) output.line(pinNoteLine(note, outcome.result.status === "prepared"));
    const mark = outcome.result.status === "prepared" ? "✔" : "✖";
    output.line(`${mark} ${project.id.padEnd(width)}${outcome.line}`);
    const error = outcome.result.error;
    if (error !== undefined) {
      failures.push({ id: project.id, error: new CliError(error.code, error.message) });
    }
  }
  if (preparer.pinsMoved) {
    await writeLockFile(
      paths,
      preparer.lock,
      config.projects.map((project) => project.id),
      output,
    );
  }
  if (results.some((result) => result.status === "prepared")) {
    output.line(
      "Next: write .askfolio/cards/<id>/card.json following its instructions.md, then run: askfolio card check <id>",
    );
  }
  const result: PrepareResult = { projects: results };
  if (failures.length > 0) {
    throw new CliError(
      mostSevere(failures).error.code,
      failures.map((failure) => `${failure.id}: ${failure.error.message}`).join("\n"),
      { result },
    );
  }
  return result;
}
