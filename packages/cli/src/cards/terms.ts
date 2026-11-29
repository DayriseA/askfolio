// The terms of `card.forbiddenTerms` (D25, docs/04-snapshot-and-manifest.md §6.3), folded for a
// comparison without case (`caselessText` of `@askfolio/shared`), and the masking every message
// applies to a text of the card that holds one: no message, report or diff line of the CLI prints
// a term (D25: the terms are private).
import { caselessText } from "@askfolio/shared";

/** What a message shows instead of a text that holds a term, or of a preview that may. */
export const TERM_PLACEHOLDER = "[not shown: it holds a term of card.forbiddenTerms]";

/** The key of the entry at `index` of `card.forbiddenTerms`, positions from 0. */
export function forbiddenTermKey(index: number): string {
  return `card.forbiddenTerms[${index}]`;
}

/** A term of a project, folded and trimmed, with its key; blank ones never pass `askfolio.yaml`. */
export type FoldedTerm = { readonly key: string; readonly folded: string };

export function foldedTerms(terms: readonly string[] | undefined): FoldedTerm[] {
  return (terms ?? [])
    .map((term, index) => ({ key: forbiddenTermKey(index), folded: caselessText(term).trim() }))
    .filter((term) => term.folded !== "");
}

/** `true` when `text` holds one of `terms`, compared without case. */
export function holdsForbiddenTerm(text: string, terms: readonly FoldedTerm[]): boolean {
  if (terms.length === 0) return false;
  const folded = caselessText(text);
  return terms.some((term) => folded.includes(term.folded));
}

/** `text`, or the placeholder when it holds a term. */
export function maskedText(text: string, terms: readonly FoldedTerm[]): string {
  return holdsForbiddenTerm(text, terms) ? TERM_PLACEHOLDER : text;
}

/**
 * A scan preview as a message may show it (`rule fingerprint preview`): the placeholder when the
 * text it was taken from (`source`: the field, or the line of the rendered card) holds a term, or
 * when its characters, without the final `…`, are part of a term, since a preview is the start of
 * the matched text.
 */
export function shownPreview(
  preview: string,
  source: string,
  terms: readonly FoldedTerm[],
): string {
  if (terms.length === 0) return preview;
  if (holdsForbiddenTerm(source, terms) || holdsForbiddenTerm(preview, terms)) {
    return TERM_PLACEHOLDER;
  }
  const start = caselessText(preview.endsWith("…") ? preview.slice(0, -1) : preview).trim();
  return start !== "" && terms.some((term) => term.folded.includes(start))
    ? TERM_PLACEHOLDER
    : preview;
}

/**
 * A line of a unified diff of `CARD.md` (`build`, docs/04 §6.5) as it is printed: a line that holds
 * a term keeps its marker (`+`, `-`, a space, or the `@@ … @@` frame) and shows the placeholder.
 */
export function maskedDiffLine(line: string, terms: readonly FoldedTerm[]): string {
  if (!holdsForbiddenTerm(line, terms)) return line;
  if (line.startsWith("@@ ")) return `@@ ${TERM_PLACEHOLDER} @@`;
  if (line.startsWith("--- ") || line.startsWith("+++ "))
    return `${line.slice(0, 4)}${TERM_PLACEHOLDER}`;
  return `${line.slice(0, 1)}${TERM_PLACEHOLDER}`;
}
