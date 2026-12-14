// The prepared directory of a card written by a local agent (docs/04-snapshot-and-manifest.md
// §6.7): its layout under `.askfolio/cards/<id>/`, `prepare.json` and `input.json`, the
// staleness of a prepared card against the project now, the messages of `card_missing` and
// `card_stale` (docs/07-maintainer-cli.md §2.5, §2.10), and the evaluation of a prepared card.
// `card prepare` writes the directory; `card check` and `build` evaluate its card
// (`evaluatePreparedCard`), each reporting the outcome its own way.
//
// docs/04 §6.7 and docs/07 §2.9, §2.10:
// - a prepared directory whose `prepare.json` or `input.json` is missing, or whose `input.json` does
//   not parse, is not prepared (`card_missing`, run `card prepare`), like a missing directory; a
//   `prepare.json` that exists and does not parse or fails the current schema cannot be read by
//   this version of the CLI, whether another version wrote it or it was damaged, which the CLI
//   does not tell apart: the card is stale (`card_stale`, `incompatibleMessage`);
// - the first changed input is looked for in the order of §6.7: the pin (ref, source, commit), the
//   tier, the filters or limits, the title, the owner notes, the other owner inputs, the card
//   prompt, then `files/` and `owner-notes.md`; a `files/` holding anything but directories and
//   regular files counts as modified, and so does an `owner-notes.md` whose SHA-256 is not the
//   `ownerNotesSha256` of `prepare.json`;
// - the `cardKey` of the check uses the tree hash of the prepared `files/`, never the
//   `filesHash` of `lock.json` (which describes the last build, possibly of another commit or of
//   an older CLI's filters); the build passes the `filesHash` of its own files stage instead.
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSION_PATTERN,
  CARD_PROMPT_VERSIONS,
  COMMIT_HASH_PATTERN,
  DeclaredProjectIdSchema,
  type LockProject,
  type ProjectConfig,
  ProjectMetaSchema,
  Sha256Schema,
  TierSchema,
} from "@askfolio/shared";
import { treeHash, walk } from "@askfolio/shared/node";
import { z } from "zod";
import { readRegularFile } from "../../file-system.js";
import { sameSource, shortCommit } from "../../pin.js";
import { STATE_DIR, type WorkspacePaths } from "../../workspace.js";
import { computeCardKey, ownerInputsSha256 } from "../card-key.js";
import { type CardFacts, inputFacts, inputProject, readmePathOf } from "../inputs.js";
import { cardTermFindings, type TermFinding } from "../limits.js";
import { OWNER_NOTES_FILE, type OwnerNotes } from "../notes.js";
import { type CardSize, cardSize, cardTooLarge, renderCard } from "../render.js";
import type { CardJson } from "../schema.js";
import {
  type CheckError,
  type CheckWarning,
  checkCard,
  filteredPaths,
  localValidationContext,
} from "../validate.js";

/** The files of a prepared directory (docs/04 §6.7). */
export const PREPARED_FILES = Object.freeze({
  instructions: "instructions.md",
  schema: "card.schema.json",
  input: "input.json",
  files: "files",
  ownerNotes: OWNER_NOTES_FILE,
  prepare: "prepare.json",
  previousCard: "previous-card.json",
  card: "card.json",
  check: "check.json",
  preview: "CARD.preview.md",
});

/** `.askfolio/cards/<id>/`. The id follows the scope grammar, so the path stays in `cards/`. */
export function preparedDir(paths: WorkspacePaths, id: string): string {
  return join(paths.cardsDir, id);
}

/** Where `card prepare` moves a prepared directory while it replaces it. */
export function preparedBackup(paths: WorkspacePaths, id: string): string {
  return join(paths.cardsDir, `${id}.previous`);
}

/** A prepared directory or one of its files, relative to the workspace, as printed. */
export function preparedLabel(id: string, file?: string): string {
  return `${STATE_DIR}/cards/${id}${file === undefined ? "" : `/${file}`}`;
}

