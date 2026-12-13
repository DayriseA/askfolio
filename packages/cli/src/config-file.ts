// `askfolio.yaml` (docs/04-snapshot-and-manifest.md §1): loading with the rules of §1.3, each
// failure printed as `askfolio.yaml:<line>:<col>: <message>` (exit 3, `invalid_config`), and the
// edits of `project add|update|remove` (docs/07-maintainer-cli.md §2.2-2.4).
//
// The file is parsed with the `yaml` Document API and a line counter, so every schema issue of
// `AskfolioConfigSchema` (@askfolio/shared) maps back to a line and column. The rules a schema
// cannot express (source kinds and credentials, local work trees, glob compilation, the profile
// file, owner notes inside a project's repository or equal to the profile) run afterwards, only on
// a file that passed the schema, and before any network access.
//
// Edits are text splices computed from the node ranges of the parsed document: everything outside
// the edited entry stays byte-for-byte as the owner wrote it, comments and alignment included. Each
// edit is re-parsed and checked before it is written.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
  type AskfolioConfig,
  AskfolioConfigSchema,
  type EnvInput,
  type ProjectConfig,
  schemaIssues,
  type Tier,
} from "@askfolio/shared";
import {
  type Document,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  type Pair,
  parseDocument,
  stringify,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { profileIsManifest } from "./build/workspace-manifest.js";
import { notesOverlaps } from "./cards/notes.js";
import { CliError } from "./errors.js";
import { isValidGlob } from "./globs.js";
import { type Output, quoted } from "./output.js";
import { classifySource, isSourceProblem, localSourcePath, localSourceProblem } from "./source.js";
import { CONFIG_FILE, type WorkspacePaths } from "./workspace.js";

/** One validation failure, with its 1-based position in `askfolio.yaml`. */
export type ConfigIssue = { readonly line: number; readonly col: number; readonly message: string };

export function formatConfigIssue(issue: ConfigIssue): string {
  return `${CONFIG_FILE}:${issue.line}:${issue.col}: ${issue.message}`;
}

/** The `invalid_config` error of a list of issues, one line each, in file order. */
export function configError(issues: readonly ConfigIssue[]): CliError {
  const sorted = [...issues].sort((a, b) => a.line - b.line || a.col - b.col);
  return new CliError("invalid_config", sorted.map(formatConfigIssue).join("\n"));
}

/** A parsed `askfolio.yaml`. */
export type ParsedConfig = {
  readonly text: string;
  readonly doc: Document.Parsed;
  readonly lineCounter: LineCounter;
  /** Line ending used by the file, reused for inserted lines. */
  readonly newline: "\n" | "\r\n";
};

/** A parsed `askfolio.yaml` that passed the schema. */
export type LoadedConfig = ParsedConfig & { readonly config: AskfolioConfig };

type Path = readonly PropertyKey[];

/** Messages of the docs/04 §1.3 table, which the shared schema already words as documented. */
const TABLE_MESSAGE =
  /^(?:unknown key |unsupported config version |invalid project id |reserved project id |duplicate project id |ambiguous ref |invalid tier |invalid limit |invalid link URL |invalid notes path |reserved notes path |invalid allow entry #)/;

function parse(text: string): ParsedConfig {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  return { text, doc, lineCounter, newline: text.includes("\r\n") ? "\r\n" : "\n" };
}

function position(parsed: ParsedConfig, offset: number): { line: number; col: number } {
  return parsed.lineCounter.linePos(offset);
}

type Located = { readonly offset: number; readonly missing: string | null };

/**
 * The offset of the node at `path`, or of its deepest existing ancestor. `missing` names the key
 * when only the last element of the path is absent. With `key`, the offset of the last key itself.
 */
function locate(parsed: ParsedConfig, path: Path, key = false): Located {
  let node: unknown = parsed.doc.contents;
  let offset = (node as Node | null)?.range?.[0] ?? 0;
  for (let i = 0; i < path.length; i += 1) {
    const element = path[i];
    const last = i === path.length - 1;
    if (isMap(node)) {
      const pair = findPair(node, String(element));
      if (pair === undefined) {
        return { offset, missing: last && typeof element === "string" ? element : null };
      }
      const keyOffset = (pair.key as Node).range?.[0] ?? offset;
      if (last && key) return { offset: keyOffset, missing: null };
      node = pair.value;
      offset = (node as Node | null)?.range?.[0] ?? keyOffset;
    } else if (isSeq(node) && typeof element === "number") {
      const item = node.items[element];
      if (item === undefined) return { offset, missing: null };
      node = item;
      offset = (item as Node).range?.[0] ?? offset;
    } else {
      return { offset, missing: null };
    }
  }
  return { offset, missing: null };
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((pair) => isScalar(pair.key) && String(pair.key.value) === key) as
    | Pair
    | undefined;
}

/** An issue at the node of `path` (or its deepest existing ancestor). */
export function issueAt(parsed: ParsedConfig, path: Path, message: string): ConfigIssue {
  return { ...position(parsed, locate(parsed, path).offset), message };
}

/** `projects[0].title`-style name of a path. */
function fieldName(path: Path): string {
  let name = "";
  for (const element of path) {
    name +=
      typeof element === "number" ? `[${element}]` : `${name === "" ? "" : "."}${String(element)}`;
  }
  return name;
}

/** `true` when a shared schema message is already worded as the docs/04 §1.3 table says. */
export function isTableMessage(message: string): boolean {
  return TABLE_MESSAGE.test(message);
}

/** The documented wording of a schema issue (docs/04 §1.3), with a fallback for other rules. */
function issueMessage(path: Path, message: string, missing: string | null): string {
  if (TABLE_MESSAGE.test(message)) return message;
  const detail = missing !== null ? `missing key ${quoted(missing)}` : message;
  if (path[0] === "scan" && path[1] === "allow" && typeof path[2] === "number") {
    const field = fieldName(path.slice(3));
    const text =
      missing !== null || field === "" || message.startsWith(`${field} `)
        ? detail
        : `${field} ${detail}`;
    return `invalid allow entry #${path[2] + 1}: ${text}`;
  }
  if (missing !== null || path.length === 0) return detail;
  return `${fieldName(path)}: ${message}`;
}

/** Parses and schema-checks `text`. */
export function parseConfigText(
  text: string,
): { ok: true; loaded: LoadedConfig } | { ok: false; issues: ConfigIssue[] } {
  const parsed = parse(text);
  if (parsed.doc.errors.length > 0) {
    return {
      ok: false,
      issues: parsed.doc.errors.map((error) => ({
        ...position(parsed, error.pos[0]),
        message: (error.message.split("\n")[0] ?? error.message).replace(
          / at line \d+, column \d+:?$/,
          "",
        ),
      })),
    };
  }
  // Resolving aliases can throw (an alias to an anchor that is not defined): a file that cannot be
  // read, reported like the other YAML errors, never an internal error.
  let value: unknown;
  try {
    value = parsed.doc.toJS();
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          ...position(parsed, 0),
          message: (String((error as Error)?.message ?? error).split("\n")[0] ?? "").trim(),
        },
      ],
    };
  }
  const result = AskfolioConfigSchema.safeParse(value);
  if (!result.success) {
    return {
      ok: false,
      issues: schemaIssues(result.error).map((issue) => {
        const unknownKey = issue.message.startsWith("unknown key ");
        const located = locate(parsed, issue.path, unknownKey);
        return {
          ...position(parsed, located.offset),
          message: issueMessage(issue.path, issue.message, located.missing),
        };
      }),
    };
  }
  return { ok: true, loaded: { ...parsed, config: result.data } };
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export type CheckOptions = {
  readonly env: EnvInput;
  readonly output: Output;
  /** `false` for `init`, which creates the profile file when it is missing. */
  readonly checkProfile?: boolean;
};

