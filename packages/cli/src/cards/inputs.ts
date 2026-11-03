// The user message of the card call (docs/04-snapshot-and-manifest.md §6.1): one JSON object built
// deterministically from the project's configuration, the computed facts and its filtered set.
// Keys are always written in the order below; lists the build derives are sorted (the tree and the
// samples in byte order, `meta.stack` as computed); the owner's lists (`hints`, `card.facts`,
// `card.links`) keep the order of `askfolio.yaml`. Absent owner fields are written as `null` or
// `[]`, so the model sees the same shape for every project. The same inputs give the same bytes.
//
// The tree bound (§6.1, S96 (b)): every path when the tree fits in `CARD_TREE_MAX_BYTES` (its bytes
// as the message writes it, from `[` to `]`); otherwise the first level L of `CARD_TREE_COLLAPSE_LEVELS`
// (4, 3, 2, 1) whose tree fits, where every directory L levels deep (`a/b/c/d/` for L = 4) is one
// entry `a/b/c/d/ (N files)` counting every file below it and every file of a shallower directory
// is listed; when level 1 does not fit, the level-1 entries in byte order while they fit, then one
// last entry `(N more entries)` (`(1 more entry)` for one) counted in the bound. The README is the
// first of the four names at the root, truncated to `CARD_README_MAX_BYTES` at a character
// boundary; the message is `JSON.stringify` with a two-space indent (S68). Decision (S92): the
// collapsed entries are also returned, each mapped to its directory, so that the evidence check
// accepts an entry copied exactly as written and records it as the directory path; the
// `(N more entries)` entry is never one of them, so it is never a valid evidence path.
import {
  CARD_README_MAX_BYTES,
  CARD_TREE_COLLAPSE_LEVELS,
  CARD_TREE_MAX_BYTES,
  type ProjectConfig,
  type ProjectMeta,
} from "@askfolio/shared";
import { byteOrder } from "../build/filter.js";
import { type CardFiles, type Sample, selectSamples, truncateUtf8 } from "./samples.js";

/**
 * The version of the API writer's input assembly (docs/04 §6.2): the tree bound, the README and
 * sample sizes and budgets, and the sample heuristic of this module and `samples.ts`. Bump it when
 * any of them changes: it is part of the `cardKey` of a card written through the API (§6.6), so
 * those cards are rebuilt, while the prompts, which both writers follow, keep their version.
 *
 * 2 (task 33): the byte-bounded tree with adaptive collapse levels, a 32 KiB README, 32 KiB
 * samples within 192 KiB (176 KiB for `summary-only`). 1: the tree collapsed above 400 paths, a
 * 24 KiB README, 16 KiB samples within 120 KiB (240 KiB for `summary-only`).
 */
export const CARD_API_INPUTS_VERSION = 2;

/** README names, in order of preference, at the root of the filtered set. */
export const README_NAMES: readonly string[] = Object.freeze([
  "README.md",
  "README.rst",
  "README.txt",
  "README",
]);

/** The facts the CLI computed (§6.1 item 2). */
export type CardFacts = {
  readonly stats: ProjectMeta["stats"];
  readonly stack: ProjectMeta["stack"];
  readonly committedAt: string;
};

export type CardInputSource = {
  /** The project's entry of `askfolio.yaml`. */
  readonly project: ProjectConfig;
  /** `owner.name` of `askfolio.yaml`. */
  readonly ownerName: string;
  readonly facts: CardFacts;
  /** The kept POSIX paths of the filtered set (the filter report's `kept`). */
  readonly paths: readonly string[];
  /** Reads the filtered files. */
  readonly files: CardFiles;
};

export type CardInputMessage = {
  readonly project: {
    readonly id: string;
    readonly title: string;
    readonly tier: string;
    readonly hints: { readonly languages: readonly string[]; readonly stack: readonly string[] };
    readonly card: {
      readonly role: string | null;
      readonly context: string | null;
      readonly facts: readonly string[];
      readonly links: readonly { readonly label: string; readonly url: string }[];
    };
    readonly owner: { readonly name: string };
  };
  readonly facts: {
    readonly stats: ProjectMeta["stats"];
    readonly stack: ProjectMeta["stack"];
    readonly committedAt: string;
  };
  readonly tree: readonly string[];
  readonly readme: {
    readonly path: string;
    readonly content: string;
    readonly truncated: boolean;
  } | null;
  readonly samples: readonly Sample[];
};

