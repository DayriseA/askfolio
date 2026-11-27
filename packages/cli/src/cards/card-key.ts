// `cardKey` (docs/04-snapshot-and-manifest.md §6.6): the hash of every input of a card:
// `filesHash`, tier, title, `hints`, `card` overrides, `owner.name` and `cardPromptVersion`. A card
// is written again when the key recomputed for the project differs from `lock.json` (§6.6).
//
// The inputs are serialised as one JSON array in a fixed order and hashed with SHA-256, lowercase
// hex, like `filesKey`. Owner fields are normalised as `input.json` writes them (`inputs.ts`): an
// absent or blank `role`/`context` is `null`, an absent list is `[]`; lists keep the owner's order,
// which the card shows. Two configurations that give the same `input.json` give the same key.
// `ownerInputsSha256` of a prepared card (§6.7) hashes the same normalised owner inputs alone.
import { createHash } from "node:crypto";
import type { ProjectConfig } from "@askfolio/shared";
import { ownerText } from "./inputs.js";

type OwnerProject = Pick<ProjectConfig, "hints" | "card">;

/** The owner's inputs of a card, normalised: `hints`, `card` overrides. */
function ownerInputs(project: OwnerProject): unknown[] {
  return [
    [[...(project.hints?.languages ?? [])], [...(project.hints?.stack ?? [])]],
    [
      ownerText(project.card?.role),
      ownerText(project.card?.context),
      [...(project.card?.facts ?? [])],
      (project.card?.links ?? []).map((link) => [link.label, link.url]),
    ],
  ];
}

/** `ownerInputsSha256` of `prepare.json` (docs/04 §6.7): `hints`, `card` and `owner.name`. */
export function ownerInputsSha256(project: OwnerProject, ownerName: string): string {
  const canonical = JSON.stringify(["askfolio-owner-inputs", ...ownerInputs(project), ownerName]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export type CardKeyInput = {
  readonly filesHash: string;
  readonly project: Pick<ProjectConfig, "tier" | "title" | "hints" | "card">;
  readonly ownerName: string;
  readonly cardPromptVersion: string;
};

export function computeCardKey(input: CardKeyInput): string {
  const { project } = input;
  const canonical = JSON.stringify([
    "askfolio-card-key",
    input.filesHash,
    project.tier,
    project.title,
    ...ownerInputs(project),
    input.ownerName,
    input.cardPromptVersion,
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
