// The user message of the card call (docs/04-snapshot-and-manifest.md §6.1): one JSON object built
// deterministically from the project's configuration, the computed facts and its filtered set.
// Keys are always written in the order below; lists the build derives are sorted (the tree and the
// samples in byte order, `meta.stack` as computed); the owner's lists (`hints`, `card.facts`,
// `card.links`) keep the order of `askfolio.yaml`. Absent owner fields are written as `null` or
// `[]`, so the model sees the same shape for every project. The same inputs give the same bytes.
//
// Decisions (S68): above `TREE_COLLAPSE_THRESHOLD` paths, every directory at a depth of 4 or more
// (`a/b/c/d/`) is written as one entry `a/b/c/d/ (N files)` in place of the files under it; the
// README is the first of the four names at the root, truncated to 24 KiB at a character boundary;
// the message is `JSON.stringify` with a two-space indent.
import type { ProjectConfig, ProjectMeta } from "@askfolio/shared";
import { byteOrder } from "../build/filter.js";
import { type Sample, selectSamples, truncateUtf8 } from "./samples.js";

/** Above this many paths, the tree is collapsed. */
export const TREE_COLLAPSE_THRESHOLD = 400;
/** Directories at this depth or deeper are collapsed (deeper than 3 levels). */
export const TREE_COLLAPSE_DEPTH = 3;
/** README names, in order of preference, at the root of the filtered set. */
export const README_NAMES: readonly string[] = Object.freeze([
  "README.md",
  "README.rst",
  "README.txt",
  "README",
]);
/** The README is truncated to 24 KiB. */
export const README_MAX_BYTES = 24 * 1024;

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
  /** Returns the text of a filtered file. */
  readonly read: (path: string) => Promise<string>;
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
};

/** An owner text: `null` when absent or blank. */
export function ownerText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/** The tree of §6.1 item 3: sorted paths, collapsed above the threshold. */
export function cardTree(sortedPaths: readonly string[]): string[] {
  if (sortedPaths.length <= TREE_COLLAPSE_THRESHOLD) return [...sortedPaths];
  const entries: string[] = [];
  const counts = new Map<string, number>();
  for (const path of sortedPaths) {
    const segments = path.split("/");
    if (segments.length - 1 <= TREE_COLLAPSE_DEPTH) {
      entries.push(path);
      continue;
    }
    const dir = `${segments.slice(0, TREE_COLLAPSE_DEPTH + 1).join("/")}/`;
    const count = counts.get(dir);
    if (count === undefined) entries.push(dir);
    counts.set(dir, (count ?? 0) + 1);
  }
  return entries
    .map((entry) => {
      const count = counts.get(entry);
      return count === undefined ? entry : `${entry} (${count} ${count === 1 ? "file" : "files"})`;
    })
    .sort(byteOrder);
}

/** Assembles the user message of a project's card call. */
export async function assembleCardInputs(source: CardInputSource): Promise<CardInputs> {
  const { project } = source;
  const paths = [...new Set(source.paths)].sort(byteOrder);
  const present = new Set(paths);
  const readmePath = README_NAMES.find((name) => present.has(name)) ?? null;
  let readme: CardInputMessage["readme"] = null;
  if (readmePath !== null) {
    const { text, truncated } = truncateUtf8(await source.read(readmePath), README_MAX_BYTES);
    readme = { path: readmePath, content: text, truncated };
  }
  const samples = (await selectSamples(paths, project.tier, source.read)).sort((a, b) =>
    byteOrder(a.path, b.path),
  );
  const message: CardInputMessage = {
    project: {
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
      owner: { name: source.ownerName },
    },
    facts: {
      stats: {
        fileCount: source.facts.stats.fileCount,
        lines: source.facts.stats.lines,
        bytes: source.facts.stats.bytes,
      },
      stack: {
        languages: source.facts.stack.languages.map((language) => ({
          name: language.name,
          files: language.files,
          lines: language.lines,
        })),
        dependencies: source.facts.stack.dependencies.map((dependency) => ({
          ecosystem: dependency.ecosystem,
          name: dependency.name,
          version: dependency.version,
        })),
      },
      committedAt: source.facts.committedAt,
    },
    tree: cardTree(paths),
    readme,
    samples: samples.map((sample) => ({
      path: sample.path,
      content: sample.content,
      truncated: sample.truncated,
    })),
  };
  return { message, text: JSON.stringify(message, null, 2), paths, readmePath };
}
