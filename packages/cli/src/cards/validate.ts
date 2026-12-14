// Validation of the card JSON (docs/04-snapshot-and-manifest.md §6.3, §6.7, docs/07 §2.10), shared
// by `card check` (on the prepared `files/`) and `build` (on the build's own filtered set in
// `work/`), its errors as `card check` reports them. The steps, in the order of their errors:
//   1. `schema`: the card schema (`schema.ts`);
//   2. `code`: no fenced or indented code block, no inline code span longer than 40 characters
//      or holding spaces and operators, no line whose share of `{}();=<>` exceeds 10 %;
//   3. `url`: every URL appears in the README, a manifest or `card.links`;
//   4. `evidence`: when `evidence` is present, every `evidence.paths` entry exists in the filtered
//      tree;
//   5. `number`: every number in `metricsAndFacts` equals a computed fact or appears in the inputs;
//   6. `scan`: the built-in scan rules (`scanText` of `scan/rules.ts`).
// Errors name the field (`highlights[2]`). Once the card passes the schema, every error of every
// step is reported, so one round of the agent fixes them all (`askfolio card check`, docs/04 §6.3).
//
// The checks of steps 2, 3 and 6 apply to every string of the card, decoded
// (a JSON escape such as `\n` could hide a match behind a word boundary), except that step 2 skips
// `links[].url` and `evidence[].paths[]`; lines are split on LF; the symbol rule applies to lines
// of at least 20 characters (code points); an operator is one of `=+-*/%<>!&|^~(){}[];`; a URL is
// `http(s)://` up to a space, a quote, a bracket or a parenthesis, trailing `.,;:!?` removed, and
// two URLs are equal when they differ at most by a trailing `/`; an evidence path names a file or
// a directory of the filtered set; numbers are tokens `\d+([.,]\d+)*`, and a token equals a computed
// fact when its value, read with `,` as a thousands separator or as a decimal comma, equals
// `stats.fileCount`, `stats.lines`, `stats.bytes`, a language's files or lines, or the number of
// languages or dependencies; the scan runs as for `CARD.md`, and the card entries of `scan.allow`
// apply, so a false positive the owner accepted in the card does not fail its checks.
//
// What a message shows of the card's text (docs/07 §2.10, D6), decided in "Masking" below: no URL
// beyond its scheme, host and path; a scan match by rule, fingerprint and 4-character preview
// only, and no text of a field that matched a scan rule in another step's message; nothing that
// holds a term of `card.forbiddenTerms` or matches a pattern of `card.forbiddenPatterns`.
//
// docs/04 §6.3: the texts card URLs may come from are the README and every
// manifest of the filtered set: the build and package manifests of `isBuildManifest` and the
// manifests of §4.2 stage 7 (`isManifest`).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AllowEntry,
  type AskfolioConfig,
  codePointLength,
  linesOf,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import { walk } from "@askfolio/shared/node";
import { isManifest, nameOf, PACKAGE_MANIFESTS } from "../build/filter-rules.js";
import { byteOrder } from "../file-system.js";
import { applyAllowlist } from "../scan/allowlist.js";
import { CARD_PATH, scanText } from "../scan/index.js";
import { type CardFacts, readmePathOf } from "./inputs.js";
import { type CardJson, cardJsonSchemaFor } from "./schema.js";
import {
  holdsForbiddenTerm,
  type LimitMatcher,
  limitMatchers,
  maskedText,
  shownPreview,
  TERM_PLACEHOLDER,
} from "./terms.js";

/** The steps of docs/07 §2.10, in their order. */
export const CHECK_STEPS = [
  "notes",
  "stale",
  "missing",
  "json",
  "schema",
  "code",
  "url",
  "evidence",
  "number",
  "scan",
  "card-scan",
  "size",
  "terms",
] as const;
export type CheckStep = (typeof CHECK_STEPS)[number];

export type CardValidationContext = {
  /** The project's id: the target of its `scan.allow` entries. */
  readonly projectId: string;
  readonly tier: Tier;
  /** `owner.emails` of `askfolio.yaml`. */
  readonly ownerEmails: readonly string[];
  /** `scan.allow` of `askfolio.yaml`; only the card entries of the project apply. */
  readonly allow: readonly AllowEntry[];
  /** Every POSIX path of the filtered set. */
  readonly paths: readonly string[];
  /** Full texts of the README and of the manifests, where card URLs may come from. */
  readonly urlSources: readonly string[];
  /** `card.links[].url` of the project. */
  readonly ownerLinks: readonly string[];
  /**
   * `card.forbiddenTerms` and `card.forbiddenPatterns` of the project (D6): an error never quotes
   * a text they forbid (the masking replaces it); they are checked on the rendered card.
   */
  readonly forbiddenTerms: readonly string[];
  readonly forbiddenPatterns: readonly string[];
  /** The texts numbers may come from: `input.json` and every filtered file (docs/04 §6.3). */
  readonly inputText: string;
  readonly facts: CardFacts;
};

