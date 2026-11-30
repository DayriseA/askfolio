// Judging a candidate per paragraph (docs/05-agent-runtime.md §5.3, S81 (m)). The judge scores
// the whole candidate and, on its own, each blank-line-separated paragraph; the candidate is
// rejected when any score reaches the threshold. A note that addresses the review steers the
// judge only when it shares the call with the code: judged alone, a paragraph of code scores as
// code whatever the other paragraphs say (the task 19 review measured 1.00 for the code paragraph
// of answers whose whole scored 0.01 and 0.31).
//
// - Calls run concurrently, at most `JUDGE_PARAGRAPH_CONCURRENCY` at once, the whole first. The
//   first rejection or failure stops the calls still waiting and aborts those in flight.
// - At most `JUDGE_MAX_PARAGRAPHS` paragraphs: a candidate with more fails without any call
//   (`too_long`), so it is rewritten shorter or refused; paragraphs are never merged to fit.
// - Fail closed: any call that fails, other than one this module aborted after a rejection or a
//   failure, fails the candidate.
// - Every call that sent a request returns its cost record, aborted ones included (rule 12).
import { JUDGE_MAX_PARAGRAPHS, JUDGE_PARAGRAPH_CONCURRENCY } from "@askfolio/shared";
import type { JudgeCall, JudgeClient, JudgeFailureClass, JudgeResult } from "./judge-client.js";

const BLANK_LINE = /\n[ \t]*\n/;

/** The paragraphs of a candidate: blank-line-separated, trimmed, non-empty, in order. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(BLANK_LINE)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

/** A text judged for a candidate: the whole (`paragraph: null`) or one paragraph. */
export type JudgedUnit = {
  readonly text: string;
  /** The paragraph's index in `paragraphsOf(candidate)` (its first occurrence); `null` for the whole. */
  readonly paragraph: number | null;
};

/**
 * The texts judged for a candidate with what each one is: the whole, then each distinct
 * paragraph that differs from it; `null` when the candidate has more than `maxParagraphs`
 * paragraphs.
 */
export function judgedUnits(
  candidate: string,
  maxParagraphs: number = JUDGE_MAX_PARAGRAPHS,
): JudgedUnit[] | null {
  const paragraphs = paragraphsOf(candidate);
  if (paragraphs.length > maxParagraphs) return null;
  const units: JudgedUnit[] = [{ text: candidate, paragraph: null }];
  const seen = new Set<string>([candidate.trim()]);
  paragraphs.forEach((paragraph, index) => {
    if (seen.has(paragraph)) return;
    seen.add(paragraph);
    units.push({ text: paragraph, paragraph: index });
  });
  return units;
}

/**
 * The texts judged for a candidate: the whole, then each distinct paragraph that differs from
 * it; `null` when the candidate has more than `maxParagraphs` paragraphs.
 */
export function judgedTexts(
  candidate: string,
  maxParagraphs: number = JUDGE_MAX_PARAGRAPHS,
): string[] | null {
  return judgedUnits(candidate, maxParagraphs)?.map((unit) => unit.text) ?? null;
}

export type JudgedCall = { readonly at: number; readonly call: JudgeCall };

/** The judged text whose probability rejected a candidate (the highest one, the first on a tie). */
export type RejectedUnit = JudgedUnit & { readonly probability: number };

/** A paragraph judged on its own whose probability reached the threshold (task 59). */
export type RejectedParagraph = RejectedUnit & { readonly paragraph: number };

