// The provenance line of `CARD.md` (docs/04-snapshot-and-manifest.md §6.4, D21, D23): the line
// after the title, saying who wrote the card and with which public prompt (AGENTS.md rule 13). One
// function renders it for every writer of `CARD.md` (the CLI renderer, the `--no-cards`
// placeholder, the fixture snapshot), and the snapshot validator compares a card's line with the
// one its `meta.json` gives (§3.3 rule 5).
//
// The line states only what the CLI verified: that a local agent wrote the card, following a
// public prompt; it names neither the agent nor its model, which the CLI cannot see, and never
// claims an owner review, which nothing records. Nothing variable is written: the line is constant
// for a given card (rule 10).
import type { ProjectMeta } from "./snapshot.js";

/** The fields of `meta.json` the provenance line is rendered from. */
export type CardProvenance = Pick<ProjectMeta, "cardSource" | "cardPromptVersion" | "tier">;

/** The provenance line of a card, without its line ending. */
export function cardProvenanceLine(provenance: CardProvenance): string {
  const { cardSource, cardPromptVersion, tier } = provenance;
  switch (cardSource) {
    case "local":
      return `> Card written by a local agent following the public prompt \`${cardPromptVersion}\`. Tier: ${tier}.`;
    case "none":
      return `> Card pending: write this project's card, then run askfolio build. Tier: ${tier}.`;
  }
}
