// Cards (docs/04-snapshot-and-manifest.md §6): every card is written by a local agent the owner
// runs from the directory `card prepare` makes (`local/`), checked (`validate.ts`) and rendered
// into `CARD.md` (`render.ts`) by the CLI. No model writes a card (D23).
export { type CardKeyInput, computeCardKey, ownerInputsSha256 } from "./card-key.js";
export {
  type CardFacts,
  type InputFacts,
  type InputProject,
  inputFacts,
  inputProject,
  README_NAMES,
  readmePathOf,
} from "./inputs.js";
export { type CardPrompt, parseCardPrompt } from "./prompts.js";
export { renderCard } from "./render.js";
export { type CardJson, cardJsonSchemaFor } from "./schema.js";
