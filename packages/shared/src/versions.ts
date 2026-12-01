// Version constants (docs/11-roadmap.md §1.1, docs/02-architecture.md §12). The prompt files'
// front matter is authoritative at runtime; these constants mirror it, and the task that ships
// each prompt file adds a test asserting equality (S41).
import type { Tier } from "./tier.js";

/** Snapshot `formatVersion` values this release reads (docs/04 §3.3). */
export const SUPPORTED_FORMAT_VERSIONS: readonly number[] = Object.freeze([1]);

/** `packages/service/prompts/system.md` (docs/05 §1.1). */
export const SYSTEM_PROMPT_VERSION = "system-v7";

/** `packages/service/prompts/judge-rubric.md` (docs/05 §5.4). */
export const RUBRIC_VERSION = "rubric-v4";

/** `packages/service/prompts/job-offer.md` (docs/09 §4.1). */
export const JOB_OFFER_PROMPT_VERSION = "job-offer-v3";

/** `packages/cli/prompts/eval-grader.md`, the grader of `askfolio eval` (docs/07 §2.7, S03). */
export const EVAL_GRADER_PROMPT_VERSION = "eval-grader@2";

/** Card prompt version per tier, as recorded in `meta.json` `cardPromptVersion` (docs/04 §6.2). */
export const CARD_PROMPT_VERSIONS: { readonly [T in Tier]: string } = Object.freeze({
  public: "card-public@5",
  private: "card-private@5",
  "summary-only": "card-summary-only@5",
});
