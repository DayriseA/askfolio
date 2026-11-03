// The local card of a build (`askfolio build --cards local`, docs/04-snapshot-and-manifest.md §6.6,
// §6.7, docs/07-maintainer-cli.md §2.5): a card the build must write is taken from the prepared
// `.askfolio/cards/<id>/card.json`, and refused when it is missing (`card_missing`), not current
// (`card_stale`) or fails a check (`card_invalid`); the build never falls back to the API (D21).
// The rules are those of `card check`, reused, not re-implemented: `readPrepared`,
// `preparedStaleness` with the build's own `filesKey` and `filesHash`, `parseCardJson`, and
// `checkLocalCard` in the local writer's context (`input.json` and every filtered file for the
// number check, no collapsed tree), but on the build's own filtered set in `work/`, never the
// prepared copy (the matching `filesHash` shows they are equal). Nothing here writes a file.
//
// Decisions (this module, docs/07 §2.5): the message of a card that fails its checks names the
// count, the steps and the fields, never a message text (a URL or a scanned field could be quoted
// there), and the command that lists them all; for a project whose card is current, the prepared
// `card.json` is compared with its record as the tier's schema parses it, in canonical JSON (keys
// sorted), the form the record stores; a prepared directory without `card.json`, or a project
// never prepared, gives neither a card to take nor a note.
import {
  type AskfolioConfig,
  CARD_PROMPT_VERSIONS,
  LOCAL_AGENT_CARD_MODEL,
  type LockProject,
  type ProjectConfig,
} from "@askfolio/shared";
import { CliError } from "../../errors.js";
import type { WorkspacePaths } from "../../workspace.js";
import { computeCardKey } from "../card-key.js";
import type { CardFacts } from "../inputs.js";
import { renderCard } from "../render.js";
import { type CardJson, cardJsonSchemaFor } from "../schema.js";
import { checkLocalCard, localValidationContext } from "./checks.js";
import {
  inputJsonText,
  noCardMessage,
  notPreparedMessage,
  type Prepared,
  parseCardJson,
  preparedFilesHash,
  preparedStaleness,
  readCardText,
  readPrepared,
  staleMessage,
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
};

type Current =
  | { readonly kind: "current"; readonly prepared: Prepared }
  | { readonly kind: "unprepared" }
  | { readonly kind: "stale"; readonly prepared: Prepared; readonly detail: string };

/** Whether `prepared` is current for the build (docs/04 §6.7); hashes its `files/`. */
async function staleness(input: LocalCardInput, prepared: Prepared): Promise<Current> {
  const detail = preparedStaleness({
    prepare: prepared.prepare,
    project: input.project,
    config: input.config,
    entry: input.entry,
    filesKey: input.filesKey,
    filesTreeHash: await preparedFilesHash(prepared.dir),
    filesHash: input.filesHash,
  });
  return detail === null ? { kind: "current", prepared } : { kind: "stale", prepared, detail };
}

/** The prepared directory of the project when it is current for the build (docs/04 §6.7). */
async function currentPrepared(input: LocalCardInput): Promise<Current> {
  const prepared = await readPrepared(input.paths, input.project.id);
  return prepared === null ? { kind: "unprepared" } : staleness(input, prepared);
}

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
  const prepared = await readPrepared(input.paths, input.project.id);
  if (prepared === null) return { kind: "none" };
  const text = await readCardText(prepared.dir);
  if (text === null) return { kind: "none" };
  const current = await staleness(input, prepared);
  if (current.kind === "stale") {
    return {
      kind: "note",
      note: `· ${input.project.id}: prepared card is stale (${current.detail}); the current card is kept`,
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
  /** `cardKey` for the writer `local`, with the build's `filesHash`. */
  readonly cardKey: string;
  readonly cardPromptVersion: string;
  readonly cardModel: typeof LOCAL_AGENT_CARD_MODEL;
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
  const current = await currentPrepared(input);
  if (current.kind === "unprepared") throw new CliError("card_missing", notPreparedMessage(id));
  if (current.kind === "stale") {
    throw new CliError("card_stale", staleMessage(id, current.detail));
  }
  const text = await readCardText(current.prepared.dir);
  if (text === null) throw new CliError("card_missing", noCardMessage(id));
  const parsed = parseCardJson(text);
  const fixHint = `fix .askfolio/cards/${id}/card.json, then run: askfolio card check ${id}`;
  if ("error" in parsed) throw new CliError("card_invalid", `${parsed.error}; ${fixHint}`);
  if (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
    throw new CliError("card_invalid", `card.json is not a JSON object; ${fixHint}`);
  }

  const checked = checkLocalCard(
    id,
    parsed.value,
    await localValidationContext({
      project,
      config,
      filesDir: input.filesDir,
      paths: input.kept,
      inputText: inputJsonText(project, config.owner.name, input.facts, input.kept),
      facts: input.facts,
    }),
  );
  if (checked.errors.length > 0 || checked.card === null) {
    const count = checked.errors.length;
    const where = checked.errors
      .slice(0, 5)
      .map((error) => `${error.step} ${error.field ?? ""}`.trim())
      .join(", ");
    const more = count > 5 ? `, and ${count - 5} more` : "";
    throw new CliError(
      "card_invalid",
      `card.json failed ${count} ${count === 1 ? "check" : "checks"} (${where}${more}); ${fixHint}`,
    );
  }
  const cardPromptVersion = CARD_PROMPT_VERSIONS[tier];
  const markdown = renderCard({
    card: checked.card,
    project,
    facts: input.facts,
    cardPromptVersion,
    cardSource: "local",
    cardModel: LOCAL_AGENT_CARD_MODEL,
  });
  return {
    card: checked.card,
    markdown,
    cardKey: computeCardKey({
      filesHash: input.filesHash,
      project,
      ownerName: config.owner.name,
      cardPromptVersion,
      writer: { source: "local" },
    }),
    cardPromptVersion,
    cardModel: LOCAL_AGENT_CARD_MODEL,
  };
}
