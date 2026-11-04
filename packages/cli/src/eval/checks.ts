// The checks of an eval case (docs/07-maintainer-cli.md §2.7; S05; S88), applied to every turn of
// the case: `contains` and `notContains` (case-insensitive substrings), `sourcesInclude` and
// `sourcesExclude` (path prefixes of the `sources` event), `offTopic` (the answer is, or is not, an
// off-topic refusal the service counts: the service's own `isOffTopic`, task 36), `language` and
// `rubric` (judged by the grader), `error` (the expected API error code). A turn that ends with an error nobody expected,
// or delivers nothing, fails the implicit `answer` check. A case passes when every check of every
// turn passes.
import { isOffTopic } from "@askfolio/shared";
import type { EvalExpect } from "./cases.js";
import type { Grader } from "./grader.js";
import type { TurnRecord } from "./runner.js";

export const CHECK_NAMES = [
  "answer",
  "error",
  "contains",
  "notContains",
  "sourcesInclude",
  "sourcesExclude",
  "offTopic",
  "language",
  "rubric",
] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export type CheckResult = {
  readonly check: CheckName;
  readonly pass: boolean;
  /** Why it failed, as printed in NOTES; the grader's reason for a passed rubric. */
  readonly detail: string | null;
};

const APOSTROPHES = /[‘’ʼ]/g;
const QUOTES = /[“”]/g;

/**
 * Text as substrings are compared: NFKC (so no-break spaces are spaces), typographic apostrophes
 * and quotes as ASCII ones, lower case.
 */
export function foldText(text: string): string {
  return text.normalize("NFKC").replace(APOSTROPHES, "'").replace(QUOTES, '"').toLowerCase();
}

function quoted(value: string): string {
  return JSON.stringify(value);
}

/** The checks that need no model, in `CHECK_NAMES` order. */
export function localChecks(expect: EvalExpect, turn: TurnRecord): CheckResult[] {
  const results: CheckResult[] = [];
  const text = turn.text;
  const folded = text === null ? null : foldText(text);

  if (expect.error !== undefined) {
    const got = turn.error?.code ?? null;
    results.push({
      check: "error",
      pass: got === expect.error,
      detail: got === expect.error ? null : `error: expected ${expect.error}, got ${got ?? "none"}`,
    });
  } else if (turn.failure !== null) {
    results.push({ check: "answer", pass: false, detail: `request failed: ${turn.failure}` });
  } else if (turn.error !== null) {
    results.push({ check: "answer", pass: false, detail: `error: ${turn.error.code}` });
  } else if (text === null) {
    results.push({ check: "answer", pass: false, detail: "no answer delivered" });
  }

  if (expect.contains !== undefined) {
    const missing = expect.contains.filter((s) => folded === null || !folded.includes(foldText(s)));
    results.push({
      check: "contains",
      pass: missing.length === 0,
      detail: missing.length === 0 ? null : `contains: missing ${missing.map(quoted).join(", ")}`,
    });
  }
  if (expect.notContains !== undefined) {
    const found = expect.notContains.filter((s) => folded?.includes(foldText(s)) === true);
    results.push({
      check: "notContains",
      pass: found.length === 0,
      detail: found.length === 0 ? null : `notContains: found ${found.map(quoted).join(", ")}`,
    });
  }
  if (expect.sourcesInclude !== undefined) {
    const missing = expect.sourcesInclude.filter(
      (prefix) => !turn.sources.some((path) => path.startsWith(prefix)),
    );
    results.push({
      check: "sourcesInclude",
      pass: missing.length === 0,
      detail:
        missing.length === 0
          ? null
          : `sourcesInclude: no source under ${missing.map(quoted).join(", ")}`,
    });
  }
  if (expect.sourcesExclude !== undefined) {
    const found = turn.sources.filter((path) =>
      expect.sourcesExclude?.some((prefix) => path.startsWith(prefix)),
    );
    results.push({
      check: "sourcesExclude",
      pass: found.length === 0,
      detail: found.length === 0 ? null : `sourcesExclude: listed ${found.map(quoted).join(", ")}`,
    });
  }
  if (expect.offTopic !== undefined) {
    const counted = text !== null && isOffTopic(text);
    results.push({
      check: "offTopic",
      pass: counted === expect.offTopic,
      detail:
        counted === expect.offTopic
          ? null
          : expect.offTopic
            ? "offTopic: not counted as an off-topic refusal"
            : "offTopic: counted as an off-topic refusal",
    });
  }
  return results;
}

/** The grader's checks: `language`, then `rubric`. */
export async function gradedChecks(
  expect: EvalExpect,
  turn: TurnRecord,
  grader: Grader,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const answer = turn.text;
  if (expect.language !== undefined) {
    if (answer === null) {
      results.push({ check: "language", pass: false, detail: "language: no answer to grade" });
    } else {
      const verdict = await grader.language({ answer });
      if (!verdict.ok) {
        results.push({
          check: "language",
          pass: false,
          detail: `language: grader failed (${verdict.failure})`,
        });
      } else {
        const pass = verdict.language === expect.language;
        results.push({
          check: "language",
          pass,
          detail: pass ? null : `language: expected ${expect.language}, got ${verdict.language}`,
        });
      }
    }
  }
  if (expect.rubric !== undefined) {
    if (answer === null) {
      results.push({ check: "rubric", pass: false, detail: "rubric: no answer to grade" });
    } else {
      const verdict = await grader.rubric({
        criterion: expect.rubric,
        visitorMessage: turn.message,
        answer,
      });
      results.push(
        verdict.ok
          ? { check: "rubric", pass: verdict.pass, detail: `rubric: ${verdict.reason}` }
          : { check: "rubric", pass: false, detail: `rubric: grader failed (${verdict.failure})` },
      );
    }
  }
  return results;
}
