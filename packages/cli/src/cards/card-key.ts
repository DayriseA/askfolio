// `cardKey` (docs/04-snapshot-and-manifest.md §6.6): the hash of every input of a card:
// `filesHash`, tier, title, `hints`, `card` overrides, `owner.name`, `cardPromptVersion` and, last,
// the card's writer: `api:<card model id>:<CARD_API_INPUTS_VERSION>` for a card written through
// the API, `local` for a card written by a local agent (D21). A card is regenerated when the key
// recomputed for its recorded writer differs from `lock.json` (task 11, §6.6).
//
// The inputs are serialised as one JSON array in a fixed order and hashed with SHA-256, lowercase
// hex, like `filesKey`. Owner fields are normalised as the input message writes them (`inputs.ts`):
// an absent or blank `role`/`context` is `null`, an absent list is `[]`; lists keep the owner's
// order, which the card shows. Two configurations that give the same message give the same key.
// `ownerInputsSha256` of a prepared card (§6.7) hashes the same normalised owner inputs alone.
import { createHash } from "node:crypto";
import type { ProjectConfig } from "@askfolio/shared";
import { CARD_API_INPUTS_VERSION, ownerText } from "./inputs.js";

/** Who writes a card: the API writer with its model, or a local agent. */
export type CardWriter =
  | {
      readonly source: "api";
      /** `ASKFOLIO_CARD_MODEL`, default `ASKFOLIO_LLM_MODEL`. */
      readonly model: string;
      /** Default `CARD_API_INPUTS_VERSION`; another value only in tests. */
      readonly inputsVersion?: number;
    }
  | { readonly source: "local" };

/** The writer as the last input of `cardKey`: `api:<model>:<inputs version>` or `local`. */
export function cardWriterId(writer: CardWriter): string {
  return writer.source === "local"
    ? "local"
    : `api:${writer.model}:${writer.inputsVersion ?? CARD_API_INPUTS_VERSION}`;
}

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
  readonly writer: CardWriter;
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
    cardWriterId(input.writer),
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