/**
 * The §1.3 rules beyond the schema: source forms and credentials, local sources that are not git
 * work trees, globs that do not compile, a missing profile file, and owner notes that a project's
 * repository or the profile would publish as a file (`notesOverlaps`, D6): a fault of the
 * workspace, reported whatever project the command selects.
 */
export async function checkConfig(
  loaded: LoadedConfig,
  root: string,
  options: CheckOptions,
): Promise<ConfigIssue[]> {
  const issues: ConfigIssue[] = [];
  const at = (path: Path, message: string) =>
    issues.push({ ...position(loaded, locate(loaded, path).offset), message });
  const { config } = loaded;

  for (const [index, project] of config.projects.entries()) {
    const source = classifySource(project.source);
    if (isSourceProblem(source)) {
      at(["projects", index, "source"], source.message);
    } else if (source.kind === "local") {
      const problem = await localSourceProblem(root, source.path, options);
      if (problem !== null) at(["projects", index, "source"], problem);
    }
  }

  const globs = (path: Path, field: string, list: readonly string[]) => {
    list.forEach((glob, index) => {
      if (!isValidGlob(glob)) at([...path, index], `invalid glob ${quoted(glob)} in ${field}`);
    });
  };
  globs(["defaults", "exclude"], "defaults.exclude", config.defaults.exclude);
  for (const [index, project] of config.projects.entries()) {
    globs(["projects", index, "include"], "include", project.include);
    globs(["projects", index, "exclude"], "exclude", project.exclude);
  }

  if (profileIsManifest(root, config.profile)) {
    // The manifest holds every project's owner's limit (D6), and the profile is copied
    // whole into the snapshot.
    at(
      ["profile"],
      `profile file ${quoted(config.profile)} is askfolio.yaml, which holds the owner's limits of every project (card.restrictions, card.forbiddenTerms, card.forbiddenPatterns) and would be published whole: keep the profile in a file of its own, for example profile/PROFILE.md`,
    );
  } else if (options.checkProfile !== false) {
    if (!(await isFile(localSourcePath(root, config.profile)))) {
      at(["profile"], `profile file ${quoted(config.profile)} not found`);
    }
  }
  for (const overlap of await notesOverlaps(root, config)) {
    at(["projects", overlap.index, "card", "notes"], overlap.message);
  }
  return issues;
}

