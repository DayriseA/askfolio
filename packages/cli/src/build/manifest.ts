// `manifest.json` and `index.md` (docs/04-snapshot-and-manifest.md §3.1, §7), regenerated from
// what the snapshot holds at the end of `askfolio build` and after `askfolio project remove`
// (docs/07 §2.4), without any LLM call.
//
// Each project of `askfolio.yaml` that has a directory in the snapshot is listed, in the order of
// `askfolio.yaml`; its manifest entry is read from its own `meta.json` (`id`, `title`, `tier`,
// `commit`, `builtAt`, `cardPromptVersion`), so the manifest always agrees with the directory it
// describes (docs/04 §3.3 rule 5), including a project whose build failed and kept its previous
// directory: `commit` is then the commit that directory was built from, which `push` compares with
// the pin of `lock.json`. `dirHash` is recomputed from the directory; `fileCount` and `bytes`
// are the `meta.json` `stats` of a project with files, 0 for `summary-only` (informational).
// `isIntact` compares a project directory with the tree hash `lock.json` records for build and
// push.
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type AskfolioConfig,
  INDEX_PATH,
  type LockFile,
  MANIFEST_PATH,
  PROFILE_PATH,
  type ProjectMeta,
  type ResolvedManifest,
  ResolvedManifestSchema,
} from "@askfolio/shared";
import { sha256File, treeHash } from "@askfolio/shared/node";
import { writeFileAtomic } from "../atomic-write.js";
import { invalidToWrite } from "../errors.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import { currentCard, readCardRecord } from "./card-record.js";
import { type IndexEntry, renderIndex } from "./index-md.js";
import { readProjectMeta } from "./meta.js";

/** `.askfolio/snapshot/projects/<id>`. */
export function projectDir(paths: WorkspacePaths, id: string): string {
  return join(paths.snapshotDir, "projects", id);
}

/**
 * Whether the tree hash of `dir` is `dirHash`, the one `lock.json` records (`null` for a project
 * never built, which no directory matches). A missing directory is not intact. A directory that
 * exists but cannot be hashed (a file of it cannot be read, `EACCES`) is handled as `unreadable`
 * says: `"not intact"` for a caller that refuses the directory on `false` with the message of a
 * directory modified by hand (docs/07 §2.5); `"throw"` for a caller for which that answer would be
 * wrong, the error then propagating (a build that would replace the directory, which it may not be
 * able to delete either; push, which reports it as it is).
 */