/** `prepare.json` (docs/04 §6.7, `PreparedCard`). */
export const PreparedCardSchema = z.strictObject({
  formatVersion: z.literal(1),
  id: DeclaredProjectIdSchema,
  tier: TierSchema,
  title: z.string().min(1),
  commit: z.string().regex(COMMIT_HASH_PATTERN),
  filesKey: Sha256Schema,
  filesHash: Sha256Schema,
  cardPromptVersion: z.string().regex(CARD_PROMPT_VERSION_PATTERN),
  cardKey: Sha256Schema,
  ownerInputsSha256: Sha256Schema,
  ownerNotesSha256: Sha256Schema.nullable(),
  cliVersion: z.string().min(1),
  preparedAt: z.iso.datetime(),
});
export type PreparedCard = z.infer<typeof PreparedCardSchema>;

/** `input.json`: what `card check` reads back from it (the facts); the rest is for the agent. */
const InputJsonSchema = z.object({
  project: z.object({}).loose(),
  facts: z.strictObject({
    stats: ProjectMetaSchema.shape.stats,
    stack: ProjectMetaSchema.shape.stack,
    committedAt: z.iso.datetime(),
  }),
  tree: z.array(z.string()),
  readme: z.string().nullable(),
});

export type Prepared = {
  readonly dir: string;
  readonly prepare: PreparedCard;
  /** The computed facts written to `input.json` by `card prepare`. */
  readonly facts: CardFacts;
};

/**
 * The text of `input.json` (docs/04 §6.1): `project` and `facts`, every filtered path in byte
 * order, the README's path, and `ownerNotes`, the name of the prepared notes or `null`; two-space
 * indent and a final newline. `card prepare` writes it; `build` computes it from its own files
 * stage for the number check, so it checks against what the agent received.
 */
export function inputJsonText(
  project: ProjectConfig,
  ownerName: string,
  facts: CardFacts,
  kept: readonly string[],
  hasNotes: boolean,
): string {
  const inputJson = {
    project: inputProject(project, ownerName),
    facts: inputFacts(facts),
    tree: [...kept],
    readme: readmePathOf(kept),
    ownerNotes: hasNotes ? OWNER_NOTES_FILE : null,
  };
  return `${JSON.stringify(inputJson, null, 2)}\n`;
}

/** The text of the prepared `card.json` of `dir`, or `null` when there is no such regular file. */
export function readCardText(dir: string): Promise<string | null> {
  return readRegularFile(join(dir, PREPARED_FILES.card));
}

async function readJson(path: string): Promise<{ text: string; value: unknown } | null> {
  const text = await readRegularFile(path);
  if (text === null) return null;
  try {
    return { text, value: JSON.parse(text) };
  } catch {
    return null;
  }
}

/**
 * What `.askfolio/cards/<id>/` holds: a complete preparation; nothing usable (`missing`: no
 * directory, no `prepare.json`, or an `input.json` that is missing or does not parse); or a
 * `prepare.json` that exists and does not parse or match the current schema (`incompatible`:
 * prepared by another version of the CLI, or damaged, docs/04 §6.7), which is stale, not missing.
 */
export type PreparedRead =
  | { readonly kind: "prepared"; readonly prepared: Prepared }
  | { readonly kind: "missing" }
  | { readonly kind: "incompatible"; readonly dir: string };

/** Reads the prepared directory of `id` (`PreparedRead`). */
export async function readPreparedDir(paths: WorkspacePaths, id: string): Promise<PreparedRead> {
  const dir = preparedDir(paths, id);
  try {
    if (!(await lstat(dir)).isDirectory()) return { kind: "missing" };
  } catch {
    return { kind: "missing" };
  }
  const prepareFile = join(dir, PREPARED_FILES.prepare);
  try {
    if (!(await lstat(prepareFile)).isFile()) return { kind: "missing" };
  } catch {
    return { kind: "missing" };
  }
  const prepare = await readJson(prepareFile);
  const parsedPrepare = prepare === null ? null : PreparedCardSchema.safeParse(prepare.value);
  if (parsedPrepare === null || !parsedPrepare.success) return { kind: "incompatible", dir };
  const input = await readJson(join(dir, PREPARED_FILES.input));
  const parsedInput = input === null ? null : InputJsonSchema.safeParse(input.value);
  if (parsedInput === null || !parsedInput.success || parsedPrepare.data.id !== id) {
    return { kind: "missing" };
  }
  return {
    kind: "prepared",
    prepared: { dir, prepare: parsedPrepare.data, facts: parsedInput.data.facts },
  };
}

