// Version constants (docs/02-architecture.md §12). The version of the system prompt, the judge
// rubric, the job-offer prompt and the eval grader prompt is the front matter of each file, read
// at run time.
import type { Tier } from "./tier.js";

/** Snapshot `formatVersion` values this release reads (docs/04 §3.3). */
export const SUPPORTED_FORMAT_VERSIONS: readonly number[] = Object.freeze([1]);

/** Card prompt version per tier, as recorded in `meta.json` `cardPromptVersion` (docs/04 §6.2). */
export const CARD_PROMPT_VERSIONS: { readonly [T in Tier]: string } = Object.freeze({
  public: "card-public@5",
  private: "card-private@5",
  "summary-only": "card-summary-only@5",
});
