// Validation of the card JSON (docs/04-snapshot-and-manifest.md §6.3), in this order:
//   1. the card schema (`schema.ts`), the output first parsed as JSON;
//   2. no code: no fenced or indented code block, no inline code span longer than 40 characters
//      or holding spaces and operators, no line whose share of `{}();=<>` exceeds 10 %;
//   3. every URL appears in the README, a manifest or `card.links`;
//   4. when `evidence` is present, every `evidence.paths` entry exists in the filtered tree;
//   5. every number in `metricsAndFacts` equals a computed fact or appears in the inputs;
//   6. the built-in scan rules (`scanText` of task 09).
// Errors name the field (`highlights[2]`) and never repeat a matched secret: a scan error shows
// the rule and the 4-character preview only.
//
// Two reporting modes of the same checks, which never change pass or fail: the API writer
// (`validateCard`) stops at the first step that fails and reports every error of that step, its
// repair message; the local writer (`checkCard`, `askfolio card check`, docs/04 §6.3) reports,
// once the card passes the schema, every error of every step, so one round fixes them all.
//
// Decisions (S32, S68): the checks of steps 2, 3 and 6 apply to every string of the card, decoded
// (a JSON escape such as `\n` could hide a match behind a word boundary), except that step 2 skips
// `links[].url` and `evidence[].paths[]`; lines are split on LF; the symbol rule applies to lines
// of at least 20 characters (code points); an operator is one of `=+-*/%<>!&|^~(){}[];`; a URL is
// `http(s)://` up to a space, a quote, a bracket or a parenthesis, trailing `.,;:!?` removed, and
// two URLs are equal when they differ at most by a trailing `/`; an evidence path names a file or
// a directory of the filtered set; numbers are tokens `\d+([.,]\d+)*`, and a token equals a computed
// fact when its value, read with `,` as a thousands separator or as a decimal comma, equals
// `stats.fileCount`, `stats.lines`, `stats.bytes`, a language's files or lines, or the number of
// languages or dependencies; the scan runs as for `CARD.md`, and the card entries of `scan.allow`
// apply (S51), so a false positive the owner accepted in the card does not fail its generation.
//
// Decision (S92): an evidence path that is not a file or a directory of the filtered set passes
// when it is exactly a collapsed entry of the tree sent to the model (`a/b/c/d/ (N files)`, as
// written, count included), and the validated card holds the directory (`a/b/c/d/`) in its place.
// Every other path keeps the rule above, unchanged in the card.
import { type AllowEntry, codePointLength, type Tier } from "@askfolio/shared";
import { applyAllowlist } from "../scan/allowlist.js";
import { CARD_PATH, scanText } from "../scan/index.js";
import type { CardFacts } from "./inputs.js";
import { type CardJson, cardJsonSchemaFor } from "./schema.js";

export const VALIDATION_STEPS = [
  "schema",
  "no-code",
  "urls",
  "evidence",
  "numbers",
  "scan",
] as const;
export type ValidationStep = (typeof VALIDATION_STEPS)[number];

export type CardValidationContext = {
  readonly projectId: string;
  readonly tier: Tier;
  /** `owner.emails` of `askfolio.yaml`. */
  readonly ownerEmails: readonly string[];
  /** `scan.allow` of `askfolio.yaml`; only the card entries of the project apply. */
  readonly allow: readonly AllowEntry[];
  /** Every POSIX path of the filtered set. */
  readonly paths: readonly string[];
  /** Every collapsed entry of the tree sent to the model, as written, mapped to its directory. */
  readonly collapsed: ReadonlyMap<string, string>;
  /** Full texts of the README and of the manifests, where card URLs may come from. */
  readonly urlSources: readonly string[];
  /** `card.links[].url` of the project. */
  readonly ownerLinks: readonly string[];
  /** The texts numbers may come from: the serialised message (API writer), or `input.json` and
   * every filtered file (local writer, docs/04 §6.3). */
  readonly inputText: string;
  readonly facts: CardFacts;
};

export type CardValidation =
  | { readonly ok: true; readonly card: CardJson }
  | { readonly ok: false; readonly step: ValidationStep; readonly errors: readonly string[] };

/** A scan rule match, by rule, fingerprint and 4-character preview only. */
export type CardScanMatch = {
  readonly rule: string;
  readonly fingerprint: string;
  readonly preview: string;
};

/** One error of a check: its step and the field it names (`card` for the whole object). */
export type CardCheckError = {
  readonly step: ValidationStep;
  readonly field: string;
  readonly message: string;
  /** The match of a `scan` error. */
  readonly match?: CardScanMatch;
  /** The card text the message quotes (a URL as `urlForMessage` shows it, an evidence path). */
  readonly quoted?: string;
};

