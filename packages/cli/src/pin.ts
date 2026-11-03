// Pinning a project: resolving its ref to a commit (git.ts) and turning the result into the
// `lock.json` entry fields (docs/04-snapshot-and-manifest.md §2). Shared by `project add` and
// `project update`, and by `build` later (a missing pin, or a `ref` that changed).
import { join } from "node:path";
import type { LockProject, ProjectConfig, Tier } from "@askfolio/shared";
import type { CliContext } from "./environment.js";
import { CliError } from "./errors.js";
import { type ResolvedRef, type ResolveTarget, resolveRef } from "./git.js";
import type { Pin } from "./lock-file.js";
import type { Output } from "./output.js";
import { classifySource, isSourceProblem, localSourcePath } from "./source.js";
import type { WorkspacePaths } from "./workspace.js";

/** Where git resolves the refs of a project. */
export function resolveTargetOf(paths: WorkspacePaths, id: string, source: string): ResolveTarget {
  const kind = classifySource(source);
  if (isSourceProblem(kind)) throw new CliError("invalid_config", kind.message);
  return kind.kind === "git"
    ? { kind: "git", url: kind.url, cache: join(paths.cacheDir, `${id}.git`) }
    : { kind: "local", path: localSourcePath(paths.root, kind.path), display: kind.path };
}

function lockSourceOf(
  source: string,
  target: ResolveTarget,
  resolvedRef: string,
): LockProject["source"] {
  // A local path is recorded as the owner wrote it; it never reaches the snapshot (docs/04 §3.1).
  return target.kind === "git"
    ? { kind: "git", url: target.url, resolvedRef }
    : { kind: "local", path: source, resolvedRef };
}

export type PinResult = {
  readonly pin: Pin;
  readonly target: ResolveTarget;
  readonly resolved: ResolvedRef;
};

/** Resolves `ref` of a project and returns its pin. */
export async function pinProject(
  paths: WorkspacePaths,
  project: { readonly id: string; readonly source: string; readonly tier: Tier },
  ref: string,
  context: CliContext,
  output: Output,
): Promise<PinResult> {
  const target = resolveTargetOf(paths, project.id, project.source);
  const resolved = await resolveRef(target, ref, { env: context.env, output });
  return {
    target,
    resolved,
    pin: {
      ref,
      commit: resolved.commit,
      committedAt: resolved.committedAt,
      source: lockSourceOf(project.source, target, resolved.resolvedRef),
      tier: project.tier,
      pinnedAt: context
        .now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z"),
    },
  };
}

/** Whether the pin's source is the source `askfolio.yaml` declares. */
export function sameSource(entry: LockProject, project: ProjectConfig): boolean {
  const kind = classifySource(project.source);
  if (isSourceProblem(kind)) return false;
  return kind.kind === "git"
    ? entry.source.kind === "git" && entry.source.url === kind.url
    : entry.source.kind === "local" && entry.source.path === project.source;
}

/** The commit as printed: its first 10 hex digits. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 10);
}
