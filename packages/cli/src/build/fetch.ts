// Fetch (docs/04-snapshot-and-manifest.md §4.1): makes the pinned commit of a project readable
// by `git archive`. A git source is fetched into its bare cache `.askfolio/cache/<id>.git` with
// `git fetch --no-tags --depth 1 origin <commit>` (skipped when the cache already holds it); a
// local source is the repository itself, read at the pinned commit, so uncommitted changes are
// ignored by construction. The source and commit are the pin of `lock.json`: the build re-pins
// first when `askfolio.yaml` moved the ref (task 11).
import { join } from "node:path";
import type { LockProject } from "@askfolio/shared";
import { CliError } from "../errors.js";
import { fetchPinnedCommit, type GitOptions, hasCommit, isGitWorkTree } from "../git.js";
import { localSourcePath } from "../source.js";
import type { WorkspacePaths } from "../workspace.js";

/** A repository holding the pinned commit: a bare cache or a local work tree. */
export type FetchedProject = { readonly repository: string; readonly commit: string };

export async function fetchProject(
  project: { readonly paths: WorkspacePaths; readonly id: string; readonly lock: LockProject },
  git: GitOptions,
): Promise<FetchedProject> {
  const { paths, id, lock } = project;
  if (lock.source.kind === "git") {
    const cache = join(paths.cacheDir, `${id}.git`);
    await fetchPinnedCommit({ kind: "git", url: lock.source.url, cache }, lock.commit, git);
    return { repository: cache, commit: lock.commit };
  }
  const display = JSON.stringify(lock.source.path);
  const repository = localSourcePath(paths.root, lock.source.path);
  if (!(await isGitWorkTree(repository, git))) {
    throw new CliError("source_unreachable", `local source ${display} is not a git repository`);
  }
  if (!(await hasCommit(repository, lock.commit, git))) {
    throw new CliError(
      "ref_not_found",
      `pinned commit ${lock.commit} of ${id} not found in local source ${display}; run askfolio project update ${id}`,
    );
  }
  return { repository, commit: lock.commit };
}
