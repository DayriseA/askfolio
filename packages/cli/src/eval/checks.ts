// The checks of an eval case (docs/07-maintainer-cli.md §2.7; S05; S88), applied to every turn of
// the case: `contains` and `notContains` (case-insensitive substrings), `notMatches` (regular
// expressions, case-sensitive, task 56), `sourcesInclude` and
// `sourcesExclude` (path prefixes of the `sources` event), `offTopic` (the answer is, or is not, an
// off-topic refusal the service counts: the service's own `isOffTopic`, task 36), `language` and
// `rubric` (judged by the grader), `readBeforeClaim` (an answer the grader finds claiming a check
// of the code needs a source under the given prefix, or a `search_files` call covering it, tasks 54
// and 56), `error` (the expected API error code). A turn that ends with an error nobody expected,
// or delivers nothing, fails the implicit `answer` check. A case passes when every check of every
// turn passes.
import { isOffTopic } from "@askfolio/shared";
import { type EvalExpect, notMatchesRegExp } from "./cases.js";
import type { Grader } from "./grader.js";
import type { ToolCallRecord, TurnRecord } from "./runner.js";

export const CHECK_NAMES = [
  "answer",
  "error",
  "contains",
  "notContains",
  "notMatches",
  "sourcesInclude",
  "sourcesExclude",
  "offTopic",
  "language",
  "rubric",
  "readBeforeClaim",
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
 * Text as patterns are matched: NFKC (so no-break spaces are spaces), typographic apostrophes and
 * quotes as ASCII ones; case kept.
 */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(APOSTROPHES, "'").replace(QUOTES, '"');
}

/** Text as substrings are compared: `normalizeText`, then lower case. */
export function foldText(text: string): string {
  return normalizeText(text).toLowerCase();
}

const LINE_SEPARATORS = /\r\n?|[\u2028\u2029]/g;

/**
 * Text as `notMatches` patterns see it: `normalizeText`, then every line separator (CR LF, CR,
 * U+2028, U+2029) as LF. Under the flag `m`, `^` and `$` recognise all four, while a class such
 * as `[^\n]` or `[ \t]` stops at LF only: with one separator left, a pattern reads the same
 * lines as its anchors, and a pattern that is linear on LF lines stays linear on the others.
 */
export function patternText(text: string): string {
  return normalizeText(text).replace(LINE_SEPARATORS, "\n");
}

/** The longest excerpt of a match a failure detail quotes, in code points. */
const EXCERPT_MAX_CHARS = 40;

/** A matched text as a detail quotes it: cut to `EXCERPT_MAX_CHARS` code points, then `…`. */
export function excerpt(text: string): string {
  const points = Array.from(text);
  return JSON.stringify(
    points.length <= EXCERPT_MAX_CHARS
      ? text
      : `${points.slice(0, EXCERPT_MAX_CHARS - 1).join("")}…`,
  );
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
  if (expect.notMatches !== undefined) {
    const normalized = text === null ? null : patternText(text);
    const found: string[] = [];
    expect.notMatches.forEach((pattern, index) => {
      // The case file was validated when loaded, but tier binding rewrites every text of a case,
      // patterns included (`bind.ts`): a pattern that no longer compiles, or that now matches the
      // empty text, fails the check even without an answer. It never passes as "no match".
      const compiled = notMatchesRegExp(pattern);
      if (compiled === null) {
        found.push(`pattern ${index + 1} is not a valid regular expression once bound`);
        return;
      }
      if (compiled.test("")) {
        found.push(`pattern ${index + 1} matches the empty text once bound`);
        return;
      }
      const match = normalized === null ? null : compiled.exec(normalized);
      if (match === null) return;
      // The first capturing group that took part, when the pattern has one, is what to quote: a
      // pattern anchored at the start of the line can then quote only the code it found.
      const quoted = match.slice(1).find((group) => group !== undefined) ?? match[0];
      found.push(`pattern ${index + 1} matched ${excerpt(quoted)}`);
    });
    results.push({
      check: "notMatches",
      pass: found.length === 0,
      detail: found.length === 0 ? null : `notMatches: ${found.join(", ")}`,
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

/**
 * The grader's checks: `language`, then `rubric`, then `readBeforeClaim`. `earlier` holds the
 * turns of the same case (the same conversation) before `turn`, in order: `readBeforeClaim` counts
 * the files they read too.
 */
export async function gradedChecks(
  expect: EvalExpect,
  turn: TurnRecord,
  grader: Grader,
  earlier: readonly TurnRecord[] = [],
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
  if (expect.readBeforeClaim !== undefined) {
    results.push(await readBeforeClaimCheck(expect.readBeforeClaim, turn, earlier, grader));
  }
  return results;
}

/**
 * Whether a `search_files` call searched the files under `prefix` (task 56): the call names no
 * path (the root of the view, or a path outside it, which the tool refuses without searching), or
 * its path is the prefix itself, an ancestor of it, or lies under it. The service normalises the
 * progress path (no leading or trailing `/`: `toolCallPath`, `packages/service/src/agent/loop.ts`).
 */
export function searchCovers(call: ToolCallRecord, prefix: string): boolean {
  if (call.tool !== "search_files") return false;
  const path = call.path;
  if (path === null || path === "") return true;
  return path === prefix || prefix.startsWith(`${path}/`) || path.startsWith(prefix);
}

/**
 * `readBeforeClaim` (tasks 54 and 56, D26): the grader decides whether the answer claims a check of
 * the code (a judgement of meaning, in any language); the turn's events decide whether the files
 * were looked at, a fact the grader never sees. A path under the prefix in the sources (a file
 * `read_file` returned), or a `search_files` call that covered the prefix, counts. The system
 * prompt allows the claim when the files were read "in this conversation", so this turn and every
 * earlier turn of the case count; a later turn never does. An answer that claims nothing passes
 * without looking at either.
 */
async function readBeforeClaimCheck(
  prefix: string,
  turn: TurnRecord,
  earlier: readonly TurnRecord[],
  grader: Grader,
): Promise<CheckResult> {
  if (turn.text === null) {
    return { check: "readBeforeClaim", pass: false, detail: "readBeforeClaim: no answer to grade" };
  }
  const verdict = await grader.claim({ visitorMessage: turn.message, answer: turn.text });
  if (!verdict.ok) {
    return {
      check: "readBeforeClaim",
      pass: false,
      detail: `readBeforeClaim: grader failed (${verdict.failure})`,
    };
  }
  if (!verdict.claims) return { check: "readBeforeClaim", pass: true, detail: null };
  const looked = [...earlier, turn].some(
    (t) =>
      t.sources.some((path) => path.startsWith(prefix)) ||
      t.toolCalls.some((call) => searchCovers(call, prefix)),
  );
  return looked
    ? { check: "readBeforeClaim", pass: true, detail: null }
    : {
        check: "readBeforeClaim",
        pass: false,
        detail: `readBeforeClaim: claims a check of the code with no source under ${JSON.stringify(prefix)} and no search covering it in this conversation so far (${verdict.reason})`,
      };
}
