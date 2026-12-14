// The question-log row of a chat turn (docs/05-agent-runtime.md §8.1, D12, docs/06 §9, AGENTS.md
// rule 9), carried by `turns.finish`. The visitor's IP appears only as its hash with the daily
// salt; the row holds the normalised question, never an answer text.
//
// `answer_chars` counts the code points of the delivered `message` text, 0 when
// no `message` was sent; `touched_private` is `true` when the private tier applied to the turn (a
// private `project:<id>` scope, or a touched private project), which is when the judge applies;
// a turn that ended before validation records the verdict `not_applied`; `at` is the end of the
// turn and `latency_ms` the time from the request's admission step to it.
import {
  codePointLength,
  type IpHash,
  type QuestionLogRow,
  QuestionLogRowSchema,
  type Scope,
  type TurnFinish,
  utcDayOf,
} from "@askfolio/shared";
import type { z } from "zod";
import { questionLogFields, type ValidationOutcome } from "../validation/index.js";

export type ChatQuestionLogInput = {
  readonly at: number;
  readonly startedAt: number;
  readonly ipHash: IpHash;
  readonly scope: Scope;
  /** The normalised visitor message. */
  readonly question: string;
  /** The delivered `message` text; `null` when no `message` was sent. */
  readonly delivered: string | null;
  readonly steps: number;
  readonly toolCalls: number;
  readonly touchedPrivate: boolean;
  /** The validation outcome; `null` when the turn ended before validation. */
  readonly outcome: ValidationOutcome | null;
  readonly finish: TurnFinish;
  readonly costUsd: number;
  readonly model: string;
  readonly systemPromptVersion: string;
  readonly rubricVersion: string;
  readonly snapshotVersion: string;
};

/** The validation fields of a question-log row whose turn ended before validation. */
export const NOT_JUDGED = Object.freeze({
  judge_verdict: "not_applied",
  judge_probability: null,
  rewrites: 0,
  precheck_flags: null,
} satisfies Partial<QuestionLogRow>);

export function chatQuestionLogRow(input: ChatQuestionLogInput): QuestionLogRow {
  return QuestionLogRowSchema.parse({
    at: input.at,
    day: utcDayOf(input.at),
    ip_hash: input.ipHash,
    kind: "chat",
    scope: input.scope,
    question: input.question,
    answer_chars: input.delivered === null ? 0 : codePointLength(input.delivered),
    steps: input.steps,
    tool_calls: input.toolCalls,
    touched_private: input.touchedPrivate,
    ...(input.outcome === null ? NOT_JUDGED : questionLogFields(input.outcome)),
    finish: input.finish,
    cost_usd: input.costUsd,
    latency_ms: Math.max(0, Math.round(input.at - input.startedAt)),
    model: input.model,
    system_prompt_version: input.systemPromptVersion,
    rubric_version: input.rubricVersion,
    snapshot_version: input.snapshotVersion,
  } satisfies z.input<typeof QuestionLogRowSchema>);
}