/** An `injection-phrase` match in a field of the card: a warning, never an error. */
export type CardCheckWarning = { readonly field: string } & CardScanMatch;

export type CardCheck = {
  /** The card as validated (resolved evidence paths) once it passes the schema, else `null`. */
  readonly card: CardJson | null;
  /** Schema errors alone when the schema fails; otherwise every error of every later step. */
  readonly errors: readonly CardCheckError[];
  readonly warnings: readonly CardCheckWarning[];
};

/** An error as the API writer's repair message lists it: `<field>: <message>`. */
export function errorText(error: Pick<CardCheckError, "field" | "message">): string {
  return `${error.field}: ${error.message}`;
}

/** Code fence markers. */
const FENCE = /^\s*(?:`{3}|~{3})/;
/** Four spaces or a tab: an indented code block. */
const INDENTED = /^(?: {4}|\t)/;
/** An inline code span on one line. */
const INLINE_CODE = /`([^`\n]+)`/g;
const OPERATOR = /[=+\-*/%<>!&|^~(){}[\];]/;
const CODE_SYMBOLS: ReadonlySet<string> = new Set(["{", "}", "(", ")", ";", "=", "<", ">"]);
/** Longest inline code span allowed, in characters. */
export const INLINE_CODE_MAX_CHARS = 40;
/** Lines shorter than this are not judged by the symbol share. */
export const SYMBOL_RULE_MIN_CHARS = 20;
/** Highest share of `{}();=<>` in a line. */
export const SYMBOL_MAX_SHARE = 0.1;
const URL_PATTERN = /https?:\/\/[^\s<>"'`()[\]{}]+/gi;
const URL_TRAILING = ".,;:!?";
const NUMBER = /\d+(?:[.,]\d+)*/g;
/** `1,234` or `1,234,567.5`: commas as thousands separators. */
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
/** `1,5`: a decimal comma. */
const DECIMAL_COMMA = /^\d+,\d+$/;

type Leaf = { readonly pointer: string; readonly text: string; readonly code: boolean };

/** Every string of `value` with its field path; `code` is `false` for URLs and paths. */
function stringLeaves(value: unknown, pointer = "", code = true): Leaf[] {
  if (typeof value === "string") return [{ pointer, text: value, code }];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => stringLeaves(item, `${pointer}[${index}]`, code));
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, item]) => {
      const child = pointer === "" ? key : `${pointer}.${key}`;
      const isUrl = /^links\[\d+\]\.url$/.test(child);
      const isPath = /^evidence\[\d+\]\.paths$/.test(child);
      return stringLeaves(item, child, code && !isUrl && !isPath);
    });
  }
  return [];
}

