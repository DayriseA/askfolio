// `projects/<id>/meta.json` (docs/04-snapshot-and-manifest.md §3.1), as `askfolio build` writes
// it: the project's configuration, its pin, the computed `stack` and `stats` of its filtered set,
// and the card prompt version, model and writer (`cardSource`) of its `CARD.md`. The repository URL is written for
// `public` projects with a git source only; `private` and `summary-only` projects, and local
// sources, record `url: null`, so no private repository location and no local path reaches the
// snapshot (docs/04 §3.1 decision). Validated with `ProjectMetaSchema` before it is written.
//
// Decision (S69): `links` are the owner's `card.links`, in `askfolio.yaml` order.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CardSource,
  type LockProject,
  type ProjectConfig,
  type ProjectMeta,
  ProjectMetaSchema,
  schemaIssues,
} from "@askfolio/shared";
import { CliError } from "../errors.js";

export const META_FILE = "meta.json";
export const CARD_FILE = "CARD.md";

export type MetaInput = {
  readonly project: ProjectConfig;
  /** The project's pin (commit, committer date, source). */
  readonly lock: LockProject;
  readonly stack: ProjectMeta["stack"];
  readonly stats: ProjectMeta["stats"];
  readonly builtAt: string;
  /** Of the `CARD.md` the directory holds. */
  readonly cardPromptVersion: string;
  readonly cardModel: string;
  /** The writer of that `CARD.md` (docs/04 §3.1). */
  readonly cardSource: CardSource;
};

/** The `meta.json` of a project; throws `internal_error` if it would not pass the schema. */
export function projectMeta(input: MetaInput): ProjectMeta {
  const { project, lock } = input;
  const url = project.tier === "public" && lock.source.kind === "git" ? lock.source.url : null;
  const meta = {
    formatVersion: 1,
    id: project.id,
    title: project.title,
    tier: project.tier,
    source: { kind: lock.source.kind, url },
    commit: lock.commit,
    committedAt: lock.committedAt,
    builtAt: input.builtAt,
    cardPromptVersion: input.cardPromptVersion,
    cardModel: input.cardModel,
    cardSource: input.cardSource,
    stack: input.stack,
    stats: input.stats,
    links: (project.card?.links ?? []).map((link) => ({ label: link.label, url: link.url })),
  };
  const result = ProjectMetaSchema.safeParse(meta);
  if (!result.success) {
    throw new CliError(
      "internal_error",
      `refusing to write an invalid meta.json for ${project.id}: ${schemaIssues(result.error)
        .map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return result.data;
}

/** The text of `meta.json`. */
export function metaText(meta: ProjectMeta): string {
  return `${JSON.stringify(meta, null, 2)}\n`;
}

/** The `meta.json` of a project directory, or `null` when it is missing or invalid. */
export async function readProjectMeta(dir: string): Promise<ProjectMeta | null> {
  return readMeta(dir, false);
}

/**
 * The `meta.json` of a previous project directory, whose `stack` and `stats` describe the files a
 * build reuses: as `readProjectMeta`, except that a `meta.json` written before `cardSource` was
 * recorded reads as `api`, like a lock entry (docs/04 §2). Its card is never kept as it is.
 */
export async function readPreviousMeta(dir: string): Promise<ProjectMeta | null> {
  return readMeta(dir, true);
}

async function readMeta(dir: string, legacy: boolean): Promise<ProjectMeta | null> {
  let text: string;
  try {
    text = await readFile(join(dir, META_FILE), "utf8");
  } catch {
    return null;
  }
  try {
    let value: unknown = JSON.parse(text);
    if (legacy && typeof value === "object" && value !== null && !("cardSource" in value)) {
      value = { ...value, cardSource: "api" };
    }
    const result = ProjectMetaSchema.safeParse(value);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
