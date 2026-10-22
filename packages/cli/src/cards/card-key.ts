// `cardKey` (docs/04-snapshot-and-manifest.md §6.6): the hash of every input of a card:
// `filesHash`, tier, title, `hints`, `card` overrides, `owner.name`, `cardPromptVersion` and the
// card model id. A card is regenerated when it differs from `lock.json` (task 11).
//
// The inputs are serialised as one JSON array in a fixed order and hashed with SHA-256, lowercase
// hex, like `filesKey`. Owner fields are normalised as the input message writes them (`inputs.ts`):
// an absent or blank `role`/`context` is `null`, an absent list is `[]`; lists keep the owner's
// order, which the card shows. Two configurations that give the same message give the same key.
import { createHash } from "node:crypto";
import type { ProjectConfig } from "@askfolio/shared";
import { ownerText } from "./inputs.js";

export type CardKeyInput = {
  readonly filesHash: string;
  readonly project: Pick<ProjectConfig, "tier" | "title" | "hints" | "card">;
  readonly ownerName: string;
  readonly cardPromptVersion: string;
  /** `ASKFOLIO_CARD_MODEL`, default `ASKFOLIO_LLM_MODEL`. */
  readonly cardModel: string;
};

export function computeCardKey(input: CardKeyInput): string {
  const { project } = input;
  const canonical = JSON.stringify([
    "askfolio-card-key",
    input.filesHash,
    project.tier,
    project.title,
    [[...(project.hints?.languages ?? [])], [...(project.hints?.stack ?? [])]],
    [
      ownerText(project.card?.role),
      ownerText(project.card?.context),
      [...(project.card?.facts ?? [])],
      (project.card?.links ?? []).map((link) => [link.label, link.url]),
    ],
    input.ownerName,
    input.cardPromptVersion,
    input.cardModel,
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