/** The assembled message, its serialised text, and what the validation needs from the inputs. */
export type CardInputs = {
  readonly message: CardInputMessage;
  /** The text sent as the user message. */
  readonly text: string;
  /** Every filtered path, sorted (the tree before collapsing). */
  readonly paths: readonly string[];
  /** The README path, or `null`. */
  readonly readmePath: string | null;
  /** Every collapsed entry of `message.tree`, as written, mapped to its directory (`a/b/c/d/`). */
  readonly collapsed: ReadonlyMap<string, string>;
  /** The collapse level of `message.tree`, `null` when it lists every path. */
  readonly treeLevel: number | null;
  /** The level-1 entries `(N more entries)` left out of `message.tree`; 0 when there is none. */
  readonly treeOmitted: number;
};

/** The tree of §6.1 item 3 and its collapsed entries. */
export type CollapsedTree = {
  /**
   * The entries sent to the model, in byte order, then the `(N more entries)` entry when
   * `omitted` is not 0.
   */
  readonly entries: string[];
  /** Every collapsed entry, as written (`a/b/c/d/ (N files)`), mapped to its directory. */
  readonly collapsed: ReadonlyMap<string, string>;
  /** The collapse level of the tree: `null` when it lists every path. */
  readonly level: number | null;
  /** The level-1 entries left out by the `(N more entries)` entry; 0 when there is none. */
  readonly omitted: number;
};

/** An owner text: `null` when absent or blank. */
export function ownerText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/** The tree of §6.1 item 3: sorted paths, within `CARD_TREE_MAX_BYTES`. */
export function cardTree(sortedPaths: readonly string[]): string[] {
  return collapseTree(sortedPaths).entries;
}

/** The line break (1) and indent (4) before an entry of `tree`, and its comma (1). */
const ENTRY_LINE_BYTES = 6;
/**
 * `[`, and the line break, indent of two spaces and `]` that close a non-empty `tree`, less the
 * comma the last entry does not have.
 */
const ARRAY_BYTES = 4;

/**
 * The bytes one entry takes in the message: its JSON string (quotes and escapes included), its
 * indent of four spaces, its comma and its line break.
 */
function entryBytes(entry: string): number {
  return Buffer.byteLength(JSON.stringify(entry), "utf8") + ENTRY_LINE_BYTES;
}

/**
 * The size of a tree in the bound of §6.1: the bytes of `tree` as the message writes it, from its
 * `[` to its `]`, exactly.
 */
export function treeBytes(entries: readonly string[]): number {
  if (entries.length === 0) return 2;
  let total = ARRAY_BYTES;
  for (const entry of entries) total += entryBytes(entry);
  return total;
}

/** The last entry of a tree cut after level 1 (§6.1). */
export function moreEntriesEntry(omitted: number): string {
  return `(${omitted} more ${omitted === 1 ? "entry" : "entries"})`;
}

type Level = {
  readonly level: number;
  readonly entries: string[];
  readonly collapsed: Map<string, string>;
};

/** The tree at collapse level `level`: every directory `level` levels deep is one entry. */
function collapseAt(sortedPaths: readonly string[], level: number): Level {
  const entries: string[] = [];
  const counts = new Map<string, number>();
  for (const path of sortedPaths) {
    const segments = path.split("/");
    if (segments.length - 1 < level) {
      entries.push(path);
      continue;
    }
    const dir = `${segments.slice(0, level).join("/")}/`;
    const count = counts.get(dir);
    if (count === undefined) entries.push(dir);
    counts.set(dir, (count ?? 0) + 1);
  }
  const collapsed = new Map<string, string>();
  const written = entries.map((entry) => {
    const count = counts.get(entry);
    if (count === undefined) return entry;
    const annotated = `${entry} (${count} ${count === 1 ? "file" : "files"})`;
    collapsed.set(annotated, entry);
    return annotated;
  });
  return { level, entries: written.sort(byteOrder), collapsed };
}

/**
 * The level-1 entries kept in byte order while they fit, then `(N more entries)`, all within the
 * bound. Each kept entry adds at least 9 bytes and shortens the last entry by at most 2 bytes, so
 * the size grows with every entry kept and the first that does not fit ends the list.
 */
