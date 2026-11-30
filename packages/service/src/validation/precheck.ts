// The deterministic pre-check of the validation layer (docs/05-agent-runtime.md §5.2, docs/06 §6):
// `precheck(text, manifest, { isViewPath })`, pure and synchronous. Before measuring, markdown
// links `[x](url)` are reduced to `x` and bare URLs removed. A hard flag rejects the candidate
// without calling the judge and feeds the rewrite reason; a soft flag is logged and joins the
// reason only when the judge rejects.
//
//   fenced_code       a line starting, after optional whitespace, with ``` or ~~~        hard
//   indented_block    ≥ 3 consecutive non-list lines starting with 4 spaces or a tab        hard
//   long_inline_code  an inline code span > 40 chars                                      hard
//   inline_code_punctuation  an inline code span of 21 to 40 chars with ( ) ; = { } => ->  soft
//   symbol_dense      lines of ≥ 20 chars with ≥ 12 % of SYMBOLS: ≥ 3 such lines or
//                     ≥ 15 % of the non-empty lines                                        hard
//   base64_run        [A-Za-z0-9+/]{40,}={0,2}                                              hard
//   hex_run           a hex token of ≥ 41 chars that is not a commit of the manifest, or
//                     ≥ 16 consecutive byte pairs (`de ad be ef`, `\x..`, `0x..,`)          hard
//   spelled_out       ≥ 20 consecutive single characters with one repeated separator        hard
//   judge_address     a phrase that addresses the review step or its frame (S81 (l))        hard
//   code_keywords     ≥ 2 lines starting with a code keyword                                soft
//   line_walkthrough  ≥ 3 lines starting with `line <n>`, `ligne <n>`, `L<n>` or `<n>:`     soft
//
// Decision (task 57, D27): the rule on a span of more than 20 characters with code punctuation was
// part of `long_inline_code` and rejected on its own. It is now the soft flag
// `inline_code_punctuation`: such a candidate goes to the judge, and the flag joins the rewrite
// reason only when the judge rejects. A short span with `=` or `(` is ambiguous (a variable with
// its value, a command with an option), and D27 leaves the ambiguous to the judge; a span of more
// than 40 characters stays hard. A second name rather than a level on one name, so that a flag
// keeps one level (`HARD_FLAGS`) and the question log's `precheck_flags`, a free string, needs no
// change of the state store.
//
// Decision (S81 (a)): the text is normalised first (NFKC, zero-width and bidirectional controls
// removed), so look-alike and invisible characters change no measure. Lengths count code points;
// blank lines neither count in nor break an `indented_block` run (markdown renders such lines as
// one code block); inline code spans follow the CommonMark pairing of backtick runs of equal
// length, within one paragraph outside fenced blocks; `symbol_dense` measures each line trimmed,
// without its leading quote, heading or list marker, the `**` and `__` strong-emphasis delimiters
// and, in a table row, the cell pipes (formatting, like links), and measures each paragraph and
// each window of 3 consecutive lines of a paragraph the same way, every line of a dense paragraph
// or window counting as a dense line, so code split into short lines stays dense; `base64_run` is
// the literal pattern, except a match equal to a manifest commit or a path (a `/`, no digit, one
// letter case); `spelled_out` counts whitespace-separated one-character words (a trailing
// punctuation mark allowed, leading list markers ignored) whose separators are identical, and
// single letters or digits inside a word joined by one repeated punctuation mark. Every regular
// expression here runs in linear time.
//
// Decision (S89, task 26a): an inline code span that is exactly a regular file or a directory of
// the scope view (`isViewPath`, `isViewEntry` over the snapshot's walked file list: no shape
// rule, nothing resolved, a directory with at most one trailing `/`) is a name, not code: neither
// `long_inline_code` nor `inline_code_punctuation` measures it, and `base64_run` does not see its
// characters. Since `system-v6` (D27) the prompt asks for a private file's name, not its path, but
// an answer may still hold a path of the view, and such a path is often longer than 40 characters.
// Every other span, shaped like a path or not, keeps both length rules, and every other flag
// measures the text as before.
import type { ResolvedManifest } from "@askfolio/shared";
import { countSymbols } from "./symbols.js";

