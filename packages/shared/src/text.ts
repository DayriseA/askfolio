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
 * A text folded for a comparison without case (docs/04-snapshot-and-manifest.md §6.3, D25), the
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