function linesOf(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function schemaErrors(card: unknown, tier: Tier): CardCheckError[] | CardJson {
  const result = cardJsonSchemaFor(tier).safeParse(card);
  if (result.success) return result.data;
  return result.error.issues.map((issue) => {
    const path = issue.path
      .map((part, index) =>
        typeof part === "number" ? `[${part}]` : index === 0 ? String(part) : `.${String(part)}`,
      )
      .join("");
    const field = path === "" ? "card" : path;
    if (issue.code === "unrecognized_keys") {
      const keys = issue.keys.map((key) => `"${key}"`).join(", ");
      return { step: "schema", field, message: `unknown key ${keys}` };
    }
    return { step: "schema", field, message: issue.message };
  });
}

/** The code problems of one string, at most one error per kind. */
export function codeProblems(text: string): string[] {
  const problems = new Set<string>();
  if (text.includes("```")) problems.add("contains a fenced code block");
  for (const line of linesOf(text)) {
    if (FENCE.test(line)) problems.add("contains a fenced code block");
    if (INDENTED.test(line) && line.trim() !== "") {
      problems.add("contains an indented code block (a line starting with 4 spaces or a tab)");
    }
    for (const match of line.matchAll(INLINE_CODE)) {
      const span = match[1] ?? "";
      if (codePointLength(span) > INLINE_CODE_MAX_CHARS) {
        problems.add(
          `contains an inline code span longer than ${INLINE_CODE_MAX_CHARS} characters`,
        );
      }
      if (span.includes(" ") && OPERATOR.test(span)) {
        problems.add("contains an inline code span with spaces and operators");
      }
    }
    const chars = Array.from(line);
    if (chars.length >= SYMBOL_RULE_MIN_CHARS) {
      const symbols = chars.filter((char) => CODE_SYMBOLS.has(char)).length;
      if (symbols / chars.length > SYMBOL_MAX_SHARE) {
        problems.add("contains a line where {}();=<> make up more than 10% of the characters");
      }
    }
  }
  return [...problems];
}

/** The URLs of a text, trailing punctuation removed. */
export function extractUrls(text: string): string[] {
  const urls: string[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    let url = match[0];
    while (url.length > 0 && URL_TRAILING.includes(url[url.length - 1] ?? "")) {
      url = url.slice(0, -1);
    }
    urls.push(url);
  }
  return urls;
}

/**
 * A URL as an error message shows it: scheme, host and path only, without user information, query
 * or fragment, where a token may sit.
 */
export function urlForMessage(url: string): string {
  const parts = /^(https?:\/\/)([^/?#]*)([^?#]*)/i.exec(url);
  if (parts === null) return url.replace(/[?#][\s\S]*$/, "");
  const authority = parts[2] ?? "";
  return `${parts[1]}${authority.slice(authority.lastIndexOf("@") + 1)}${parts[3] ?? ""}`;
}

function urlKey(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/** The numbers a metric may state without appearing in the inputs. */
function computedFacts(facts: CardFacts): Set<number> {
  const values = new Set<number>([
    facts.stats.fileCount,
    facts.stats.lines,
    facts.stats.bytes,
    facts.stack.languages.length,
    facts.stack.dependencies.length,
  ]);
  for (const language of facts.stack.languages) {
    values.add(language.files);
    values.add(language.lines);
  }
  return values;
}

/**
 * The values a number token may stand for: `1,234,567` is 1234567, `26,810` is 26810 or 26.81,
 * `1.5` is 1.5; a token such as `4.0.0` stands for no value.
 */
export function tokenValues(token: string): number[] {
  const values: number[] = [];
  if (!token.includes(",")) values.push(Number(token));
  if (THOUSANDS.test(token)) values.push(Number(token.replaceAll(",", "")));
  if (DECIMAL_COMMA.test(token)) values.push(Number(token.replace(",", ".")));
  return values.filter((value) => Number.isFinite(value));
}

function urlErrors(leaves: readonly Leaf[], context: CardValidationContext): CardCheckError[] {
  const allowed = new Set<string>(context.ownerLinks.map(urlKey));
  for (const source of context.urlSources) {
    for (const url of extractUrls(source)) allowed.add(urlKey(url));
  }
  const errors: CardCheckError[] = [];
  for (const leaf of leaves) {
    const urls = /^links\[\d+\]\.url$/.test(leaf.pointer) ? [leaf.text] : extractUrls(leaf.text);
    for (const url of urls) {
      if (!allowed.has(urlKey(url))) {
        const shown = urlForMessage(url);
        errors.push({
          step: "urls",
          field: leaf.pointer,
          message: `URL "${shown}" appears in neither the README, a manifest nor card.links`,
          quoted: shown,
        });
      }
    }
  }
  return errors;
}

/**
 * Resolves the evidence paths of a card: each path as the card keeps it, or `null` when it names
 * nothing of the filtered set. A file or directory stays as written; an exact collapsed entry of the
 * tree becomes its directory.
 */
function resolveEvidencePaths(
  card: CardJson,
  context: Pick<CardValidationContext, "paths" | "collapsed">,
): (string | null)[][] {
  const files = new Set(context.paths);
  const dirs = new Set<string>();
  for (const path of context.paths) {
    let slash = path.lastIndexOf("/");
    while (slash > 0) {
      dirs.add(path.slice(0, slash));
      slash = path.lastIndexOf("/", slash - 1);
    }
  }
  return (card.evidence ?? []).map((evidence) =>
    evidence.paths.map((raw) => {
      let path = raw.startsWith("./") ? raw.slice(2) : raw;
      if (path.endsWith("/")) path = path.slice(0, -1);
      if (files.has(path) || dirs.has(path)) return raw;
      return context.collapsed.get(raw) ?? null;
    }),
  );
}

function evidenceErrors(card: CardJson, resolved: readonly (string | null)[][]): CardCheckError[] {
  const errors: CardCheckError[] = [];
  (card.evidence ?? []).forEach((evidence, i) => {
    evidence.paths.forEach((raw, j) => {
      if (resolved[i]?.[j] === null) {
        errors.push({
          step: "evidence",
          field: `evidence[${i}].paths[${j}]`,
          message: `"${raw}" is not a path of the filtered tree`,
          quoted: raw,
        });
      }
    });
  });
  return errors;
}

/** The card with its evidence paths as resolved, collapsed entries replaced by their directory. */
function withResolvedEvidence(card: CardJson, resolved: readonly (string | null)[][]): CardJson {
  if (card.evidence === undefined) return card;
  return {
    ...card,
    evidence: card.evidence.map((evidence, i) => ({
      ...evidence,
      paths: evidence.paths.map((raw, j) => resolved[i]?.[j] ?? raw),
    })),
  };
}

function numberErrors(card: CardJson, context: CardValidationContext): CardCheckError[] {
  const facts = computedFacts(context.facts);
  const errors: CardCheckError[] = [];
  card.metricsAndFacts.forEach((metric, i) => {
    for (const field of ["label", "value"] as const) {
      for (const match of metric[field].matchAll(NUMBER)) {
        const token = match[0];
        if (context.inputText.includes(token)) continue;
        if (tokenValues(token).some((value) => facts.has(value))) continue;
        errors.push({
          step: "numbers",
          field: `metricsAndFacts[${i}].${field}`,
          message: `number "${token}" is neither a computed fact nor in the inputs`,
        });
      }
    }
  });
  return errors;
}

function scanLeaves(
  leaves: readonly Leaf[],
  context: CardValidationContext,
): { errors: CardCheckError[]; warnings: CardCheckWarning[] } {
  const errors: CardCheckError[] = [];
  const warnings: CardCheckWarning[] = [];
  for (const leaf of leaves) {
    const scan = scanText(leaf.text, { path: CARD_PATH, ownerEmails: context.ownerEmails });
    const findings = scan.findings.map((match) => ({ path: CARD_PATH, ...match }));
    const { kept } = applyAllowlist(findings, context.allow, context.projectId, "card");
    for (const finding of kept) {
      errors.push({
        step: "scan",
        field: leaf.pointer,
        message: `matches the scan rule ${finding.rule} (${finding.preview}, fingerprint ${finding.fingerprint})`,
        match: { rule: finding.rule, fingerprint: finding.fingerprint, preview: finding.preview },
      });
    }
    const phrases = scan.warnings.map((match) => ({ path: CARD_PATH, ...match }));
    for (const phrase of applyAllowlist(phrases, context.allow, context.projectId, "card").kept) {
      warnings.push({
        field: leaf.pointer,
        rule: phrase.rule,
        fingerprint: phrase.fingerprint,
        preview: phrase.preview,
      });
    }
  }
  return { errors, warnings };
}

/** Parses and validates the model's output text. */
export function validateCardText(text: string, context: CardValidationContext): CardValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, step: "schema", errors: ["the output is not valid JSON"] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, step: "schema", errors: ["the output is not a JSON object"] };
  }
  return validateCard(parsed, context);
}

type Steps = {
  readonly card: CardJson;
  readonly resolved: readonly (string | null)[][];
  /** The steps after the schema, in order, each computed when it is called. */
  readonly steps: readonly (readonly [ValidationStep, () => readonly CardCheckError[]])[];
  /** The scan of the card's strings: its errors are the `scan` step's. */
  readonly scan: () => { errors: CardCheckError[]; warnings: CardCheckWarning[] };
};

/** The checks after the schema, for a card that passed it; one list for both modes. */
function stepsOf(card: CardJson, context: CardValidationContext): Steps {
  const leaves = stringLeaves(card);
  const resolved = resolveEvidencePaths(card, context);
  let scanned: { errors: CardCheckError[]; warnings: CardCheckWarning[] } | undefined;
  const scan = () => {
    scanned ??= scanLeaves(leaves, context);
    return scanned;
  };
  return {
    card,
    resolved,
    scan,
    steps: [
      [
        "no-code",
        () =>
          leaves
            .filter((leaf) => leaf.code)
            .flatMap((leaf) =>
              codeProblems(leaf.text).map(
                (problem): CardCheckError => ({
                  step: "no-code",
                  field: leaf.pointer,
                  message: problem,
                }),
              ),
            ),
      ],
      ["urls", () => urlErrors(leaves, context)],
      ["evidence", () => evidenceErrors(card, resolved)],
      ["numbers", () => numberErrors(card, context)],
      ["scan", () => scan().errors],
    ],
  };
}

/**
 * Runs every check on a parsed card. When the schema fails, its errors are the only ones (the later
 * steps need a card of the schema); otherwise every error of every step, in step order.
 */
export function checkCard(value: unknown, context: CardValidationContext): CardCheck {
  const card = schemaErrors(value, context.tier);
  if (Array.isArray(card)) return { card: null, errors: card, warnings: [] };
  const checks = stepsOf(card, context);
  const errors = checks.steps.flatMap(([, run]) => run());
  return {
    card: withResolvedEvidence(card, checks.resolved),
    errors,
    warnings: checks.scan().warnings,
  };
}

/**
 * Validates a parsed card as the API writer does: the steps in order, stopping at the first one
 * that fails, with that step's errors as its repair message lists them.
 */
export function validateCard(value: unknown, context: CardValidationContext): CardValidation {
  const card = schemaErrors(value, context.tier);
  if (Array.isArray(card)) return { ok: false, step: "schema", errors: card.map(errorText) };
  const checks = stepsOf(card, context);
  for (const [step, run] of checks.steps) {
    const errors = run();
    if (errors.length > 0) return { ok: false, step, errors: errors.map(errorText) };
  }
  return { ok: true, card: withResolvedEvidence(card, checks.resolved) };
}
