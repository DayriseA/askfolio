// The `question_log` fields in the order of the table in `convex/schema.ts` (docs/05 §8.1, S50):
// the columns of `askfolio log export` (docs/07 §2.8, task 13), without `_id` and
// `_creationTime`. test/convex/schema.test.ts keeps it equal to the schema.
import type { QuestionLogRow } from "@askfolio/shared";

export const QUESTION_LOG_COLUMNS: readonly (keyof QuestionLogRow)[] = Object.freeze([
  "at",
  "day",
  "ip_hash",
  "kind",
  "scope",
  "question",
  "answer_chars",
  "steps",
  "tool_calls",
  "touched_private",
  "judge_verdict",
  "judge_probability",
  "rewrites",
  "precheck_flags",
  "finish",
  "cost_usd",
  "latency_ms",
  "model",
  "system_prompt_version",
  "rubric_version",
  "snapshot_version",
  "job_offer_prompt_version",
]);
