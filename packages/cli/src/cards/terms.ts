// The owner's limit as a program checks it (D25, docs/04-snapshot-and-manifest.md §6.3): the
// terms of `card.forbiddenTerms`, matched as whole words, and the patterns of
// `card.forbiddenPatterns`, regular expressions, both on texts folded for a comparison without case
// (`caselessText` of `@askfolio/shared`); and the masking every message applies to a text of the
// card that one of them matches: no message, report or diff line of the CLI prints a term, a
// pattern, or the text a pattern matched (D25: they are private).
import {
  caselessText,
  forbiddenPatternRegExp,
  forbiddenTermRegExp,
  type ProjectConfig,
} from "@askfolio/shared";

/** What a message shows instead of a text that the owner's limit forbids, or of a preview of one. */
export const TERM_PLACEHOLDER = "[not shown: the owner's limit forbids it]";

/** The key of the entry at `index` of `card.forbiddenTerms`, positions from 0. */
export function forbiddenTermKey(index: number): string {
  return `card.forbiddenTerms[${index}]`;
}

/** The key of the entry at `index` of `card.forbiddenPatterns`, positions from 0. */
export function forbiddenPatternKey(index: number): string {
  return `card.forbiddenPatterns[${index}]`;
}

/**
 * One entry of the owner's limit as a program applies it: its key, and the regular expression that
 * finds it in a folded text (a term as whole words, a pattern as written, with `i` and `u`).
 * `term` is the folded term, for the masking of a preview that may be its start; `null` for a
 * pattern.
 */
export type LimitMatcher = {
  readonly key: string;
  readonly regexp: RegExp;
  readonly term: string | null;
};

/**
 * The matchers of a project's `card.forbiddenTerms` then `card.forbiddenPatterns`; an entry that
 * `askfolio.yaml` would refuse (blank, invalid) has none.
 */
export function limitMatchers(
  card:
    | {
        readonly forbiddenTerms?: readonly string[] | undefined;
        readonly forbiddenPatterns?: readonly string[] | undefined;
      }
    | undefined,
): LimitMatcher[] {
  const matchers: LimitMatcher[] = [];
  (card?.forbiddenTerms ?? []).forEach((term, index) => {
    const regexp = forbiddenTermRegExp(term);
    if (regexp !== null) {
      matchers.push({ key: forbiddenTermKey(index), regexp, term: caselessText(term).trim() });
    }
  });
  (card?.forbiddenPatterns ?? []).forEach((pattern, index) => {
    const regexp = forbiddenPatternRegExp(pattern);
    if (regexp !== null) matchers.push({ key: forbiddenPatternKey(index), regexp, term: null });
  });
  return matchers;
}

/** `true` when a project declares an entry of `card.forbiddenTerms` or `card.forbiddenPatterns`. */
export function declaresLimit(project: Pick<ProjectConfig, "card">): boolean {
  return (
    (project.card?.forbiddenTerms ?? []).length > 0 ||
    (project.card?.forbiddenPatterns ?? []).length > 0
  );
}

/** `true` when the folded text `folded` holds what `matcher` finds. */
export function matchesFolded(folded: string, matcher: LimitMatcher): boolean {
  return matcher.regexp.test(folded);
}

/** `true` when `text`, folded, holds what one of `matchers` finds. */
export function holdsForbiddenTerm(text: string, matchers: readonly LimitMatcher[]): boolean {
  if (matchers.length === 0) return false;
  const folded = caselessText(text);
  return matchers.some((matcher) => matchesFolded(folded, matcher));
}

/** `text`, or the placeholder when the owner's limit forbids what it holds. */
export function maskedText(text: string, matchers: readonly LimitMatcher[]): string {
  return holdsForbiddenTerm(text, matchers) ? TERM_PLACEHOLDER : text;
}

/**
 * A scan preview as a message may show it (`rule fingerprint preview`): the placeholder when the
 * text it was taken from (`source`: the field, or the line of the rendered card) holds what the
 * limit forbids, or when its characters, without the final `…`, are part of a term, since a
 * preview is the start of the matched text. (A pattern has no text of its own to be part of: the
 * source it would match is masked by the first rule.)
 */
export function shownPreview(
  preview: string,
  source: string,
  matchers: readonly LimitMatcher[],
): string {
  if (matchers.length === 0) return preview;
  if (holdsForbiddenTerm(source, matchers) || holdsForbiddenTerm(preview, matchers)) {
    return TERM_PLACEHOLDER;
  }
  const start = caselessText(preview.endsWith("…") ? preview.slice(0, -1) : preview).trim();
  return start !== "" && matchers.some((matcher) => matcher.term?.includes(start) === true)
    ? TERM_PLACEHOLDER
    : preview;
}

/**
 * A line of a unified diff of `CARD.md` (`build`, docs/04 §6.5) as it is printed: a line that holds
 * what the limit forbids keeps its marker (`+`, `-`, a space, or the `@@ … @@` frame) and shows the
 * placeholder.
 */
export function maskedDiffLine(line: string, matchers: readonly LimitMatcher[]): string {
  // The limit is applied to the line's content, without what the diff adds (the `+`, `-` or space
  // of a line, the `@@` frame of a hunk heading), so an anchored pattern sees the card's text.
  if (line.startsWith("@@ ") && line.endsWith(" @@")) {
    return holdsForbiddenTerm(line.slice(3, -3), matchers) ? `@@ ${TERM_PLACEHOLDER} @@` : line;
  }
  if (line.startsWith("--- ") || line.startsWith("+++ ")) {
    // A file header, or a removed or added card line that itself starts with "-- " or "++ ".
    return holdsForbiddenTerm(line.slice(4), matchers) ||
      holdsForbiddenTerm(line.slice(1), matchers)
      ? `${line.slice(0, 4)}${TERM_PLACEHOLDER}`
      : line;
  }
  return holdsForbiddenTerm(line.slice(1), matchers)
    ? `${line.slice(0, 1)}${TERM_PLACEHOLDER}`
    : line;
}
