// Pinning a project: resolving its ref to a commit (git.ts) and turning the result into the
// `lock.json` entry fields (docs/04-snapshot-and-manifest.md §2). Shared by `project add` and
// `project update`; `pinStep` is the pin step of `build` and `card prepare` (a missing pin, or a
// `ref` or source that changed).
import { join } from "node:path";
import {
  type AskfolioConfig,
  isoSeconds,
  type LockProject,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import type { CliContext } from "./environment.js";
import { CliError } from "./errors.js";
import { type ResolvedRef, type ResolveTarget, resolveRef } from "./git.js";
import { type Pin, pinnedProject } from "./lock-file.js";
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
      pinnedAt: isoSeconds(context.now()),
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

/**
 * Step 1 of the build (docs/07 §2.5), shared with `card prepare` (§2.9): the pin of `original`
 * when its `ref` and source are those of `askfolio.yaml`; otherwise the ref is resolved again,
 * as a new entry when the source changed (or there was none), keeping the build fields when only
 * the `ref` changed. `note` says so; the caller prints it once it knows whether the pin is
 * recorded (`pinNoteLine`).
 */
export async function pinStep(
  input: {
    readonly paths: WorkspacePaths;
    readonly config: AskfolioConfig;
    readonly context: CliContext;
    readonly output: Output;
  },
  project: ProjectConfig,
  original: LockProject | undefined,
): Promise<{ readonly entry: LockProject; readonly note: string | null }> {
  const { paths, config, context, output } = input;
  const ref = project.ref ?? config.defaults.ref;
  if (original !== undefined && original.ref === ref && sameSource(original, project)) {
    return { entry: original, note: null };
  }
  const { pin } = await pinProject(paths, project, ref, context, output);
  const short = shortCommit(pin.commit);
  if (original === undefined) {
    return { entry: pinnedProject(undefined, pin), note: `· ${project.id}: ${ref} → ${short}` };
  }
  if (!sameSource(original, project)) {
    return {
      entry: pinnedProject(undefined, pin),
      note: `· ${project.id}: source changed in askfolio.yaml; ${ref} → ${short}`,
    };
  }
  return {
    entry: pinnedProject(original, pin),
    note: `· ${project.id}: ref changed in askfolio.yaml (${original.ref} → ${ref}); ${ref} → ${short}`,
  };
}

/**
 * The line of a re-pin: `(pinned)` when the project's new lock entry is recorded, `(not
 * recorded)` when the project failed after it, so its entry stays as it was.
 */
export function pinNoteLine(note: string, recorded: boolean): string {
  return `${note} ${recorded ? "(pinned)" : "(not recorded: the project failed)"}`;
}
