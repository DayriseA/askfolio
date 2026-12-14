// The edits of `askfolio.yaml` by `project add|update|remove` (docs/07-maintainer-cli.md
// §2.2-2.4), on a file parsed by `config-file.ts`.
//
// Edits are text splices computed from the node ranges of the parsed document: everything outside
// the edited entry stays byte-for-byte as the owner wrote it, comments and alignment included. Each
// edit is re-parsed and checked before it is written.
import type { AskfolioConfig, Tier } from "@askfolio/shared";
import { isMap, isSeq, type Node, type Pair, stringify, type YAMLMap, type YAMLSeq } from "yaml";
import {
  findPair,
  formatConfigIssue,
  type LoadedConfig,
  type ParsedConfig,
  parseConfigText,
} from "./config-file.js";
import { CliError } from "./errors.js";
import { CONFIG_FILE } from "./workspace.js";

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
