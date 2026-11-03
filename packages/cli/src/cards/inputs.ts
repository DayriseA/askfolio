// The user message of the card call (docs/04-snapshot-and-manifest.md §6.1): one JSON object built
// deterministically from the project's configuration, the computed facts and its filtered set.
// Keys are always written in the order below; lists the build derives are sorted (the tree and the
// samples in byte order, `meta.stack` as computed); the owner's lists (`hints`, `card.facts`,
// `card.links`) keep the order of `askfolio.yaml`. Absent owner fields are written as `null` or
// `[]`, so the model sees the same shape for every project. The same inputs give the same bytes.
//
// Decisions (S68): above `CARD_TREE_COLLAPSE_THRESHOLD` paths, every directory at a depth of 4 or
// more (`a/b/c/d/`) is written as one entry `a/b/c/d/ (N files)` in place of the files under it; the
// README is the first of the four names at the root, truncated to 24 KiB at a character boundary;
// the message is `JSON.stringify` with a two-space indent. Decision (S92): the collapsed entries are
// also returned, each mapped to its directory, so that the evidence check accepts an entry copied
// exactly as written and records it as the directory path.
import {
  CARD_README_MAX_BYTES,
  CARD_TREE_COLLAPSE_DEPTH,
  CARD_TREE_COLLAPSE_THRESHOLD,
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
 */
export const CARD_API_INPUTS_VERSION = 1;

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
};

/** The tree of §6.1 item 3 and its collapsed entries. */
export type CollapsedTree = {
  /** The entries sent to the model, in byte order. */
  readonly entries: string[];
  /** Every collapsed entry, as written (`a/b/c/d/ (N files)`), mapped to its directory. */
  readonly collapsed: ReadonlyMap<string, string>;
};

/** An owner text: `null` when absent or blank. */
export function ownerText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/** The tree of §6.1 item 3: sorted paths, collapsed above the threshold. */
export function cardTree(sortedPaths: readonly string[]): string[] {
  return collapseTree(sortedPaths).entries;
}

/** The tree of §6.1 item 3 with the directory of each collapsed entry. */
export function collapseTree(sortedPaths: readonly string[]): CollapsedTree {
  if (sortedPaths.length <= CARD_TREE_COLLAPSE_THRESHOLD) {
    return { entries: [...sortedPaths], collapsed: new Map() };
  }
  const entries: string[] = [];
  const counts = new Map<string, number>();
  for (const path of sortedPaths) {
    const segments = path.split("/");
    if (segments.length - 1 <= CARD_TREE_COLLAPSE_DEPTH) {
      entries.push(path);
      continue;
    }
    const dir = `${segments.slice(0, CARD_TREE_COLLAPSE_DEPTH + 1).join("/")}/`;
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
  return { entries: written.sort(byteOrder), collapsed };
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
  };
}
