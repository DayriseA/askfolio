// Normalisation of text received from visitors (docs/03-api-contract.md §1) and of job-offer
// text, pasted or extracted (docs/09-job-offer-analysis.md §1). Character limits count Unicode
// code points after normalisation (`codePointLength`).

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** C0 controls, DEL and C1 controls (`\p{Cc}`), except line feed and tab. */
const CONTROL_EXCEPT_LF_TAB = /(?![\n\t])\p{Cc}/gu;
/** Zero-width space, non-joiner, joiner, word joiner and byte order mark. */
const ZERO_WIDTH = /\u200B|\u200C|\u200D|\u2060|\uFEFF/g;
/** Runs of two or more space characters (tab excluded: it is kept as is). */
const SPACE_RUN = /[ \u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]{2,}/g;
const NEWLINE_RUN = /\n{3,}/g;

/**
 * Same result as `String.prototype.toWellFormed()` (ES2024, not in this package's `lib`): lone
 * surrogates become U+FFFD. Every string sent to the state store goes through it (docs/05 §8).
 */
export function toWellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}

/**
 * Visitor text: lone surrogates replaced with U+FFFD, Unicode NFC, control characters removed
 * except `\n` and `\t`, leading and trailing whitespace trimmed.
 */
export function normaliseVisitorText(text: string): string {
  return toWellFormed(text).normalize("NFC").replace(CONTROL_EXCEPT_LF_TAB, "").trim();
}

/**
 * Job-offer text: the visitor-text rules, plus zero-width characters removed, runs of spaces
 * collapsed to one space and more than two consecutive newlines collapsed to two.
 */
export function normaliseOfferText(text: string): string {
  return toWellFormed(text)
    .normalize("NFC")
    .replace(CONTROL_EXCEPT_LF_TAB, "")
    .replace(ZERO_WIDTH, "")
    .replace(SPACE_RUN, " ")
    .replace(NEWLINE_RUN, "\n\n")
    .trim();
}

/** Number of Unicode code points (a surrogate pair counts once). */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

/** The lines of a text: split on LF, a trailing CR removed from each. */
export function linesOf(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/** Soft hyphen, zero-width space, non-joiner, joiner, word joiner and byte order mark. */
const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g;
/**
 * Runs of characters with the Unicode `White_Space` property, line breaks and U+0085 (NEXT LINE)
 * included; JavaScript's `\s` and `trim()` leave U+0085 out.
 */
const WHITE_SPACE_RUN = /\p{White_Space}+/gu;
const WHITE_SPACE_ONLY = /^\p{White_Space}*$/u;

/** `true` when `text` is empty or holds only characters with the Unicode `White_Space` property. */
export function isWhiteSpaceOnly(text: string): boolean {
  return WHITE_SPACE_ONLY.test(text);
}

const FINAL_SIGMA = /ς/g;

/**
 * A text folded for a comparison without case (docs/04-snapshot-and-manifest.md §6.3, D6), the
 * same on every machine and in every locale: lone surrogates replaced with U+FFFD, Unicode NFKC,
 * invisible characters (soft hyphen, zero-width characters, byte order mark) removed, every run of
 * characters with the Unicode `White_Space` property (U+0085 included) made one space, then every
 * character lowercased, uppercased and lowercased again with the locale-independent `toLowerCase`
 * and `toUpperCase` (never their locale forms), final
 * sigma read as sigma, and NFKC again. `Zorblax`, `ZORBLAX` and `ｚｏｒｂｌａｘ` fold to the same
 * text, and so do `STRASSE` and `straße`.
 */
export function caselessText(text: string): string {
  return toWellFormed(text)
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(WHITE_SPACE_RUN, " ")
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
    .replace(FINAL_SIGMA, "σ")
    .normalize("NFKC");
}

/**
 * The characters a word is made of, for the whole-word comparison of a forbidden term (D6,
 * docs/04 §6.3): letters, digits and combining marks (`\p{L}`, `\p{N}`, `\p{M}`); a mark belongs to
 * the word of the letter it follows. Everything else separates words, the underscore included.
 */
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const WORD_CHARACTER_CLASS = "[\\p{L}\\p{N}\\p{M}]";
/** The syntax characters of a regular expression, which an escape may precede in `u` mode. */
const SYNTAX_CHARACTER = /[\\^$.*+?()[\]{}|/]/g;

/** The flags every pattern of `card.forbiddenPatterns` is compiled with (D6, docs/04 §6.3). */
export const FORBIDDEN_PATTERN_FLAGS = "iu";

/**
 * The regular expression that finds a term of `card.forbiddenTerms` in a folded text (D6,
 * docs/04 §6.3), or `null` for a term that folds to nothing. The term is folded (`caselessText`)
 * and trimmed, then matched as a whole word or a sequence of whole words: at an end of the term
 * that is a word character, the character beyond the match, if any, is not one; at an end that is
 * not (`.co`, `c++`), nothing is required beyond it, so no term is ever unmatchable.
 */
export function forbiddenTermRegExp(term: string): RegExp | null {
  const folded = caselessText(term).trim();
  if (folded === "") return null;
  const chars = Array.from(folded);
  const before = WORD_CHARACTER.test(chars[0] ?? "") ? `(?<!${WORD_CHARACTER_CLASS})` : "";
  const after = WORD_CHARACTER.test(chars.at(-1) ?? "") ? `(?!${WORD_CHARACTER_CLASS})` : "";
  return new RegExp(`${before}${folded.replace(SYNTAX_CHARACTER, "\\$&")}${after}`, "u");
}

/**
 * A pattern of `card.forbiddenPatterns` compiled with `FORBIDDEN_PATTERN_FLAGS`, or `null` when it
 * is not a valid regular expression (D6, docs/04 §1.3, §6.3). It is applied to folded texts.
 */
export function forbiddenPatternRegExp(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, FORBIDDEN_PATTERN_FLAGS);
  } catch {
    return null;
  }
}