/** Reads `askfolio.yaml` and applies every §1.3 rule; fails with exit 3 on any issue. */
export async function loadConfig(
  paths: WorkspacePaths,
  options: CheckOptions,
): Promise<LoadedConfig> {
  return (await loadConfigWithDigest(paths, options)).loaded;
}

/**
 * `loadConfig`, plus the SHA-256 of the exact bytes it parsed: `lock.json` `configSha256`, which
 * `push` compares with the file (docs/04 §2).
 */
export async function loadConfigWithDigest(
  paths: WorkspacePaths,
  options: CheckOptions,
): Promise<{ readonly loaded: LoadedConfig; readonly sha256: string }> {
  const bytes = await readFile(paths.config);
  const result = parseConfigText(bytes.toString("utf8"));
  if (!result.ok) throw configError(result.issues);
  const issues = await checkConfig(result.loaded, paths.root, options);
  if (issues.length > 0) throw configError(issues);
  return { loaded: result.loaded, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The error of ids that `askfolio.yaml` does not declare (exit 3): one line per id. */
export function unknownProjectIds(ids: readonly string[]): CliError {
  return new CliError(
    "invalid_config",
    ids.map((id) => `unknown project id ${quoted(id)}`).join("\n"),
  );
}

/**
 * The projects a command names, in `askfolio.yaml` order: every project, or those of `ids`; an
 * unknown id fails with exit 3 before any project is processed.
 */
export function selectProjects(
  config: AskfolioConfig,
  ids: readonly string[] | "all",
): ProjectConfig[] {
  if (ids === "all") return [...config.projects];
  const declared = new Set(config.projects.map((project) => project.id));
  const unknown = [...new Set(ids)].filter((id) => !declared.has(id));
  if (unknown.length > 0) throw unknownProjectIds(unknown);
  return config.projects.filter((project) => ids.includes(project.id));
}

// Edits.

/** A project entry as `project add` writes it; `ref` only when given on the command line. */
export type NewProject = {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly ref?: string;
  readonly tier: Tier;
};

type Splice = { readonly start: number; readonly end: number; readonly text: string };

function applySplices(text: string, splices: readonly Splice[]): string {
  let result = text;
  for (const splice of [...splices].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, splice.start) + splice.text + result.slice(splice.end);
  }
  return result;
}

/** A scalar as YAML text: plain when safe in block context, else double-quoted. */
function scalarText(value: string, flow: boolean): string {
  if (flow) return JSON.stringify(value);
  const text = stringify(value, { lineWidth: 0 }).replace(/\r?\n$/, "");
  return text.includes("\n") ? JSON.stringify(value) : text;
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

/** The offset just after the line break ending the line of `offset - 1`, or the end of the text. */
function afterLine(text: string, offset: number): number {
  if (offset > 0 && text[offset - 1] === "\n") return offset;
  const newline = text.indexOf("\n", offset);
  return newline === -1 ? text.length : newline + 1;
}

function range(node: unknown): [number, number, number] {
  const value = (node as Node | null)?.range;
  if (value === undefined || value === null) throw new Error("node without a source range");
  return value;
}

function projectsSeq(parsed: ParsedConfig): { pair: Pair; seq: YAMLSeq } {
  const root = parsed.doc.contents;
  if (!isMap(root)) throw new Error("askfolio.yaml is not a mapping");
  const pair = findPair(root, "projects");
  if (pair === undefined || !isSeq(pair.value)) throw new Error("projects is not a sequence");
  return { pair, seq: pair.value };
}

function projectIndex(seq: YAMLSeq, id: string): number {
  const index = seq.items.findIndex((item) => isMap(item) && String(item.get("id")) === id);
  if (index === -1) throw new Error(`project ${id} not found in askfolio.yaml`);
  return index;
}

/** Offset of the `-` indicator of a block sequence item. */
function dashOffset(text: string, item: unknown): number {
  let offset = range(item)[0] - 1;
  while (offset >= 0 && /\s/.test(text[offset] ?? "")) offset -= 1;
  return text[offset] === "-" ? offset : range(item)[0];
}

/** The keys and values of a new project entry, in the order they are written. */
function projectEntries(project: NewProject): [string, string][] {
  const entries: [string, string][] = [
    ["id", project.id],
    ["title", project.title],
    ["source", project.source],
  ];
  if (project.ref !== undefined) entries.push(["ref", project.ref]);
  entries.push(["tier", project.tier]);
  return entries;
}

function projectLines(project: NewProject, indent: string, newline: string): string {
  return projectEntries(project)
    .map(
      ([key, value], index) =>
        `${indent}${index === 0 ? "- " : "  "}${key}: ${scalarText(value, false)}${newline}`,
    )
    .join("");
}

function projectFlow(project: NewProject): string {
  return `{ ${projectEntries(project)
    .map(([key, value]) => `${key}: ${scalarText(value, true)}`)
    .join(", ")} }`;
}

/** `askfolio.yaml` with `project` appended to `projects`. */
export function appendProjectText(parsed: ParsedConfig, project: NewProject): string {
  const { text, newline } = parsed;
  const { seq } = projectsSeq(parsed);
  const rootFlow = isMap(parsed.doc.contents) && parsed.doc.contents.flow === true;
  if (seq.flow === true) {
    const [start, end] = range(seq);
    const last = seq.items.at(-1);
    if (last !== undefined) {
      const at = range(last)[1];
      return applySplices(text, [{ start: at, end: at, text: `, ${projectFlow(project)}` }]);
    }
    if (rootFlow) {
      return applySplices(text, [{ start, end, text: `[${projectFlow(project)}]` }]);
    }
    // `projects: []` becomes a block sequence under the key. The spaces before `[]` go with it,
    // and so do those after it when no comment follows on the line.
    const insertAt = afterLine(text, end);
    const lead = insertAt === text.length && !text.endsWith("\n") ? newline : "";
    const restOfLine = text.slice(end, insertAt);
    let from = start;
    while (from > 0 && (text[from - 1] === " " || text[from - 1] === "\t")) from -= 1;
    let to = restOfLine.trim() === "" ? end + restOfLine.search(/\r?\n|$/) : end;
    // `[]` alone on its line, under `projects:`: the whole line goes, leaving no blank line.
    if (restOfLine.trim() === "" && from === lineStart(text, start) && from > 0) to = insertAt;
    return applySplices(text, [
      { start: from, end: to, text: "" },
      {
        start: insertAt,
        end: insertAt,
        text: (to === insertAt ? "" : lead) + projectLines(project, "  ", newline),
      },
    ]);
  }
  const last = seq.items.at(-1);
  const dash = dashOffset(text, last);
  const indent = " ".repeat(dash - lineStart(text, dash));
  const insertAt = afterLine(text, range(last)[2]);
  const lead = insertAt === text.length && !text.endsWith("\n") ? newline : "";
  return applySplices(text, [
    { start: insertAt, end: insertAt, text: lead + projectLines(project, indent, newline) },
  ]);
}

/** `askfolio.yaml` with the `ref` of project `id` set to `ref` (added after `source` if absent). */
export function setProjectRefText(parsed: ParsedConfig, id: string, ref: string): string {
  const { text, newline } = parsed;
  const { seq } = projectsSeq(parsed);
  const map = seq.items[projectIndex(seq, id)] as YAMLMap;
  const flow = seq.flow === true || map.flow === true;
  // A valid file has no `ref:` without a value (the schema refuses null), so an existing pair has
  // a scalar to replace.
  const existing = findPair(map, "ref");
  if (existing !== undefined) {
    const [start, end] = range(existing.value);
    return applySplices(text, [{ start, end, text: scalarText(ref, flow) }]);
  }
  const source = findPair(map, "source");
  if (source === undefined) throw new Error(`project ${id} has no source`);
  if (map.flow === true) {
    const at = range(source.value)[1];
    return applySplices(text, [{ start: at, end: at, text: `, ref: ${scalarText(ref, true)}` }]);
  }
  const firstKey = range(map.items[0]?.key)[0];
  const indent = " ".repeat(firstKey - lineStart(text, firstKey));
  const insertAt = afterLine(text, range(source.value)[2]);
  const lead = insertAt === text.length && !text.endsWith("\n") ? newline : "";
  return applySplices(text, [
    {
      start: insertAt,
      end: insertAt,
      text: `${lead}${indent}ref: ${scalarText(ref, false)}${newline}`,
    },
  ]);
}

/** `askfolio.yaml` without project `id`. Comment lines directly above its entry go with it. */
export function removeProjectText(parsed: ParsedConfig, id: string): string {
  const { text } = parsed;
  const { pair, seq } = projectsSeq(parsed);
  const index = projectIndex(seq, id);
  const item = seq.items[index];
  if (seq.flow === true) {
    if (seq.items.length === 1) {
      const [start, end] = range(seq);
      return applySplices(text, [{ start, end, text: "[]" }]);
    }
    const next = seq.items[index + 1];
    if (next !== undefined) {
      return applySplices(text, [{ start: range(item)[0], end: range(next)[0], text: "" }]);
    }
    const previous = seq.items[index - 1];
    return applySplices(text, [{ start: range(previous)[1], end: range(item)[1], text: "" }]);
  }

  const dash = dashOffset(text, item);
  const dashColumn = dash - lineStart(text, dash);
  let start = lineStart(text, dash);
  // Comment lines right above the entry, at its indentation, describe it.
  for (;;) {
    if (start === 0) break;
    const previousStart = lineStart(text, start - 1);
    const line = text.slice(previousStart, start).replace(/\r?\n$/, "");
    const match = /^( *)#/.exec(line);
    if (match === null || match[1]?.length !== dashColumn) break;
    start = previousStart;
  }
  const end = afterLine(text, range(item)[2]);
  const splices: Splice[] = [{ start, end, text: "" }];
  if (seq.items.length === 1) {
    // The last entry: `projects:` keeps an empty sequence.
    const colon = text.indexOf(":", range(pair.key)[1]);
    splices.push({ start: colon + 1, end: colon + 1, text: " []" });
  }
  return applySplices(text, splices);
}

/**
 * Parses an edited file and checks that the edit did what it should: same issues as a valid file
 * (none), and `expected` holds for the parsed configuration. Throws `internal_error` otherwise, so
 * a file the CLI cannot edit safely is never written.
 */
export function checkEdit(
  text: string,
  expected: (config: AskfolioConfig) => boolean,
): LoadedConfig {
  const result = parseConfigText(text);
  if (!result.ok || !expected(result.loaded.config)) {
    throw new CliError(
      "internal_error",
      `could not edit ${CONFIG_FILE} safely; make the change by hand${result.ok ? "" : `: ${result.issues.map(formatConfigIssue).join("; ")}`}`,
    );
  }
  return result.loaded;
}