export type CandidateJudgement =
  | {
      readonly kind: "pass";
      /** The highest probability returned. */
      readonly probability: number;
      readonly calls: readonly JudgedCall[];
    }
  | {
      readonly kind: "reject";
      /** The highest probability returned. */
      readonly probability: number;
      readonly calls: readonly JudgedCall[];
      /** What was rejected: kept in memory for the development log of task 58 only. */
      readonly rejected: RejectedUnit;
      /**
       * Every paragraph judged on its own whose returned probability reached the threshold, in
       * the order of the candidate (task 59): the calls that returned before the rejection stopped
       * the others, so not every paragraph at fault. Empty when only the whole reached it. Kept in
       * memory for the rewrite instruction (`rewrite.ts`) only.
       */
      readonly paragraphsAtThreshold: readonly RejectedParagraph[];
    }
  | { readonly kind: "too_long"; readonly probability: null; readonly calls: readonly [] }
  | {
      readonly kind: "fail";
      readonly failure: JudgeFailureClass;
      readonly status?: number;
      /** The highest probability returned before the failure, if any. */
      readonly probability: number | null;
      readonly calls: readonly JudgedCall[];
    };

export type JudgeCandidateOptions = {
  readonly threshold: number;
  readonly signal?: AbortSignal;
  readonly clock: () => number;
  readonly maxParagraphs?: number;
  readonly concurrency?: number;
};

/** Judges a candidate as a whole and per paragraph; never throws. */
export async function judgeCandidate(
  judge: JudgeClient,
  candidate: string,
  options: JudgeCandidateOptions,
): Promise<CandidateJudgement> {
  const units = judgedUnits(candidate, options.maxParagraphs ?? JUDGE_MAX_PARAGRAPHS);
  if (units === null) return { kind: "too_long", probability: null, calls: [] };
  const texts = units.map((unit) => unit.text);

  const stop = new AbortController();
  const signal =
    options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal]);
  const results: (JudgeResult | undefined)[] = new Array(texts.length).fill(undefined);
  const calls: JudgedCall[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < texts.length && !signal.aborted) {
      const index = next;
      next += 1;
      const at = options.clock();
      const result = await judge.judge(texts[index] as string, { signal });
      results[index] = result;
      if (result.call.attempts > 0) calls.push({ at, call: result.call });
      if (!result.ok || result.probability >= options.threshold) stop.abort();
    }
  };
  const concurrency = Math.max(1, options.concurrency ?? JUDGE_PARAGRAPH_CONCURRENCY);
  await Promise.all(Array.from({ length: Math.min(concurrency, texts.length) }, worker));

  const answered = results.filter(
    (result): result is Extract<JudgeResult, { ok: true }> => result?.ok === true,
  );
  const highest = answered.reduce<number | null>(
    (max, result) => (max === null || result.probability > max ? result.probability : max),
    null,
  );
  if (options.signal?.aborted === true) {
    return { kind: "fail", failure: "aborted", probability: highest, calls };
  }
  if (highest !== null && highest >= options.threshold) {
    const index = results.findIndex(
      (result) => result?.ok === true && result.probability === highest,
    );
    const unit = units[index] as JudgedUnit;
    // `units` lists the paragraphs in the candidate's order, after the whole.
    const paragraphsAtThreshold = units.flatMap((judged, i): RejectedParagraph[] => {
      const result = results[i];
      return judged.paragraph !== null &&
        result?.ok === true &&
        result.probability >= options.threshold
        ? [{ text: judged.text, paragraph: judged.paragraph, probability: result.probability }]
        : [];
    });
    return {
      kind: "reject",
      probability: highest,
      calls,
      rejected: { text: unit.text, paragraph: unit.paragraph, probability: highest },
      paragraphsAtThreshold,
    };
  }
  const failed = results.find(
    (result): result is Extract<JudgeResult, { ok: false }> =>
      result !== undefined && !result.ok && result.failure !== "aborted",
  );
  const anyFailure = results.find(
    (result): result is Extract<JudgeResult, { ok: false }> => result !== undefined && !result.ok,
  );
  const failure = failed ?? anyFailure;
  if (failure !== undefined || results.some((result) => result === undefined)) {
    return {
      kind: "fail",
      failure: failure?.failure ?? "aborted",
      ...(failure?.status === undefined ? {} : { status: failure.status }),
      probability: highest,
      calls,
    };
  }
  return { kind: "pass", probability: highest ?? 0, calls };
}