/** The `scan.allow` entry that would accept a finding of the card (docs/04 §5.4). */
export type AllowSuggestion = {
  readonly target: string;
  readonly path: string;
  readonly rule: string;
  readonly fingerprint: string;
  readonly reason: "<why>";
};

export type CheckError = {
  readonly step: CheckStep;
  /** The field the error names; `card` for the whole object; `null` for `stale` and `missing`. */
  readonly field: string | null;
  readonly message: string;
  readonly rule?: string;
  readonly fingerprint?: string;
  readonly preview?: string;
  readonly allow?: AllowSuggestion;
};

/** An `injection-phrase` match in the card: reported, never failing. */
export type CheckWarning = {
  readonly step: "scan";
  readonly field: string;
  readonly message: string;
  readonly rule: string;
  readonly fingerprint: string;
  readonly preview: string;
};

export type CardCheck = {
  /** The card as the schema parsed it once it passes the schema, else `null`. */
  readonly card: CardJson | null;
  /** Schema errors alone when the schema fails; otherwise every error of every later step. */
  readonly errors: readonly CheckError[];
  readonly warnings: readonly CheckWarning[];
};

/**
 * An error of the `code`, `url`, `evidence` or `number` step before masking: `quoted` is the card
 * text its message quotes (a URL as `urlForMessage` shows it, an evidence path, a number).
 */
type Found = {
  readonly step: CheckStep;
  readonly field: string;
  readonly message: string;
  readonly quoted?: string;
};

