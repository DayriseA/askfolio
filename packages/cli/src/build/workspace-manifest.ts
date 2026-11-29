// The workspace's own `askfolio.yaml` never enters a snapshot (docs/04-snapshot-and-manifest.md
// §1.3, §4.2 stage 6, task 53): it holds every project's `card.restrictions` and
// `card.forbiddenTerms`, which are private (D25). A project whose local source holds the workspace
// (`source: .`, or a repository that contains it) would otherwise copy a committed `askfolio.yaml`
// into its `files/`; the files stage drops that path with reason `workspace-manifest`, and the path
// is an input of the project's `filesKey`, so a directory built before the rule is filtered again.
//
// Both rules apply whatever `askfolio.yaml` declares: making them depend on a declared list would
// make a project's `filesKey` flip when the first list is added or the last removed, and a
// sequence of edits and targeted builds could then leave the manifest in a snapshot `push`
// accepts. They are the one exception to "a workspace without lists behaves as before task 53": a
// project whose source holds the workspace has its files filtered again, once.
//
// Decision (this module, docs/04 §4.2): the path is computed from the local source's directory and
// the workspace root, both after resolving symbolic links when they exist (as written otherwise),
// and compared with the archive's paths exactly; a source that is a URL cannot be told to hold the
// workspace, so its files are not concerned (a repository fetched from a host is not the workspace's
// working copy).
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectConfig } from "@askfolio/shared";
import { classifySource, isSourceProblem, localSourcePath } from "../source.js";
import { CONFIG_FILE } from "../workspace.js";

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The POSIX path of `file` relative to `dir` when `file` lies inside `dir` (not `dir` itself), or
 * `null`: a relative path that is `..` or starts with `../` leaves `dir`, while a name such as
 * `..portfolio` is a directory inside it.
 */
export function pathWithin(dir: string, file: string): string | null {
  const inner = relative(dir, file);
  if (inner === "" || inner === ".." || inner.startsWith(`..${sep}`) || isAbsolute(inner)) {
    return null;
  }
  return inner.split(sep).join("/");
}

/**
 * The POSIX path, relative to the root of `project`'s repository, of the workspace's
 * `askfolio.yaml` when the project's local source holds it; `null` otherwise.
 */
export function workspaceManifestPath(
  workspaceRoot: string,
  project: Pick<ProjectConfig, "source">,
): string | null {
  const source = classifySource(project.source);
  if (isSourceProblem(source) || source.kind !== "local") return null;
  const sourceDir = real(localSourcePath(workspaceRoot, source.path));
  return pathWithin(sourceDir, join(real(workspaceRoot), CONFIG_FILE));
}

/**
 * `true` when `profile` (as `askfolio.yaml` writes it) names the workspace's `askfolio.yaml`, as
 * written or after resolving links: the snapshot would publish the manifest whole as `PROFILE.md`.
 */
export function profileIsManifest(workspaceRoot: string, profile: string): boolean {
  const path = localSourcePath(workspaceRoot, profile);
  const manifest = join(workspaceRoot, CONFIG_FILE);
  return resolve(path) === resolve(manifest) || real(path) === real(manifest);
}
