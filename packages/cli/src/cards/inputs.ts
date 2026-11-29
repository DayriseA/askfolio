// The inputs of a card (docs/04-snapshot-and-manifest.md §6.1): `project` and `facts` of a prepared
// `input.json`, built deterministically from the project's configuration and the computed facts,
// and the README lookup. Keys are always written in the order below; the owner's lists (`hints`,
// `card.facts`, `card.links`, `card.restrictions`, `card.forbiddenTerms`, `card.forbiddenPatterns`)
// keep the order of `askfolio.yaml`. Absent owner fields are written as `null` or `[]`, so the agent sees the same shape for every project. The same inputs give the
// same bytes.
import type { ProjectConfig, ProjectMeta } from "@askfolio/shared";

/** README names, in order of preference, at the root of the filtered set. */
export const README_NAMES: readonly string[] = Object.freeze([
  "README.md",
  "README.rst",
  "README.txt",
  "README",
]);

/** The facts the CLI computed (§6.1). */
export type CardFacts = {
  readonly stats: ProjectMeta["stats"];
  readonly stack: ProjectMeta["stack"];
  readonly committedAt: string;
};

/** `project` of `input.json` (§6.1). */
export type InputProject = {
  readonly id: string;
  readonly title: string;
  readonly tier: string;
  readonly hints: { readonly languages: readonly string[]; readonly stack: readonly string[] };
  readonly card: {
    readonly role: string | null;
    readonly context: string | null;
    readonly facts: readonly string[];
    readonly links: readonly { readonly label: string; readonly url: string }[];
    /** The owner's limit on what the card names (D25). */
    readonly restrictions: readonly string[];
    readonly forbiddenTerms: readonly string[];
    readonly forbiddenPatterns: readonly string[];
  };
  readonly owner: { readonly name: string };
};

/** `facts` of `input.json` (§6.1). */
export type InputFacts = {
  readonly stats: ProjectMeta["stats"];
  readonly stack: ProjectMeta["stack"];
  readonly committedAt: string;
};

/** An owner text: `null` when absent or blank. */
export function ownerText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/** The README of a filtered set: the first of `README_NAMES` at its root, or `null`. */
export function readmePathOf(paths: Iterable<string>): string | null {
  const present = new Set(paths);
  return README_NAMES.find((name) => present.has(name)) ?? null;
}

/** `project` of a prepared `input.json` (§6.1). */
export function inputProject(project: ProjectConfig, ownerName: string): InputProject {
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
      restrictions: [...(project.card?.restrictions ?? [])],
      forbiddenTerms: [...(project.card?.forbiddenTerms ?? [])],
      forbiddenPatterns: [...(project.card?.forbiddenPatterns ?? [])],
    },
    owner: { name: ownerName },
  };
}

/** `facts` of a prepared `input.json` (§6.1). */
export function inputFacts(facts: CardFacts): InputFacts {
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
