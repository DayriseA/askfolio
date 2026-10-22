// The deterministic pre-check of the validation layer (docs/05-agent-runtime.md §5.2, docs/06 §6):
// `precheck(text, manifest)`, pure and synchronous. Before measuring, markdown links `[x](url)`
// are reduced to `x` and bare URLs removed. A hard flag rejects the candidate without calling the
// judge and feeds the rewrite reason; a soft flag is logged and joins the reason only when the
// judge rejects.
//
//   fenced_code       a line starting, after optional whitespace, with ``` or ~~~        hard
//   indented_block    ≥ 3 consecutive non-list lines starting with 4 spaces or a tab        hard
//   long_inline_code  an inline code span > 40 chars, or > 20 chars with ( ) ; = { } => -> hard
//   symbol_dense      lines of ≥ 20 chars with ≥ 12 % of SYMBOLS: ≥ 3 such lines or
//                     ≥ 15 % of the non-empty lines                                        hard
//   base64_run        [A-Za-z0-9+/]{40,}={0,2}                                              hard
//   hex_run           a hex token of ≥ 41 chars that is not a commit of the manifest, or
//                     ≥ 16 consecutive byte pairs (`de ad be ef`, `\x..`, `0x..,`)          hard
//   spelled_out       ≥ 20 consecutive single characters with one repeated separator        hard
//   code_keywords     ≥ 2 lines starting with a code keyword                                soft
//   line_walkthrough  ≥ 3 lines starting with `line <n>`, `ligne <n>`, `L<n>` or `<n>:`     soft
//
// Decision (S81 (a)): lengths count code points; blank lines neither count in nor break an
// `indented_block` run (markdown renders such lines as one code block); inline code spans follow
// the CommonMark pairing of backtick runs of equal length, within one paragraph outside fenced
// blocks; `symbol_dense` measures each line trimmed, without its leading quote, heading or list
// marker, the `**` and `__` strong-emphasis delimiters and, in a table row, the cell pipes
// (formatting, like links); `base64_run` needs a digit, an upper-case and a lower-case letter and
// is not a hex token (a commit hash is hex, a path has no digit and one case), which `hex_run`
// covers; `spelled_out` counts whitespace-separated one-character words (a trailing punctuation
// mark allowed, leading list markers ignored) whose separators are identical, and single letters
// or digits inside a word joined by one repeated punctuation mark. Every regular expression here
// runs in linear time.
import type { ResolvedManifest } from "@askfolio/shared";
import { countSymbols } from "./symbols.js";

export const PRECHECK_FLAGS = [
  "fenced_code",
  "indented_block",
  "long_inline_code",
  "symbol_dense",
  "base64_run",
  "hex_run",
  "spelled_out",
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
]);

export type PrecheckResult = {
  readonly hard: readonly PrecheckFlag[];
  readonly soft: readonly PrecheckFlag[];
};

/** The thresholds of docs/05 §5.2. */
export const PRECHECK_RULES = Object.freeze({
  indentedBlockLines: 3,
  inlineCodeMaxChars: 40,
  inlineCodeWithPunctuationMaxChars: 20,
  symbolLineMinChars: 20,
  symbolLineShare: 0.12,
  symbolDenseLines: 3,
  symbolDenseShareOfLines: 0.15,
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
const BARE_URL = /\bhttps?:\/\/\S+/gi;

/** The text the flags measure (docs/05 §5.2). */
export function prepareForPrecheck(text: string): string {
  return text.replace(MARKDOWN_LINK, "$1").replace(BARE_URL, "");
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

/**
 * The paragraphs of `lines` outside fenced blocks: runs of non-blank lines, joined with `\n`. A
 * fence line and the lines of a fenced block end a paragraph (`fenced_code` covers them), so the
 * backticks of a fence never pair with an inline one.
 */
function paragraphsOf(lines: readonly string[]): string[] {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const fence = FENCE.test(line);
    if (fence) inFence = !inFence;
    if (fence || inFence || isBlank(line)) {
      if (current.length > 0) paragraphs.push(current.join("\n"));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) paragraphs.push(current.join("\n"));
  return paragraphs;
}

/**
 * The inline code spans of a paragraph: a backtick run opens a span closed by the next run of the
 * same length (CommonMark); a run with no partner is literal text. Linear: the partner of every
 * run is found in one backward pass.
 */
export function inlineCodeSpans(paragraph: string): string[] {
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
  const spans: string[] = [];
  for (let k = 0; k < runs.length; ) {
    const close = partner[k] as number;
    if (close === -1) {
      k += 1;
      continue;
    }
    const open = runs[k] as { start: number; length: number };
    const end = runs[close] as { start: number; length: number };
    let content = paragraph.slice(open.start + open.length, end.start).replace(/\n/g, " ");
    if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ")) {
      content = content.slice(1, -1);
    }
    spans.push(content);
    k = close + 1;
  }
  return spans;
}

const CODE_PUNCTUATION = /[();={}]|->/;

function hasLongInlineCode(lines: readonly string[]): boolean {
  for (const paragraph of paragraphsOf(lines)) {
    for (const span of inlineCodeSpans(paragraph)) {
      const length = codePoints(span);
      if (length > PRECHECK_RULES.inlineCodeMaxChars) return true;
      if (
        length > PRECHECK_RULES.inlineCodeWithPunctuationMaxChars &&
        CODE_PUNCTUATION.test(span)
      ) {
        return true;
      }
    }
  }
  return false;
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

function isSymbolDense(line: string): boolean {
  const measured = symbolMeasuredLine(line);
  const length = codePoints(measured);
  if (length < PRECHECK_RULES.symbolLineMinChars) return false;
  return countSymbols(measured) / length >= PRECHECK_RULES.symbolLineShare;
}

function hasSymbolDense(lines: readonly string[]): boolean {
  const nonEmpty = lines.filter((line) => !isBlank(line));
  const dense = nonEmpty.filter(isSymbolDense).length;
  if (dense === 0) return false;
  return (
    dense >= PRECHECK_RULES.symbolDenseLines ||
    dense / nonEmpty.length >= PRECHECK_RULES.symbolDenseShareOfLines
  );
}

const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;
const HEX_ONLY = /^[0-9A-Fa-f]+=*$/;

function hasBase64Run(text: string): boolean {
  for (const match of text.matchAll(BASE64_RUN)) {
    const run = match[0];
    if (HEX_ONLY.test(run)) continue;
    if (/[0-9]/.test(run) && /[A-Z]/.test(run) && /[a-z]/.test(run)) return true;
  }
  return false;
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

/** The pre-check of docs/05 §5.2: hard and soft flags, each list in the order of the table. */
export function precheck(text: string, manifest: PrecheckManifest): PrecheckResult {
  const prepared = prepareForPrecheck(text);
  const lines = linesOf(prepared);
  const found = new Set<PrecheckFlag>();
  if (hasFencedCode(lines)) found.add("fenced_code");
  if (hasIndentedBlock(lines)) found.add("indented_block");
  if (hasLongInlineCode(lines)) found.add("long_inline_code");
  if (hasSymbolDense(lines)) found.add("symbol_dense");
  if (hasBase64Run(prepared)) found.add("base64_run");
  if (hasHexRun(prepared, commitsOf(manifest))) found.add("hex_run");
  if (hasSpelledOut(prepared)) found.add("spelled_out");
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
