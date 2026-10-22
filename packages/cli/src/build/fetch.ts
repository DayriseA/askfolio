// Fetch (docs/04-snapshot-and-manifest.md §4.1): makes the pinned commit of a project readable
// in its bare cache `.askfolio/cache/<id>.git` with `git fetch --no-tags --depth 1 origin
// <commit>` (skipped when the cache already holds it). A local source is fetched into the cache
// too, from its `file://` URL: content is always read from the cache, whose configuration the CLI
// controls (`isolated-git.ts`), never from the owner's repository, and uncommitted changes are
// ignored by construction. The fetch itself runs with the owner's git configuration, so credential
// helpers, ssh and `url.insteadOf` keep working; it converts no content. The source and commit are
// the pin of `lock.json`: the build re-pins first when `askfolio.yaml` moved the ref (task 11).
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { LockProject } from "@askfolio/shared";
import { CliError } from "../errors.js";
import { fetchPinnedCommit, type GitOptions, hasCommit, isGitWorkTree } from "../git.js";
import { localSourcePath } from "../source.js";
import type { WorkspacePaths } from "../workspace.js";

/** The bare cache holding the pinned commit. */
export type FetchedProject = { readonly repository: string; readonly commit: string };

/** `.askfolio/cache/<id>.git`. */
export function cachePath(paths: WorkspacePaths, id: string): string {
  return join(paths.cacheDir, `${id}.git`);
}

export async function fetchProject(
  project: { readonly paths: WorkspacePaths; readonly id: string; readonly lock: LockProject },
  owner: GitOptions,
): Promise<FetchedProject> {
  const { paths, id, lock } = project;
  const cache = cachePath(paths, id);
  if (lock.source.kind === "git") {
    await fetchPinnedCommit({ kind: "git", url: lock.source.url, cache }, lock.commit, owner);
    return { repository: cache, commit: lock.commit };
  }
  const display = JSON.stringify(lock.source.path);
  const repository = localSourcePath(paths.root, lock.source.path);
  if (!(await isGitWorkTree(repository, owner))) {
    throw new CliError("source_unreachable", `local source ${display} is not a git repository`);
  }
  if (!(await hasCommit(repository, lock.commit, owner))) {
    throw new CliError(
      "ref_not_found",
      `pinned commit ${lock.commit} of ${id} not found in local source ${display}; run askfolio project update ${id}`,
    );
  }
  const url = pathToFileURL(repository).href;
  await fetchPinnedCommit({ kind: "git", url, cache }, lock.commit, owner);
  return { repository: cache, commit: lock.commit };
}