function cutAfterLastLevel(tree: Level): CollapsedTree {
  const { entries } = tree;
  let kept = 0;
  let size = ARRAY_BYTES;
  while (kept < entries.length) {
    const next = size + entryBytes(entries[kept] ?? "");
    const omitted = entries.length - kept - 1;
    const last = omitted === 0 ? 0 : entryBytes(moreEntriesEntry(omitted));
    if (next + last > CARD_TREE_MAX_BYTES) break;
    size = next;
    kept += 1;
  }
  const keptEntries = entries.slice(0, kept);
  const omitted = entries.length - kept;
  const collapsed = new Map<string, string>();
  for (const entry of keptEntries) {
    const dir = tree.collapsed.get(entry);
    if (dir !== undefined) collapsed.set(entry, dir);
  }
  return {
    entries: omitted === 0 ? keptEntries : [...keptEntries, moreEntriesEntry(omitted)],
    collapsed,
    level: tree.level,
    omitted,
  };
}

/** The tree of §6.1 item 3 with the directory of each collapsed entry, within the bound. */
export function collapseTree(sortedPaths: readonly string[]): CollapsedTree {
  if (treeBytes(sortedPaths) <= CARD_TREE_MAX_BYTES) {
    return { entries: [...sortedPaths], collapsed: new Map(), level: null, omitted: 0 };
  }
  let last: Level | null = null;
  for (const level of CARD_TREE_COLLAPSE_LEVELS) {
    last = collapseAt(sortedPaths, level);
    if (treeBytes(last.entries) <= CARD_TREE_MAX_BYTES) {
      return { entries: last.entries, collapsed: last.collapsed, level, omitted: 0 };
    }
  }
  // The last level of CARD_TREE_COLLAPSE_LEVELS is 1 (§6.1).
  return cutAfterLastLevel(last ?? collapseAt(sortedPaths, 1));
}

/** The README of a filtered set: the first of `README_NAMES` at its root, or `null`. */
export function readmePathOf(paths: Iterable<string>): string | null {
  const present = new Set(paths);
  return README_NAMES.find((name) => present.has(name)) ?? null;
}

/** `project` of the message (§6.1 item 1), also written to a prepared `input.json` (§6.7). */
export function messageProject(
  project: ProjectConfig,
  ownerName: string,
): CardInputMessage["project"] {
  return {
    id: project.id,
    title: project.title,
    tier: project.tier,
    hints: {
      languages: [...(project.hints?.languages ?? [])],
      stack: [...(project.hints?.stack ?? [])],
    },
    card: {
      role: ownerText(project.card?.role),
      context: ownerText(project.card?.context),
      facts: [...(project.card?.facts ?? [])],
      links: (project.card?.links ?? []).map((link) => ({ label: link.label, url: link.url })),
    },
    owner: { name: ownerName },
  };
}

/** `facts` of the message (§6.1 item 2), also written to a prepared `input.json` (§6.7). */
export function messageFacts(facts: CardFacts): CardInputMessage["facts"] {
  return {
    stats: {
      fileCount: facts.stats.fileCount,
      lines: facts.stats.lines,
      bytes: facts.stats.bytes,
    },
    stack: {
      languages: facts.stack.languages.map((language) => ({
        name: language.name,
        files: language.files,
        lines: language.lines,
      })),
      dependencies: facts.stack.dependencies.map((dependency) => ({
        ecosystem: dependency.ecosystem,
        name: dependency.name,
        version: dependency.version,
      })),
    },
    committedAt: facts.committedAt,
  };
}

/** Assembles the user message of a project's card call. */
export async function assembleCardInputs(source: CardInputSource): Promise<CardInputs> {
  const { project } = source;
  const paths = [...new Set(source.paths)].sort(byteOrder);
  const readmePath = readmePathOf(paths);
  let readme: CardInputMessage["readme"] = null;
  if (readmePath !== null) {
    const { text, truncated } = truncateUtf8(
      await source.files.read(readmePath),
      CARD_README_MAX_BYTES,
    );
    readme = { path: readmePath, content: text, truncated };
  }
  const tree = collapseTree(paths);
  const samples = (await selectSamples(paths, project.tier, source.files)).sort((a, b) =>
    byteOrder(a.path, b.path),
  );
  const message: CardInputMessage = {
    project: messageProject(project, source.ownerName),
    facts: messageFacts(source.facts),
    tree: tree.entries,
    readme,
    samples: samples.map((sample) => ({
      path: sample.path,
      content: sample.content,
      truncated: sample.truncated,
    })),
  };
  return {
    message,
    text: JSON.stringify(message, null, 2),
    paths,
    readmePath,
    collapsed: tree.collapsed,
    treeLevel: tree.level,
    treeOmitted: tree.omitted,
  };
}