/**
 * The tree hash of a prepared `files/`, or `null` when it holds anything but directories and
 * regular files (a link, a device): such a directory counts as modified.
 */
export async function preparedFilesHash(dir: string): Promise<string | null> {
  const files = join(dir, PREPARED_FILES.files);
  try {
    if (!(await lstat(files)).isDirectory()) return null;
    const entries = await walk(files);
    if (entries.some((entry) => entry.kind !== "file" && entry.kind !== "directory")) return null;
    return await treeHash(files);
  } catch {
    return null;
  }
}

/** A value no SHA-256 equals: the prepared notes are not a regular file. */
const NOT_A_FILE = "not a regular file";

/**
 * The SHA-256 of the prepared `owner-notes.md`, `null` when there is none; a value no hash equals
 * when it is not a regular file (it counts as modified).
 */
export async function preparedNotesHash(dir: string): Promise<string | null> {
  const path = join(dir, PREPARED_FILES.ownerNotes);
  try {
    if (!(await lstat(path)).isFile()) return NOT_A_FILE;
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return NOT_A_FILE;
  }
}

export type StalenessInput = {
  readonly prepare: PreparedCard;
  readonly project: ProjectConfig;
  readonly config: AskfolioConfig;
  /** The owner notes of the project now (`readOwnerNotes`). */
  readonly notes: OwnerNotes | null;
  /** `preparedNotesHash` of the prepared directory. */
  readonly preparedNotesSha256: string | null;
  /** The project's entry of `lock.json`, if any. */
  readonly entry: LockProject | undefined;
  /** The `filesKey` of the project now (`filesKeyOf` with the pinned commit). */
  readonly filesKey: string | null;
  /** `preparedFilesHash` of the prepared directory. */
  readonly filesTreeHash: string | null;
  /**
   * The `filesHash` the card's key is computed with; default `filesTreeHash`. The build passes
   * the one of its own files stage.
   */
  readonly filesHash?: string;
};

/**
 * Why a prepared card is not current (docs/04 §6.7), naming the first input that changed, or
 * `null` when it is current.
 */
export function preparedStaleness(input: StalenessInput): string | null {
  const { prepare, project, config, entry } = input;
  const ref = project.ref ?? config.defaults.ref;
  const prepared = shortCommit(prepare.commit);
  if (entry === undefined) return `commit ${prepared} → not pinned in lock.json`;
  if (!sameSource(entry, project)) return "source changed in askfolio.yaml";
  if (entry.ref !== ref) return `ref ${entry.ref} → ${ref} in askfolio.yaml`;
  if (entry.commit !== prepare.commit) return `commit ${prepared} → ${shortCommit(entry.commit)}`;
  if (prepare.tier !== project.tier) return `tier ${prepare.tier} → ${project.tier}`;
  if (input.filesKey === null || prepare.filesKey !== input.filesKey) {
    return "filters or limits changed";
  }
  if (prepare.title !== project.title) return "title changed";
  const notesSha256 = input.notes?.sha256 ?? null;
  if (prepare.ownerNotesSha256 !== notesSha256) {
    if (input.notes === null) return "owner notes removed from askfolio.yaml";
    return prepare.ownerNotesSha256 === null
      ? `owner notes ${input.notes.path} added`
      : `owner notes ${input.notes.path} changed`;
  }
  if (prepare.ownerInputsSha256 !== ownerInputsSha256(project, config.owner.name, notesSha256)) {
    return "hints, card overrides or owner name changed";
  }
  const cardPromptVersion = CARD_PROMPT_VERSIONS[project.tier];
  if (prepare.cardPromptVersion !== cardPromptVersion) {
    return `card prompt ${prepare.cardPromptVersion} → ${cardPromptVersion}`;
  }
  if (input.filesTreeHash === null || input.filesTreeHash !== prepare.filesHash) {
    return "files/ was modified";
  }
  if (input.preparedNotesSha256 !== prepare.ownerNotesSha256) {
    return `${PREPARED_FILES.ownerNotes} was modified`;
  }
  const cardKey = computeCardKey({
    filesHash: input.filesHash ?? input.filesTreeHash,
    project,
    ownerName: config.owner.name,
    notesSha256,
    cardPromptVersion,
  });
  if (cardKey !== prepare.cardKey) return "the filtered files changed";
  return null;
}

