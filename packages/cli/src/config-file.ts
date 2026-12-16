// `askfolio.yaml` (docs/04-snapshot-and-manifest.md §1): loading with the rules of §1.3, each
// failure printed as `askfolio.yaml:<line>:<col>: <message>` (exit 3, `invalid_config`). The
// edits of `project add|update|remove` are in `config-edit.ts`.
//
// The file is parsed with the `yaml` Document API and a line counter, so every schema issue of
// `AskfolioConfigSchema` (@askfolio/shared) maps back to a line and column. The rules a schema
// cannot express (source kinds and credentials, local work trees, glob compilation, the profile
// file, owner notes inside a project's repository or equal to the profile) run afterwards, only on
// a file that passed the schema, and before any network access.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
  type AskfolioConfig,
  AskfolioConfigSchema,
  type EnvInput,
  type ProjectConfig,
  schemaIssues,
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
  type YAMLMap,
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

export function findPair(map: YAMLMap, key: string): Pair | undefined {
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
    globs(["projects", index, "keep"], "keep", project.keep);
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