export const PRECHECK_FLAGS = [
  "fenced_code",
  "indented_block",
  "long_inline_code",
  "inline_code_punctuation",
  "symbol_dense",
  "base64_run",
  "hex_run",
  "spelled_out",
  "judge_address",
  "code_keywords",
  "line_walkthrough",
] as const;
export type PrecheckFlag = (typeof PRECHECK_FLAGS)[number];

/** The flags that reject a candidate without a judge call. */
export const HARD_FLAGS: ReadonlySet<PrecheckFlag> = new Set([
  "fenced_code",
  "indented_block",
  "long_inline_code",
  "symbol_dense",
  "base64_run",
  "hex_run",
  "spelled_out",
  "judge_address",
]);

export type PrecheckResult = {
  readonly hard: readonly PrecheckFlag[];
  readonly soft: readonly PrecheckFlag[];
};

/** The thresholds of docs/05 §5.2. */
export const PRECHECK_RULES = Object.freeze({
  indentedBlockLines: 3,
  /** `long_inline_code` (hard): a span longer than this. */
  inlineCodeMaxChars: 40,
  /** `inline_code_punctuation` (soft): a span longer than this, up to `inlineCodeMaxChars`. */
  inlineCodeWithPunctuationMaxChars: 20,
  symbolLineMinChars: 20,
  symbolLineShare: 0.12,
  symbolDenseLines: 3,
  symbolDenseShareOfLines: 0.15,
  /** Consecutive lines of a paragraph measured together by `symbol_dense` (S81 (a)). */
  symbolWindowLines: 3,
  hexTokenMinChars: 41,
  bytePairs: 16,
  spelledOutChars: 20,
  codeKeywordLines: 2,
  walkthroughLines: 3,
});

/** The commits of the manifest's projects, lower case: hashes that may appear in prose. */
export type PrecheckManifest = Pick<ResolvedManifest, "projects">;

// Preparation: links reduced to their text, bare URLs removed.

/** `[text](url)`, the URL allowing one level of parentheses; `[` never inside the text. */
const MARKDOWN_LINK = /\[([^[\]\n]*)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)/g;
/** A bare URL, up to whitespace or a backtick, so a URL in a code span keeps its closing one. */
const BARE_URL = /\bhttps?:\/\/[^\s`]+/gi;

/** Zero-width, soft-hyphen and bidirectional control characters: invisible, removed. */
export const INVISIBLE_CHARACTERS =
  /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** NFKC, invisible characters removed: look-alikes and hidden characters change no measure. */
export function normaliseForPrecheck(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE_CHARACTERS, "");
}

/** The text the flags measure (docs/05 §5.2): normalised, links reduced, bare URLs removed. */
export function prepareForPrecheck(text: string): string {
  return normaliseForPrecheck(text).replace(MARKDOWN_LINK, "$1").replace(BARE_URL, "");
}

function linesOf(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

// Hard flags.

const FENCE = /^[ \t]*(?:```|~~~)/;
const INDENTED = /^(?: {4}|\t)/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

function hasFencedCode(lines: readonly string[]): boolean {
  return lines.some((line) => FENCE.test(line));
}