export async function isIntact(
  dir: string,
  dirHash: string | null,
  unreadable: "not intact" | "throw",
): Promise<boolean> {
  try {
    return (await treeHash(dir)) === dirHash;
  } catch (error) {
    if (unreadable === "not intact" || (error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export type SnapshotProject = {
  readonly id: string;
  readonly dir: string;
  readonly meta: ProjectMeta;
};

/**
 * The projects of `askfolio.yaml` that have a directory with a valid `meta.json` in the snapshot,
 * in `askfolio.yaml` order. A directory whose `meta.json` is missing or invalid is left out; the
 * snapshot validation then reports it.
 */
export async function snapshotProjects(
  paths: WorkspacePaths,
  config: AskfolioConfig,
): Promise<SnapshotProject[]> {
  const projects: SnapshotProject[] = [];
  for (const project of config.projects) {
    const dir = projectDir(paths, project.id);
    if (!existsSync(dir)) continue;
    const meta = await readProjectMeta(dir);
    if (meta !== null && meta.id === project.id) projects.push({ id: project.id, dir, meta });
  }
  return projects;
}

/**
 * Deletes the directories of `projects/` whose name is not a project of `askfolio.yaml` (a
 * project removed from the file by hand), calling `beforeRemoval` first for each; returns their
 * names.
 */
export async function removeUndeclaredProjects(
  paths: WorkspacePaths,
  config: AskfolioConfig,
  beforeRemoval: (id: string) => void = () => {},
): Promise<string[]> {
  const root = join(paths.snapshotDir, "projects");
  if (!existsSync(root)) return [];
  const declared = new Set(config.projects.map((project) => project.id));
  const removed: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !declared.has(entry.name)) {
      beforeRemoval(entry.name);
      await rm(join(root, entry.name), { recursive: true, force: true, maxRetries: 3 });
      removed.push(entry.name);
    }
  }
  return removed;
}

/**
 * The `index.md` entries of the snapshot's projects. A card's description and frameworks come
 * from its card record when the record carries the `cardKey` of `lock.json`.
 */
export async function indexEntries(
  paths: WorkspacePaths,
  projects: readonly SnapshotProject[],
  lock: LockFile,
): Promise<IndexEntry[]> {
  const entries: IndexEntry[] = [];
  for (const { id, meta } of projects) {
    const card = currentCard(
      await readCardRecord(paths, id, meta.tier),
      lock.projects[id]?.cardKey,
    );
    entries.push({
      id,
      title: meta.title,
      tier: meta.tier,
      oneLiner: card?.oneLiner ?? null,
      languages: meta.stack.languages.map((language) => language.name),
      frameworks: card?.stack.frameworks ?? [],
    });
  }
  return entries;
}

/** The text of `index.md` for the snapshot's projects. */
export async function indexText(
  paths: WorkspacePaths,
  config: AskfolioConfig,
  projects: readonly SnapshotProject[],
  lock: LockFile,
): Promise<string> {
  return renderIndex(config.owner.name, await indexEntries(paths, projects, lock));
}

/** The manifest of the snapshot; throws `internal_error` if it would not pass the schema. */
export async function buildManifest(input: {
  readonly config: AskfolioConfig;
  readonly projects: readonly SnapshotProject[];
  readonly profileSha256: string;
  readonly indexSha256: string;
  readonly builtAt: string;
  readonly cliVersion: string;
}): Promise<ResolvedManifest> {
  const projects = [];
  for (const { dir, meta } of input.projects) {
    const files = meta.tier !== "summary-only";
    projects.push({
      id: meta.id,
      title: meta.title,
      tier: meta.tier,
      commit: meta.commit,
      builtAt: meta.builtAt,
      cardPromptVersion: meta.cardPromptVersion,
      dirHash: await treeHash(dir),
      fileCount: files ? meta.stats.fileCount : 0,
      bytes: files ? meta.stats.bytes : 0,
    });
  }
  const manifest = {
    formatVersion: 1,
    builtAt: input.builtAt,
    cliVersion: input.cliVersion,
    owner: { name: input.config.owner.name },
    // The snapshot limits only: the card guardrails are checked by the build, not the service.
    limits: {
      maxFileBytes: input.config.defaults.limits.maxFileBytes,
      maxProjectBytes: input.config.defaults.limits.maxProjectBytes,
      maxProjectFiles: input.config.defaults.limits.maxProjectFiles,
    },
    profile: { path: PROFILE_PATH, sha256: input.profileSha256 },
    index: { path: INDEX_PATH, sha256: input.indexSha256 },
    projects,
  };
  const result = ResolvedManifestSchema.safeParse(manifest);
  if (!result.success) {
    throw invalidToWrite(MANIFEST_PATH, result.error);
  }
  return result.data;
}

/** Writes `manifest.json` from what the snapshot holds; `null` without `PROFILE.md` or `index.md`. */
export async function writeManifest(
  paths: WorkspacePaths,
  input: {
    readonly config: AskfolioConfig;
    readonly projects: readonly SnapshotProject[];
    readonly builtAt: string;
    readonly cliVersion: string;
  },
  output: Output,
): Promise<ResolvedManifest | null> {
  const profile = join(paths.snapshotDir, ...PROFILE_PATH.split("/"));
  const index = join(paths.snapshotDir, INDEX_PATH);
  if (!existsSync(profile) || !existsSync(index)) return null;
  const manifest = await buildManifest({
    ...input,
    profileSha256: await sha256File(profile),
    indexSha256: await sha256File(index),
  });
  await writeFileAtomic(
    join(paths.snapshotDir, MANIFEST_PATH),
    `${JSON.stringify(manifest, null, 2)}\n`,
    output,
  );
  return manifest;
}

/**
 * `project remove` (docs/07 §2.4): regenerates `index.md` and `manifest.json` of the local snapshot
 * from the remaining project directories, without any LLM call. Returns `false` when there is no
 * built snapshot (no `manifest.json`), which is left as it is.
 */
export async function regenerateIndexAndManifest(
  paths: WorkspacePaths,
  input: {
    readonly config: AskfolioConfig;
    readonly lock: LockFile;
    readonly builtAt: string;
    readonly cliVersion: string;
  },
  output: Output,
): Promise<boolean> {
  if (!existsSync(join(paths.snapshotDir, MANIFEST_PATH))) return false;
  await removeUndeclaredProjects(paths, input.config);
  const projects = await snapshotProjects(paths, input.config);
  await writeFileAtomic(
    join(paths.snapshotDir, INDEX_PATH),
    await indexText(paths, input.config, projects, input.lock),
    output,
  );
  const manifest = await writeManifest(paths, { ...input, projects }, output);
  if (manifest === null) {
    output.warn(`${PROFILE_PATH} is missing from the snapshot; ${MANIFEST_PATH} not regenerated`);
  }
  return true;
}