/**
 * Why `prepared` is not current for the project now (`preparedStaleness`), its `files/` and
 * `owner-notes.md` hashed; `null` when it is current.
 */
export async function stalenessOf(
  prepared: Prepared,
  now: Omit<StalenessInput, "prepare" | "preparedNotesSha256" | "filesTreeHash">,
): Promise<string | null> {
  return preparedStaleness({
    ...now,
    prepare: prepared.prepare,
    preparedNotesSha256: await preparedNotesHash(prepared.dir),
    filesTreeHash: await preparedFilesHash(prepared.dir),
  });
}

/** The files of a build the prepared card is checked against (docs/04 §6.7). */
export type BuildFiles = {
  /** The `filesHash` of the build's files stage, which the card's key is computed with. */
  readonly filesHash: string;
  /** The build's own filtered set in `work/`: `kept`, its POSIX paths, under `filesDir`. */
  readonly filesDir: string;
  readonly kept: readonly string[];
  readonly facts: CardFacts;
};

/** What the evaluation of a prepared card found (`evaluatePreparedCard`). */
export type PreparedEvaluation =
  /** Never prepared (`dir` is `null`), or prepared without `card.json`: `card_missing`. */
  | { readonly kind: "missing"; readonly message: string; readonly dir: string | null }
  /** A `prepare.json` this CLI cannot read, or an input that changed: `card_stale`. */
  | { readonly kind: "stale"; readonly message: string; readonly dir: string }
  /** A `card.json` that is not JSON, or not a JSON object. */
  | { readonly kind: "json"; readonly message: string; readonly dir: string }
  | {
      readonly kind: "checked";
      readonly dir: string;
      /** Every error of the checks (`checkCard`), in step order. */
      readonly errors: readonly CheckError[];
      readonly warnings: readonly CheckWarning[];
      /** The card once it passes the schema, rendered as the build renders it; else `null`. */
      readonly card: {
        readonly json: CardJson;
        readonly markdown: string;
        readonly size: CardSize;
        /** The message of a rendered card over `limits.maxCardChars`, `null` when within it. */
        readonly tooLarge: string | null;
        /** What `cardTermFindings` finds in the card: the owner's forbidden terms and patterns. */
        readonly terms: readonly TermFinding[];
      } | null;
    };

/**
 * Evaluates the prepared card of a project (docs/04 §6.3, §6.7), in this order: the prepared
 * directory, its staleness, `card.json` read and parsed as a JSON object, the checks
 * (`checkCard`), and, for a card that passes the schema, its rendering, its size and the
 * owner's limit. The checks run on `build`, the build's own files, or, when `null`, on the
 * prepared `files/` with the facts of `input.json`; the number check reads `input.json` as
 * `card prepare` writes it, computed from that set, so an edit of the file on disk cannot add
 * numbers the build would not accept. Nothing here writes a file.
 */