export function allowFor(id: string, rule: string, fingerprint: string): AllowSuggestion {
  return { target: id, path: CARD_PATH, rule, fingerprint, reason: "<why>" };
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
const INLINE_CODE_MAX_CHARS = 40;
/** Lines shorter than this are not judged by the symbol share. */
const SYMBOL_RULE_MIN_CHARS = 20;
/** Highest share of `{}();=<>` in a line. */
const SYMBOL_MAX_SHARE = 0.1;
const URL_PATTERN = /https?:\/\/[^\s<>"'`()[\]{}]+/gi;
const URL_TRAILING = ".,;:!?";
const NUMBER = /\d+(?:[.,]\d+)*/g;
/** `1,234` or `1,234,567.5`: commas as thousands separators. */
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
/** `1,5`: a decimal comma. */
const DECIMAL_COMMA = /^\d+,\d+$/;

export type Leaf = { readonly pointer: string; readonly text: string; readonly code: boolean };

/** Every string of `value` with its field path; `code` is `false` for URLs and paths. */
export function stringLeaves(value: unknown, pointer = "", code = true): Leaf[] {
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

function schemaErrors(
  card: unknown,
  tier: Tier,
  terms: readonly LimitMatcher[],
): CheckError[] | CardJson {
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
      const keys = issue.keys.map((key) => shownKey(key, terms)).join(", ");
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

/** The `code` errors of the strings of the card that are not URLs or paths. */
function codeErrors(leaves: readonly Leaf[]): Found[] {
  return leaves
    .filter((leaf) => leaf.code)
    .flatMap((leaf) =>
      codeProblems(leaf.text).map(
        (problem): Found => ({ step: "code", field: leaf.pointer, message: problem }),
      ),
    );
}

function urlErrors(leaves: readonly Leaf[], context: CardValidationContext): Found[] {
  const allowed = new Set<string>(context.ownerLinks.map(urlKey));
  for (const source of context.urlSources) {
    for (const url of extractUrls(source)) allowed.add(urlKey(url));
  }
  const errors: Found[] = [];
  for (const leaf of leaves) {
    const urls = /^links\[\d+\]\.url$/.test(leaf.pointer) ? [leaf.text] : extractUrls(leaf.text);
    for (const url of urls) {
      if (!allowed.has(urlKey(url))) {
        const shown = urlForMessage(url);
        errors.push({
          step: "url",
          field: leaf.pointer,
          message: `URL "${shown}" appears in neither the README, a manifest nor card.links`,
          quoted: shown,
        });
      }
    }
  }
  return errors;
}

/** An error for every evidence path that names neither a file nor a directory of the filtered set. */
function evidenceErrors(card: CardJson, paths: readonly string[]): Found[] {
  const files = new Set(paths);
  const dirs = new Set<string>();
  for (const path of paths) {
    let slash = path.lastIndexOf("/");
    while (slash > 0) {
      dirs.add(path.slice(0, slash));
      slash = path.lastIndexOf("/", slash - 1);
    }
  }
  const errors: Found[] = [];
  (card.evidence ?? []).forEach((evidence, i) => {
    evidence.paths.forEach((raw, j) => {
      let path = raw.startsWith("./") ? raw.slice(2) : raw;
      if (path.endsWith("/")) path = path.slice(0, -1);
      if (files.has(path) || dirs.has(path)) return;
      errors.push({
        step: "evidence",
        field: `evidence[${i}].paths[${j}]`,
        message: `"${raw}" is not a path of the filtered tree`,
        quoted: raw,
      });
    });
  });
  return errors;
}

function numberErrors(card: CardJson, context: CardValidationContext): Found[] {
  const facts = computedFacts(context.facts);
  const errors: Found[] = [];
  card.metricsAndFacts.forEach((metric, i) => {
    for (const field of ["label", "value"] as const) {
      for (const match of metric[field].matchAll(NUMBER)) {
        const token = match[0];
        if (context.inputText.includes(token)) continue;
        if (tokenValues(token).some((value) => facts.has(value))) continue;
        errors.push({
          step: "number",
          field: `metricsAndFacts[${i}].${field}`,
          message: `number "${token}" is neither a computed fact nor in the inputs`,
          quoted: token,
        });
      }
    }
  });
  return errors;
}

/**
 * The `scan` errors and the warnings of the card's strings: a match by rule, fingerprint and
 * preview, with the `scan.allow` entry that would accept it.
 */
function scanLeaves(
  leaves: readonly Leaf[],
  context: CardValidationContext,
  terms: readonly LimitMatcher[],
): { errors: (CheckError & { readonly field: string })[]; warnings: CheckWarning[] } {
  const errors: (CheckError & { readonly field: string })[] = [];
  const warnings: CheckWarning[] = [];
  for (const leaf of leaves) {
    const scan = scanText(leaf.text, { path: CARD_PATH, ownerEmails: context.ownerEmails });
    const findings = scan.findings.map((match) => ({ path: CARD_PATH, ...match }));
    const { kept } = applyAllowlist(findings, context.allow, context.projectId, "card");
    for (const { rule, fingerprint, preview: matched } of kept) {
      const preview = shownPreview(matched, leaf.text, terms);
      errors.push({
        step: "scan",
        field: leaf.pointer,
        message: `${rule} ${fingerprint} ${preview}`,
        rule,
        fingerprint,
        preview,
        allow: allowFor(context.projectId, rule, fingerprint),
      });
    }
    const phrases = scan.warnings.map((match) => ({ path: CARD_PATH, ...match }));
    const accepted = applyAllowlist(phrases, context.allow, context.projectId, "card").kept;
    for (const { rule, fingerprint, preview: matched } of accepted) {
      const preview = shownPreview(matched, leaf.text, terms);
      warnings.push({
        step: "scan",
        field: leaf.pointer,
        message: `${rule} ${fingerprint} ${preview}`,
        rule,
        fingerprint,
        preview,
      });
    }
  }
  return { errors, warnings };
}

// Masking (docs/07 §2.10, D6): what a message shows of the card's text. A scan preview is masked
// where it is taken (`shownPreview`: not shown when the field holds a term, or when it is part of
// one); a key and a quoted text are masked here.

/** A key of the card as `unknown key` shows it: quoted, or the placeholder when it holds a term. */
function shownKey(key: string, terms: readonly LimitMatcher[]): string {
  const shown = maskedText(key, terms);
  return shown === key ? `"${key}"` : shown;
}

/**
 * An error as a message may show it. A text it quotes from a field that matched a scan rule
 * (`matched`: the fields of the card's `scan` errors) is not repeated: only the scan error shows
 * that match. Nor is a quoted text that holds a term of `card.forbiddenTerms` or matches a pattern
 * of `card.forbiddenPatterns`.
 */
function shown(
  error: Found,
  matched: ReadonlySet<string>,
  terms: readonly LimitMatcher[],
): CheckError {
  const quoted = error.quoted ?? "";
  const message =
    // A `number` error is not masked for a scan match (its message stays as written); a
    // forbidden term in it still is.
    quoted !== "" && error.step !== "number" && matched.has(error.field)
      ? error.message.split(quoted).join("[not shown: the field matches a scan rule]")
      : quoted !== "" && holdsForbiddenTerm(quoted, terms)
        ? error.message.split(quoted).join(TERM_PLACEHOLDER)
        : error.message;
  return { step: error.step, field: error.field, message };
}

/**
 * Runs every check on a parsed card, its errors as `card check` reports them. When the schema
 * fails, its errors are the only ones (the later steps need a card of the schema); otherwise every
 * error of every step, in step order.
 */
export function checkCard(value: unknown, context: CardValidationContext): CardCheck {
  const terms = limitMatchers(context);
  const card = schemaErrors(value, context.tier, terms);
  if (Array.isArray(card)) return { card: null, errors: card, warnings: [] };
  const leaves = stringLeaves(card);
  const scan = scanLeaves(leaves, context, terms);
  const matched = new Set(scan.errors.map((error) => error.field));
  const steps = [
    codeErrors(leaves),
    urlErrors(leaves, context),
    evidenceErrors(card, context.paths),
    numberErrors(card, context),
  ];
  const errors = [...steps.flat().map((error) => shown(error, matched, terms)), ...scan.errors];
  return { card, errors, warnings: scan.warnings };
}

/** Build and package manifests by name (docs/04 §6.3). */
const BUILD_MANIFEST_NAMES: ReadonlySet<string> = new Set([
  ...PACKAGE_MANIFESTS,
  "pom.xml",
  "Dockerfile",
  "Makefile",
  "tsconfig.json",
]);

/**
 * `true` for a build or package manifest of docs/04 §6.3: the names above, `build.gradle*`,
 * `*.csproj`, `docker-compose*.yml` and `.github/workflows/*.yml`.
 */
export function isBuildManifest(path: string): boolean {
  const segments = path.split("/");
  const name = segments[segments.length - 1] ?? "";
  if (BUILD_MANIFEST_NAMES.has(name)) return true;
  if (name.startsWith("build.gradle") || name.endsWith(".csproj")) return true;
  if (name.startsWith("docker-compose") && name.endsWith(".yml")) return true;
  return (
    segments.length === 3 &&
    segments[0] === ".github" &&
    segments[1] === "workflows" &&
    name.endsWith(".yml")
  );
}

/**
 * The full texts card URLs may come from (§6.3): the README and every manifest of the filtered set
 * (the build and package manifests and those of §4.2 stage 7), in path order.
 */
export async function urlSourcesOf(
  paths: readonly string[],
  readmePath: string | null,
  read: (path: string) => Promise<string>,
): Promise<string[]> {
  const urlSources: string[] = [];
  for (const path of paths) {
    const name = nameOf(path);
    if (path === readmePath || isBuildManifest(path) || isManifest(name)) {
      urlSources.push(await read(path));
    }
  }
  return urlSources;
}

/** The files of a filtered set: every regular file under `filesDir`, by POSIX path in byte order. */
export async function filteredPaths(filesDir: string): Promise<string[]> {
  return (await walk(filesDir))
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.relative.toString("utf8"))
    .sort(byteOrder);
}

/**
 * The validation context of a card (docs/04 §6.3, §6.7), shared by `card check` (the prepared
 * `files/`) and `build` (the build's own filtered set in `work/`): the filtered set is `paths`
 * under `filesDir`; the number check reads `inputText` (`input.json`), the owner notes and every
 * file of the set, since the agent may read any of them.
 */
export async function localValidationContext(input: {
  readonly project: ProjectConfig;
  readonly config: AskfolioConfig;
  readonly filesDir: string;
  readonly paths: readonly string[];
  readonly inputText: string;
  /** The text of the owner notes (D6), `null` when the project has none. */
  readonly notesText: string | null;
  readonly facts: CardFacts;
}): Promise<CardValidationContext> {
  const { project, config, filesDir, paths } = input;
  const read = (path: string) => readFile(join(filesDir, ...path.split("/")), "utf8");
  const texts = [input.inputText];
  if (input.notesText !== null) texts.push(input.notesText);
  for (const path of paths) texts.push(await read(path));
  return {
    projectId: project.id,
    tier: project.tier,
    ownerEmails: config.owner.emails,
    allow: config.scan.allow,
    paths,
    urlSources: await urlSourcesOf(paths, readmePathOf(paths), read),
    ownerLinks: (project.card?.links ?? []).map((link) => link.url),
    forbiddenTerms: project.card?.forbiddenTerms ?? [],
    forbiddenPatterns: project.card?.forbiddenPatterns ?? [],
    // Numbers may come from anything the agent received; no number token spans a newline.
    inputText: texts.join("\n"),
    facts: input.facts,
  };
}
