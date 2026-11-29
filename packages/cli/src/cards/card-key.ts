// `cardKey` (docs/04-snapshot-and-manifest.md §6.6): the hash of every input of a card:
// `filesHash`, tier, title, `hints`, `card` overrides (the owner's limit of D25, `restrictions`,
// `forbiddenTerms` and `forbiddenPatterns`, included), the owner notes, `owner.name` and
// `cardPromptVersion`. A card is written again when the key recomputed for the project differs from `lock.json` (§6.6).
//
// The inputs are serialised as one JSON array in a fixed order and hashed with SHA-256, lowercase
// hex, like `filesKey`. Owner fields are normalised as `input.json` writes them (`inputs.ts`): an
// absent or blank `role`/`context` is `null`, an absent list is `[]`; lists keep the owner's order,
// which the card shows. The owner notes count by the SHA-256 of their content (`null` without
// notes), not by their path (D24, S101 (c)). Two configurations that give the same `input.json`
// and notes give the same key. `ownerInputsSha256` of a prepared card (§6.7) hashes the same
// normalised owner inputs alone.
import { createHash } from "node:crypto";
import type { ProjectConfig } from "@askfolio/shared";
import { ownerText } from "./inputs.js";

type OwnerProject = Pick<ProjectConfig, "hints" | "card">;

/**
 * The owner's limit of D25 (`restrictions`, `forbiddenTerms`, `forbiddenPatterns`) as inputs of
 * the key: the three lists when any holds an entry, nothing otherwise, so the key and
 * `ownerInputsSha256` of a project that declares none (or only empty lists) are those of the CLI
 * before task 53, and a card prepared by it is stale for its prompt version alone.
 */
function ownerLimit(project: OwnerProject): unknown[] {
  const restrictions = project.card?.restrictions ?? [];
  const forbiddenTerms = project.card?.forbiddenTerms ?? [];
  const forbiddenPatterns = project.card?.forbiddenPatterns ?? [];
  if (restrictions.length + forbiddenTerms.length + forbiddenPatterns.length === 0) return [];
  return [[...restrictions], [...forbiddenTerms], [...forbiddenPatterns]];
}

/** The owner's inputs of a card, normalised: `hints`, `card` overrides, the notes' SHA-256. */
function ownerInputs(project: OwnerProject, notesSha256: string | null): unknown[] {
  return [
    [[...(project.hints?.languages ?? [])], [...(project.hints?.stack ?? [])]],
    [
      ownerText(project.card?.role),
      ownerText(project.card?.context),
      [...(project.card?.facts ?? [])],
      (project.card?.links ?? []).map((link) => [link.label, link.url]),
      ...ownerLimit(project),
    ],
    notesSha256,
  ];
}

/**
 * `ownerInputsSha256` of `prepare.json` (docs/04 §6.7): `hints`, `card`, the notes' SHA-256 and
 * `owner.name`.
 */
export function ownerInputsSha256(
  project: OwnerProject,
  ownerName: string,
  notesSha256: string | null,
): string {
  const canonical = JSON.stringify([
    "askfolio-owner-inputs",
    ...ownerInputs(project, notesSha256),
    ownerName,
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export type CardKeyInput = {
  readonly filesHash: string;
  readonly project: Pick<ProjectConfig, "tier" | "title" | "hints" | "card">;
  readonly ownerName: string;
  /** SHA-256 of the owner notes (`OwnerNotes.sha256`), `null` when the project has none. */
  readonly notesSha256: string | null;
  readonly cardPromptVersion: string;
};

export function computeCardKey(input: CardKeyInput): string {
  const { project } = input;
  const canonical = JSON.stringify([
    "askfolio-card-key",
    input.filesHash,
    project.tier,
    project.title,
    ...ownerInputs(project, input.notesSha256),
    input.ownerName,
    input.cardPromptVersion,
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
