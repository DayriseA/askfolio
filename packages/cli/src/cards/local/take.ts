// The card of a build (`askfolio build`, docs/04-snapshot-and-manifest.md §6.6, §6.7,
// docs/07-maintainer-cli.md §2.5): a card the build must write is taken from the prepared
// `.askfolio/cards/<id>/card.json`, and refused when it is missing (`card_missing`), not current
// (`card_stale`) or fails a check (`card_invalid`), the guardrail `limits.maxCardChars` on the
// rendered card included (D6), and the owner's limit of `card.forbiddenTerms` on the rendered card
// and the project's line of `index.md` (D6). No model writes a card (D6).
// The card is evaluated as `card check` evaluates it (`evaluatePreparedCard`), with the build's own
// `filesKey` and `filesHash`, on the build's own filtered set in `work/`, never the prepared copy
// (the matching `filesHash` shows they are equal); the build stops at the first failing stage.
// Nothing here writes a file.
//
// docs/07 §2.5: the message of a card that fails its checks names the
// count, the steps and the fields, never a message text (a URL or a scanned field could be quoted
// there), and the command that lists them all; for a project whose card is current, the prepared
// `card.json` is compared with its record as the tier's schema parses it, in canonical JSON (keys
// sorted), the form the record stores; a prepared directory without `card.json`, or a project
// never prepared, gives neither a card to take nor a note.
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSIONS,
  type LockProject,
  type ProjectConfig,
} from "@askfolio/shared";
import { CliError } from "../../errors.js";
import type { WorkspacePaths } from "../../workspace.js";
import { computeCardKey } from "../card-key.js";
import type { CardFacts } from "../inputs.js";
import { termFailure } from "../limits.js";
import type { OwnerNotes } from "../notes.js";
import { type CardJson, cardJsonSchemaFor } from "../schema.js";
import {
  evaluatePreparedCard,
  PREPARED_FILES,
  parseCardJson,
  preparedLabel,
  readCardText,
  readPreparedDir,
  stalenessOf,
} from "./prepared.js";

/** The project as the build sees it when it looks at the prepared card. */
export type LocalCardInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  readonly project: ProjectConfig;
  /** The project's lock entry after the build's pin step. */
  readonly entry: LockProject;
  /** The `filesKey` and `filesHash` of the build's files (its files stage, or the reused ones). */
  readonly filesKey: string;
  readonly filesHash: string;
  /** The owner notes of the project, read by the build (`readOwnerNotes`). */
  readonly notes: OwnerNotes | null;
};

/** JSON with every object's keys sorted: two equal cards give the same text. */
export function canonicalJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (typeof item === "object" && item !== null) {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, sorted((item as Record<string, unknown>)[key])]),
      );
    }
    return item;
  };
  return JSON.stringify(sorted(value));
}

/** What the build does with the prepared card of a project whose card is current. */
export type LocalProbe =
  /** The prepared card is current and differs from the recorded card: the card stage runs. */
  | { readonly kind: "take" }
  /** The prepared card is stale: the current card is kept, with this note (docs/07 §2.5). */
  | { readonly kind: "note"; readonly note: string }
  | { readonly kind: "none" };

/**
 * For a project that needs no card (docs/04 §6.6): whether its prepared `card.json` is current
 * and differs from `recorded`, the card of its record, so the build takes it without `--force`;
 * or a note when the prepared card is stale.
 */
export async function probeLocalCard(
  input: LocalCardInput & { readonly recorded: CardJson },
): Promise<LocalProbe> {
  // card.json first: a directory without one is neither taken nor noted, and its files/ are not
  // hashed, so a build does not hash every prepared directory.
  const read = await readPreparedDir(input.paths, input.project.id);
  if (read.kind === "missing") return { kind: "none" };
  const dir = read.kind === "incompatible" ? read.dir : read.prepared.dir;
  const text = await readCardText(dir);
  if (text === null) return { kind: "none" };
  if (read.kind === "incompatible") {
    return {
      kind: "note",
      note: `· ${input.project.id}: ${preparedLabel(input.project.id, PREPARED_FILES.prepare)} cannot be read by this version of the CLI (prepared by another version, or damaged); the current card is kept`,
    };
  }
  const detail = await stalenessOf(read.prepared, input);
  if (detail !== null) {
    return {
      kind: "note",
      note: `· ${input.project.id}: prepared card is stale (${detail}); the current card is kept`,
    };
  }
  const parsed = parseCardJson(text);
  if ("error" in parsed) return { kind: "take" };
  const card = cardJsonSchemaFor(input.project.tier).safeParse(parsed.value);
  if (!card.success) return { kind: "take" };
  return canonicalJson(card.data) === canonicalJson(input.recorded)
    ? { kind: "none" }
    : { kind: "take" };
}

export type TakenCard = {
  /** The validated card, stored in the card record. */
  readonly card: CardJson;
  /** The rendered `CARD.md`, with the local provenance line. */
  readonly markdown: string;
  /** `cardKey`, with the build's `filesHash`. */
  readonly cardKey: string;
  readonly cardPromptVersion: string;
};

/**
 * Takes the prepared card of a project whose card must be written (docs/04 §6.7): checks it
 * against the build's own filtered set (`filesDir`, `kept`) and renders it. Throws `card_missing`,
 * `card_stale` or `card_invalid` with the messages of docs/07 §2.5.
 */
export async function takeLocalCard(
  input: LocalCardInput & {
    readonly filesDir: string;
    readonly kept: readonly string[];
    readonly facts: CardFacts;
  },
): Promise<TakenCard> {
  const { project, config } = input;
  const { id, tier } = project;
  const evaluation = await evaluatePreparedCard({
    paths: input.paths,
    config,
    project,
    notes: input.notes,
    entry: input.entry,
    filesKey: input.filesKey,
    build: {
      filesHash: input.filesHash,
      filesDir: input.filesDir,
      kept: input.kept,
      facts: input.facts,
    },
  });
  if (evaluation.kind === "missing") throw new CliError("card_missing", evaluation.message);
  if (evaluation.kind === "stale") throw new CliError("card_stale", evaluation.message);
  const fixHint = `fix .askfolio/cards/${id}/card.json, then run: askfolio card check ${id}`;
  if (evaluation.kind === "json") {
    throw new CliError("card_invalid", `${evaluation.message}; ${fixHint}`);
  }
  const { errors, card } = evaluation;
  if (errors.length > 0 || card === null) {
    const count = errors.length;
    const where = errors
      .slice(0, 5)
      .map((error) => `${error.step} ${error.field ?? ""}`.trim())
      .join(", ");
    const more = count > 5 ? `, and ${count - 5} more` : "";
    throw new CliError(
      "card_invalid",
      `card.json failed ${count} ${count === 1 ? "check" : "checks"} (${where}${more}); ${fixHint}`,
    );
  }
  if (card.tooLarge !== null) {
    throw new CliError("card_invalid", `${card.tooLarge}, then run: askfolio card check ${id}`);
  }
  // The owner's limit (D6): checked before anything is written, so no file of the build holds a
  // term; the message names the term's key and where it is, never the term.
  if (card.terms.length > 0) throw new CliError("card_invalid", termFailure(id, card.terms));
  const cardPromptVersion = CARD_PROMPT_VERSIONS[tier];
  return {
    card: card.json,
    markdown: card.markdown,
    cardKey: computeCardKey({
      filesHash: input.filesHash,
      project,
      ownerName: config.owner.name,
      notesSha256: input.notes?.sha256 ?? null,
      cardPromptVersion,
    }),
    cardPromptVersion,
  };
}