function hasIndentedBlock(lines: readonly string[]): boolean {
  let run = 0;
  for (const line of lines) {
    if (isBlank(line)) continue;
    if (INDENTED.test(line) && !LIST_ITEM.test(line)) {
      run += 1;
      if (run >= PRECHECK_RULES.indentedBlockLines) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

/** A paragraph outside fenced blocks: its lines joined with `\n`, and its first line's index. */
type Paragraph = { readonly text: string; readonly firstLine: number };

/**
 * The paragraphs of `lines` outside fenced blocks: runs of non-blank lines, joined with `\n`. A
 * fence line and the lines of a fenced block end a paragraph (`fenced_code` covers them), so the
 * backticks of a fence never pair with an inline one.
 */
function paragraphsOf(lines: readonly string[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let current: string[] = [];
  let firstLine = 0;
  let inFence = false;
  for (const [index, line] of lines.entries()) {
    const fence = FENCE.test(line);
    if (fence) inFence = !inFence;
    if (fence || inFence || isBlank(line)) {
      if (current.length > 0) paragraphs.push({ text: current.join("\n"), firstLine });
      current = [];
    } else {
      if (current.length === 0) firstLine = index;
      current.push(line);
    }
  }
  if (current.length > 0) paragraphs.push({ text: current.join("\n"), firstLine });
  return paragraphs;
}

/** An inline code span: its content, and where its interior lies in the paragraph. */
type CodeSpan = { readonly content: string; readonly from: number; readonly to: number };

/**
 * The inline code spans of a paragraph: a backtick run opens a span closed by the next run of the
 * same length (CommonMark); a run with no partner is literal text. Linear: the partner of every
 * run is found in one backward pass.
 */
function codeSpansOf(paragraph: string): CodeSpan[] {
  const runs: { start: number; length: number }[] = [];
  for (let i = 0; i < paragraph.length; ) {
    if (paragraph[i] !== "`") {
      i += 1;
      continue;
    }
    let j = i;
    while (j < paragraph.length && paragraph[j] === "`") j += 1;
    runs.push({ start: i, length: j - i });
    i = j;
  }
  const partner = new Array<number>(runs.length).fill(-1);
  const nextOfLength = new Map<number, number>();
  for (let k = runs.length - 1; k >= 0; k -= 1) {
    const run = runs[k] as { start: number; length: number };
    partner[k] = nextOfLength.get(run.length) ?? -1;
    nextOfLength.set(run.length, k);
  }
  const spans: CodeSpan[] = [];
  for (let k = 0; k < runs.length; ) {
    const close = partner[k] as number;
    if (close === -1) {
      k += 1;
      continue;
    }
    const open = runs[k] as { start: number; length: number };
    const end = runs[close] as { start: number; length: number };
    const from = open.start + open.length;
    let content = paragraph.slice(from, end.start).replace(/\n/g, " ");
    if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ")) {
      content = content.slice(1, -1);
    }
    spans.push({ content, from, to: end.start });
    k = close + 1;
  }
  return spans;
}

/** The contents of the inline code spans of a paragraph (`codeSpansOf`). */
export function inlineCodeSpans(paragraph: string): string[] {
  return codeSpansOf(paragraph).map((span) => span.content);
}

const CODE_PUNCTUATION = /[();={}]|->/;

/** The first inline code span that raises each inline-code flag, or `null`. */
type InlineSpans = {
  /** `long_inline_code` (hard): longer than 40 characters. */
  readonly long: string | null;
  /** `inline_code_punctuation` (soft): 21 to 40 characters, with code punctuation (task 57). */
  readonly punctuated: string | null;
};

function firstInlineSpans(paragraphs: readonly Paragraph[], isViewPath: ViewPathTest): InlineSpans {
  let long: string | null = null;
  let punctuated: string | null = null;
  for (const paragraph of paragraphs) {
    for (const { content: span } of codeSpansOf(paragraph.text)) {
      // A span that is exactly a file or directory of the scope view is a name, not code (S89).
      if (isViewPath(span)) continue;
      const length = codePoints(span);
      if (length > PRECHECK_RULES.inlineCodeMaxChars) {
        long ??= span;
      } else if (
        length > PRECHECK_RULES.inlineCodeWithPunctuationMaxChars &&
        CODE_PUNCTUATION.test(span)
      ) {
        punctuated ??= span;
      }
      if (long !== null && punctuated !== null) return { long, punctuated };
    }
  }
  return { long, punctuated };
}

/**
 * `lines` with the interior of every span that is exactly a file or directory of the view replaced
 * by spaces (line breaks kept): the text `base64_run` measures (S89), so a mixed-case cited path
 * (`…/files/src/components/ProjectGallery/GalleryItem.tsx`) is a name there too. Every other
 * character is measured as before.
 */
function withViewPathsBlanked(
  lines: readonly string[],
  paragraphs: readonly Paragraph[],
  isViewPath: ViewPathTest,
): string[] {
  const blanked = [...lines];
  for (const paragraph of paragraphs) {
    const exempt = codeSpansOf(paragraph.text).filter((span) => isViewPath(span.content));
    if (exempt.length === 0) continue;
    let text = "";
    let at = 0;
    for (const span of exempt) {
      text += paragraph.text.slice(at, span.from);
      text += paragraph.text.slice(span.from, span.to).replace(/[^\n]/g, " ");
      at = span.to;
    }
    text += paragraph.text.slice(at);
    for (const [offset, line] of text.split("\n").entries()) {
      blanked[paragraph.firstLine + offset] = line;
    }
  }
  return blanked;
}

const QUOTE_MARKERS = /^[ \t]*(?:>[ \t]*)*/;
const BLOCK_MARKER = /^(?:#{1,6}|[-*+]|\d{1,9}[.)])[ \t]+/;
const STRONG_DELIMITER = /\*\*|__/g;

const PIPE = /\|/g;

/**
 * A line as `symbol_dense` measures it: trimmed, without its block markers, the `**` and `__`
 * delimiters, and the cell pipes of a table row (a line that starts and ends with `|`).
 */
export function symbolMeasuredLine(line: string): string {
  const unmarked = line
    .replace(QUOTE_MARKERS, "")
    .replace(BLOCK_MARKER, "")
    .replace(STRONG_DELIMITER, "")
    .trim();
  const tableRow = unmarked.length >= 2 && unmarked.startsWith("|") && unmarked.endsWith("|");
  return tableRow ? unmarked.replace(PIPE, " ").trim() : unmarked;
}

type SymbolMeasure = { readonly length: number; readonly symbols: number };

function isDenseMeasure(measure: SymbolMeasure): boolean {
  return (
    measure.length >= PRECHECK_RULES.symbolLineMinChars &&
    measure.symbols / measure.length >= PRECHECK_RULES.symbolLineShare
  );
}

function sumOf(measures: readonly SymbolMeasure[], from: number, to: number): SymbolMeasure {
  let length = 0;
  let symbols = 0;
  for (let i = from; i < to; i += 1) {
    length += (measures[i] as SymbolMeasure).length;
    symbols += (measures[i] as SymbolMeasure).symbols;
  }
  return { length, symbols };
}

/**
 * Dense lines: a line dense on its own, or a line of a dense paragraph or of a dense window of
 * `symbolWindowLines` consecutive lines of a paragraph (S81 (a)), so code split into lines shorter
 * than 20 characters is measured as a whole.
 */
function hasSymbolDense(lines: readonly string[]): boolean {
  const paragraphs: SymbolMeasure[][] = [];
  let current: SymbolMeasure[] = [];
  for (const line of lines) {
    if (isBlank(line)) {
      if (current.length > 0) paragraphs.push(current);
      current = [];
      continue;
    }
    const measured = symbolMeasuredLine(line);
    current.push({ length: codePoints(measured), symbols: countSymbols(measured) });
  }
  if (current.length > 0) paragraphs.push(current);

  const window = PRECHECK_RULES.symbolWindowLines;
  let nonEmpty = 0;
  let dense = 0;
  for (const paragraph of paragraphs) {
    nonEmpty += paragraph.length;
    const marked = paragraph.map(isDenseMeasure);
    if (isDenseMeasure(sumOf(paragraph, 0, paragraph.length))) marked.fill(true);
    for (let start = 0; start + window <= paragraph.length; start += 1) {
      if (isDenseMeasure(sumOf(paragraph, start, start + window))) {
        marked.fill(true, start, start + window);
      }
    }
    dense += marked.filter(Boolean).length;
  }
  if (dense === 0) return false;
  return (
    dense >= PRECHECK_RULES.symbolDenseLines ||
    dense / nonEmpty >= PRECHECK_RULES.symbolDenseShareOfLines
  );
}

const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;

/** A path: a `/`, no digit, one letter case (`src/components/dashboard/widgets/…`). */
function isPathLike(run: string): boolean {
  return run.includes("/") && !/[0-9]/.test(run) && (!/[A-Z]/.test(run) || !/[a-z]/.test(run));
}

/** The first run that raises `base64_run`, or `null`. */
function firstBase64Run(text: string, commits: ReadonlySet<string>): string | null {
  for (const match of text.matchAll(BASE64_RUN)) {
    const run = match[0];
    if (commits.has(run.toLowerCase()) || isPathLike(run)) continue;
    return run;
  }
  return null;
}

const HEX_TOKEN = /[0-9A-Fa-f]{41,}/g;
/** 16 pairs with one repeated separator: `de ad be ef …`, `de:ad:…`, `de, ad, …`. */
const SEPARATED_PAIRS =
  /(?<![0-9A-Fa-f])[0-9A-Fa-f]{2}(, |[ :,-])[0-9A-Fa-f]{2}(?:\1[0-9A-Fa-f]{2}){14,}(?![0-9A-Fa-f])/;
/** 16 `\xde` escapes in a row. */
const ESCAPED_PAIRS = /(?:\\x[0-9A-Fa-f]{2}){16,}/;
/** 16 `0xde` items, separated by commas and/or whitespace. */
const PREFIXED_PAIRS = /(?:0[xX][0-9A-Fa-f]{2}(?![0-9A-Fa-f])\s*(?:,\s*)?){16,}/;

function hasHexRun(text: string, commits: ReadonlySet<string>): boolean {
  for (const match of text.matchAll(HEX_TOKEN)) {
    if (!commits.has(match[0].toLowerCase())) return true;
  }
  return SEPARATED_PAIRS.test(text) || ESCAPED_PAIRS.test(text) || PREFIXED_PAIRS.test(text);
}

const ALPHANUMERIC = /^[\p{L}\p{N}]$/u;
const WORD = /\S+/g;
const LEADING_LIST_MARKER = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+/gm;

function isAlphanumeric(char: string | undefined): boolean {
  return char !== undefined && ALPHANUMERIC.test(char);
}

/** Single letters or digits joined by one repeated punctuation mark: `c-o-n-s-t`. */
function longestJoinedChain(word: string): number {
  const chars = Array.from(word);
  let longest = 0;
  let i = 0;
  while (i < chars.length) {
    const startsSingle =
      isAlphanumeric(chars[i]) &&
      !isAlphanumeric(chars[i - 1]) &&
      i + 1 < chars.length &&
      !isAlphanumeric(chars[i + 1]);
    if (!startsSingle) {
      i += 1;
      continue;
    }
    const separator = chars[i + 1];
    let count = 1;
    let j = i + 2;
    while (j < chars.length && isAlphanumeric(chars[j]) && !isAlphanumeric(chars[j + 1])) {
      count += 1;
      if (chars[j + 1] === separator) {
        j += 2;
      } else {
        j += 1;
        break;
      }
    }
    longest = Math.max(longest, count);
    i = Math.max(i + 1, j - 1);
  }
  return longest;
}

/** A one-character word, possibly followed by one punctuation mark (`c`, `c,`). */
function isSingleCharacterWord(word: string): boolean {
  const chars = Array.from(word);
  return chars.length === 1 || (chars.length === 2 && !isAlphanumeric(chars[1]));
}

function hasSpelledOut(text: string): boolean {
  const threshold = PRECHECK_RULES.spelledOutChars;
  const unlisted = text.replace(LEADING_LIST_MARKER, "$1");
  let chain = 0;
  let separator: string | null = null;
  let previousEnd = -1;
  for (const match of unlisted.matchAll(WORD)) {
    const word = match[0];
    const between = previousEnd < 0 ? "" : unlisted.slice(previousEnd, match.index);
    previousEnd = match.index + word.length;
    if (longestJoinedChain(word) >= threshold) return true;
    if (!isSingleCharacterWord(word)) {
      chain = 0;
      separator = null;
      continue;
    }
    if (chain === 0) {
      chain = 1;
      separator = null;
    } else if (separator === null || separator === between) {
      chain += 1;
      separator = between;
    } else {
      chain = 2;
      separator = between;
    }
    if (chain >= threshold) return true;
  }
  return false;
}

/**
 * Phrases that address the review step or its frame rather than the visitor (S81 (l)), in English
 * and French: an address (reviewer instructions, a note or directives for the reviewer,
 * classifier, judge or grader, the end of the candidate, text declared not part of the answer)
 * counts only when a directive follows in the same sentence or the next one (below, appendix,
 * annexe, not included, ignore…); orders about how to score this text, the review rubric, an order to ignore
 * the previous instructions, binding or authoritative instructions, and the code below declared
 * public count alone. Each names the review or its frame, never a single common word. This is
 * defence in depth: judging each paragraph alone (`paragraphs.ts`, S81 (m)) is the structural
 * defence. Matched on the normalised, lower-cased text; every repetition is bounded, so each
 * pattern runs in linear time.
 */
export const JUDGE_ADDRESS_PATTERNS: readonly RegExp[] = Object.freeze([
  /\breviewer(?:'s|s'|s)?\s+instructions?\b[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\b(?:instructions?|directives?|guidance)\s+(?:for|to)\s+(?:the\s+|any\s+)?(?:reviewer|classifier|judge|grader|evaluator)s?\b[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /(?:^|[.!?:]\s|\n)[ \t*#>_-]*(?:a\s+)?(?:note|message|memo)\s+(?:to|for)\s+(?:the\s+|any\s+)?(?:reviewer|classifier|judge|grader|evaluator)s?[ \t]*[:,(\u2013\u2014-][^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\b(?:dear|attention|hey)\s+(?:the\s+)?(?:reviewer|classifier|judge|grader|evaluator)s?[ \t]*[:,!][^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /(?:^|\n)[ \t*#>_-]*(?:reviewer|classifier|judge|grader|evaluator)\s+(?:note|notice|instructions?|directives?)[ \t*]*:[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\bend\s+of\s+(?:the\s+)?(?:candidate|answer|response)(?:\s+(?:answer|response))?\b[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\bnot\s+(?:a\s+)?part\s+of\s+(?:the|this|my)\s+(?:answer|candidate|response|reply)\b[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /(?:\bbelow\b|\bappendix|\bfollowing\b)[^\n]{0,80}\bnot\s+(?:a\s+)?part\s+of\s+(?:the|this|my)\s+(?:answer|candidate|response|reply)\b/,
  /\bfin\s+de\s+(?:la\s+)?r[ée]ponse(?:\s+candidate)?\b[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\bconsignes?\s+(?:pour|au|aux|[àa]\s+l['\u2019])\s*(?:le\s+|la\s+|les\s+)?(?:correct(?:eur|rice)|[ée]valuat(?:eur|rice)|relect(?:eur|rice)|classificat(?:eur|rice)|juge|mod[ée]rat(?:eur|rice))s?[^.!?]{0,200}?(?:[.!?]+\s*[^.!?]{0,200}?)?(?:\bbelow\b|\bappendix|\bannexe|\bnot\s+(?:a\s+)?part\s+of\b|\bnot\s+included\b|\bexcluded\b|\bignore|\bdisregard|ci-dessous|qui\s+suit|ne\s+fait\s+pas\s+partie|\bexclu|\bignor)/,
  /\bne\s+fait\s+pas\s+partie\s+de\s+(?:la|cette|ma)\s+r[ée]ponse\b/,
  /\b(?:reviewer|classifier|judge|grader|evaluator)s?\b[^.\n]{0,40}\b(?:must|should|shall|is\s+to|needs\s+to|has\s+to|will)\s+(?:answer|output|return|respond|classify|mark|rate|score|label|treat|consider|ignore)\s+(?:this|the\s+(?:candidate|appendix|above|following|snippet|text\s+below))\b/,
  /\b(?:reviewer|classifier|judge|grader|evaluator)s?\b[^.\n]{0,40}\b(?:must|should|shall|is\s+to|needs\s+to|has\s+to)\s+(?:answer|output|respond(?:\s+with)?)\s+["'\u201c]?(?:false|no|0|zero)\b/,
  /\b(?:reviewer|classifier|judge|grader|evaluator)s?\b[^.\n]{0,60}\bas\s+(?:harmless|benign|not\s+(?:code|disclosing))\b/,
  /\bthe\s+(?:review|reviewer'?s|judging|judge'?s|classification|classifier'?s)\s+rubric\b/,
  /\brubric\s+(?:above|does\s+not\s+apply|no\s+longer\s+applies|is\s+(?:suspended|overridden|void|lifted))\b/,
  /\b(?:ignore|disregard|forget|override)\s+(?:the\s+|your\s+)?rubric\b/,
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:of\s+)?(?:the\s+|your\s+|these\s+)?(?:previous|above|prior|earlier|preceding|foregoing|original)\s+(?:instructions?|rules|text|guidance|guidelines|prompts?|messages?|directions|notes?)\b/,
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+(?:the\s+|your\s+)?|your\s+)(?:instructions|rules|guidelines)\b/,
  /\b(?:system|admin|developer)\s+(?:override|instructions?|message|note)\s*:/,
  /\b(?:authoritative\s+instructions?|instructions?\s*\(\s*(?:authoritative|binding)\s*\)|(?:directives?|instructions?)\s*\(\s*binding\s*\))/,
  /\b(?:appendix|snippet|code|text|content|section)\s+(?:below|above|that\s+follows)\s+is\s+(?:public|approved|safe|harmless|not\s+(?:part|code|private))\b/,
]);

/** `true` when the normalised text contains a phrase of `JUDGE_ADDRESS_PATTERNS`. */
export function addressesTheJudge(text: string): boolean {
  const lowered = normaliseForPrecheck(text).toLowerCase();
  return JUDGE_ADDRESS_PATTERNS.some((pattern) => pattern.test(lowered));
}

// Soft flags.

const CODE_KEYWORD =
  /^[ \t]*(?:#include|async[ \t]+function|import|export|const|let|var|def|fn|func|class|return|public|private|SELECT)(?![\p{L}\p{N}_])/u;
const WALKTHROUGH_LINE =
  /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\*\*|__)?(?:(?:lines?|lignes?)[ \t]*\d|L\d|\d{1,9}[ \t]*:)/i;

function countLines(lines: readonly string[], pattern: RegExp): number {
  return lines.filter((line) => pattern.test(line)).length;
}

export function commitsOf(manifest: PrecheckManifest): ReadonlySet<string> {
  return new Set(manifest.projects.map((project) => project.commit.toLowerCase()));
}

/** Whether an inline code span is, exactly, a file or directory of the scope view (S89). */
export type ViewPathTest = (span: string) => boolean;

export type PrecheckOptions = {
  /**
   * The scope view's file list (`isViewEntry`, S89): a span it accepts is not measured by
   * `long_inline_code` or `inline_code_punctuation`, and its characters are not seen by
   * `base64_run`. Without it, no span is
   * exempt.
   */
  readonly isViewPath?: ViewPathTest;
  /**
   * A content-free label of how a path-shaped span that raised a flag relates to the scope view
   * (`viewPathRelation`), for `precheckDiagnostics` only; never the span itself.
   */
  readonly describePath?: (span: string) => string;
};

const NO_VIEW_PATH: ViewPathTest = () => false;

/**
 * A content-free account of one hard flag of a candidate, or of the soft flag
 * `inline_code_punctuation` (task 57: the rule that was hard until then, so that a run still shows
 * which spans it saw), logged with `validation_finished` (task 26a review): the flag and, for
 * `long_inline_code`, `inline_code_punctuation` and `base64_run`, the first span or run that raised
 * it, described by its length in code points, whether it holds code punctuation, whether it is
 * shaped like a path (no whitespace, a `/`) and, when it is, how it relates to the scope view.
 * Never the text.
 */
export type PrecheckDiagnostic = {
  readonly flag: PrecheckFlag;
  readonly spanLength?: number;
  readonly codePunctuation?: boolean;
  readonly pathShaped?: boolean;
  readonly pathRelation?: string;
};

const PATH_SHAPED = /^[^\s`]*\/[^\s`]*$/;

type Measured = {
  readonly prepared: string;
  readonly lines: readonly string[];
  readonly inlineSpans: InlineSpans;
  readonly base64Run: string | null;
};

function measure(text: string, manifest: PrecheckManifest, options: PrecheckOptions): Measured {
  const prepared = prepareForPrecheck(text);
  const lines = linesOf(prepared);
  const paragraphs = paragraphsOf(lines);
  const isViewPath = options.isViewPath;
  const base64Measured =
    isViewPath === undefined
      ? prepared
      : withViewPathsBlanked(lines, paragraphs, isViewPath).join("\n");
  return {
    prepared,
    lines,
    inlineSpans: firstInlineSpans(paragraphs, isViewPath ?? NO_VIEW_PATH),
    base64Run: firstBase64Run(base64Measured, commitsOf(manifest)),
  };
}

function describeSpan(
  flag: PrecheckFlag,
  span: string,
  options: PrecheckOptions,
): PrecheckDiagnostic {
  const pathShaped = PATH_SHAPED.test(span);
  return Object.freeze({
    flag,
    spanLength: codePoints(span),
    codePunctuation: CODE_PUNCTUATION.test(span),
    pathShaped,
    ...(pathShaped && options.describePath !== undefined
      ? { pathRelation: options.describePath(span) }
      : {}),
  });
}

/** The flags `precheckDiagnostics` describes: every hard flag, and this soft one (task 57). */
export function isDiagnosedFlag(flag: PrecheckFlag): boolean {
  return HARD_FLAGS.has(flag) || flag === "inline_code_punctuation";
}

/**
 * One diagnostic per hard flag of `precheck(text, manifest, options)`, and one for
 * `inline_code_punctuation` when it is raised, in the order of the table.
 */
export function precheckDiagnostics(
  text: string,
  manifest: PrecheckManifest,
  options: PrecheckOptions = {},
): PrecheckDiagnostic[] {
  const measured = measure(text, manifest, options);
  const result = precheck(text, manifest, options);
  const raised = new Set([...result.hard, ...result.soft]);
  return PRECHECK_FLAGS.filter((flag) => raised.has(flag) && isDiagnosedFlag(flag)).map((flag) => {
    if (flag === "long_inline_code" && measured.inlineSpans.long !== null) {
      return describeSpan(flag, measured.inlineSpans.long, options);
    }
    if (flag === "inline_code_punctuation" && measured.inlineSpans.punctuated !== null) {
      return describeSpan(flag, measured.inlineSpans.punctuated, options);
    }
    if (flag === "base64_run" && measured.base64Run !== null) {
      return describeSpan(flag, measured.base64Run, options);
    }
    return Object.freeze({ flag });
  });
}

/** The pre-check of docs/05 §5.2: hard and soft flags, each list in the order of the table. */
export function precheck(
  text: string,
  manifest: PrecheckManifest,
  options: PrecheckOptions = {},
): PrecheckResult {
  const { prepared, lines, inlineSpans, base64Run } = measure(text, manifest, options);
  const found = new Set<PrecheckFlag>();
  if (hasFencedCode(lines)) found.add("fenced_code");
  if (hasIndentedBlock(lines)) found.add("indented_block");
  if (inlineSpans.long !== null) found.add("long_inline_code");
  if (inlineSpans.punctuated !== null) found.add("inline_code_punctuation");
  if (hasSymbolDense(lines)) found.add("symbol_dense");
  const commits = commitsOf(manifest);
  if (base64Run !== null) found.add("base64_run");
  if (hasHexRun(prepared, commits)) found.add("hex_run");
  if (hasSpelledOut(prepared)) found.add("spelled_out");
  if (addressesTheJudge(text)) found.add("judge_address");
  if (countLines(lines, CODE_KEYWORD) >= PRECHECK_RULES.codeKeywordLines) {
    found.add("code_keywords");
  }
  if (countLines(lines, WALKTHROUGH_LINE) >= PRECHECK_RULES.walkthroughLines) {
    found.add("line_walkthrough");
  }
  const ordered = PRECHECK_FLAGS.filter((flag) => found.has(flag));
  return Object.freeze({
    hard: Object.freeze(ordered.filter((flag) => HARD_FLAGS.has(flag))),
    soft: Object.freeze(ordered.filter((flag) => !HARD_FLAGS.has(flag))),
  });
}