export async function evaluatePreparedCard(input: {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  readonly project: ProjectConfig;
  readonly notes: OwnerNotes | null;
  /** The project's entry of `lock.json`, if any. */
  readonly entry: LockProject | undefined;
  /** The `filesKey` of the project now, `null` when it is not pinned. */
  readonly filesKey: string | null;
  readonly build: BuildFiles | null;
}): Promise<PreparedEvaluation> {
  const { paths, config, project, notes, build } = input;
  const { id } = project;
  const read = await readPreparedDir(paths, id);
  if (read.kind === "missing")
    return { kind: "missing", message: notPreparedMessage(id), dir: null };
  if (read.kind === "incompatible") {
    return { kind: "stale", message: incompatibleMessage(id), dir: read.dir };
  }
  const { prepared } = read;
  const { dir } = prepared;
  const detail = await stalenessOf(prepared, {
    project,
    config,
    notes,
    entry: input.entry,
    filesKey: input.filesKey,
    ...(build === null ? {} : { filesHash: build.filesHash }),
  });
  if (detail !== null) return { kind: "stale", message: staleMessage(id, detail), dir };

  const text = await readCardText(dir);
  if (text === null) return { kind: "missing", message: noCardMessage(id), dir };
  const parsed = parseCardJson(text);
  if ("error" in parsed) return { kind: "json", message: parsed.error, dir };
  if (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
    return { kind: "json", message: "card.json is not a JSON object", dir };
  }

  const filesDir = build?.filesDir ?? join(dir, PREPARED_FILES.files);
  const kept = build?.kept ?? (await filteredPaths(filesDir));
  const facts = build?.facts ?? prepared.facts;
  const checked = checkCard(
    parsed.value,
    await localValidationContext({
      project,
      config,
      filesDir,
      paths: kept,
      inputText: inputJsonText(project, config.owner.name, facts, kept, notes !== null),
      notesText: notes?.text ?? null,
      facts,
    }),
  );
  const { errors, warnings } = checked;
  if (checked.card === null) return { kind: "checked", dir, errors, warnings, card: null };
  const cardPromptVersion = CARD_PROMPT_VERSIONS[project.tier];
  const markdown = renderCard({ card: checked.card, project, facts, cardPromptVersion });
  const size = cardSize(markdown);
  return {
    kind: "checked",
    dir,
    errors,
    warnings,
    card: {
      json: checked.card,
      markdown,
      size,
      tooLarge: cardTooLarge(size, config.defaults.limits.maxCardChars),
      terms: cardTermFindings(project, markdown, facts, checked.card),
    },
  };
}

/** The message of a project that was never prepared (docs/07 §2.5). */
export function notPreparedMessage(id: string): string {
  return `${id} is not prepared; run: askfolio card prepare ${id}`;
}

/** The message of a prepared directory without `card.json` (docs/07 §2.5). */
export function noCardMessage(id: string): string {
  return `no card at ${preparedLabel(id, PREPARED_FILES.card)}; write it following ${preparedLabel(id, PREPARED_FILES.instructions)}, then run: askfolio card check ${id}`;
}

/**
 * The message of a prepared directory whose `prepare.json` this CLI cannot read (docs/04 §6.7):
 * written by another version, or damaged. One message for both, since a damaged file of this
 * version and an older layout cannot be told apart reliably.
 */
export function incompatibleMessage(id: string): string {
  return `${preparedLabel(id, PREPARED_FILES.prepare)} cannot be read by this version of the CLI (prepared by another version, or damaged); run: askfolio card prepare ${id}, update card.json (the previous one is ${PREPARED_FILES.previousCard}), then askfolio card check ${id}`;
}

/** The message of a stale prepared card (docs/07 §2.5). */
export function staleMessage(id: string, detail: string): string {
  return `the project changed since askfolio card prepare (${detail}); run: askfolio card prepare ${id}, update card.json (the previous one is ${PREPARED_FILES.previousCard}), then askfolio card check ${id}`;
}

/**
 * The text of a JSON file the agent wrote (`card.json`, the `verdicts.json` of an evaluation) as a
 * value, a UTF-8 byte order mark ignored; an error naming the position when it is not JSON. The
 * message never quotes the text, which may hold a secret.
 */
export function parseJsonText(text: string, name: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text) };
  } catch (error) {
    const message = (error as Error).message;
    const lineColumn = /\(line (\d+) column (\d+)\)/.exec(message);
    const position = /at position (\d+)/.exec(message);
    const where =
      lineColumn !== null
        ? ` (line ${lineColumn[1]}, column ${lineColumn[2]})`
        : position !== null
          ? ` (at character ${position[1]})`
          : /end of JSON input/.test(message)
            ? " (it ends too early)"
            : "";
    return { error: `${name} is not valid JSON${where}` };
  }
}

/** `parseJsonText` of `card.json`. */
export function parseCardJson(text: string): { value: unknown } | { error: string } {
  return parseJsonText(text, "card.json");
}
