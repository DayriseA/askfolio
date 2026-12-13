// The plan of `askfolio push` (docs/07-maintainer-cli.md §2.6): each project of the manifest
// compared with the last successful push to the same target, as `changed` (its `dirHash`
// differs), `new` or `unchanged`, then the projects of that push the manifest no longer lists, as
// `removed`. The plan is informational: every push ships the whole snapshot (D4). Nothing is to
// push when the manifest, the base image reference and its revision all equal the last
// successful push to the target (a push recorded without `baseImageRevision` differs from any
// `fly:` image; a `local:` target has neither).
import type { ResolvedManifest } from "@askfolio/shared";
import { idColumnWidth } from "../output.js";
import type { PushStateEntry } from "./push-state.js";

export type PlanStatus = "changed" | "new" | "unchanged" | "removed";

export type PlanEntry = {
  readonly id: string;
  readonly status: PlanStatus;
  /** `dirHash` in the snapshot; `null` for `removed`. */
  readonly dirHash: string | null;
  /** `dirHash` at the last push; `null` for `new`. */
  readonly previousDirHash: string | null;
};

export type Plan = {
  readonly entries: readonly PlanEntry[];
  readonly nothingToPush: boolean;
};

export function computePlan(
  manifest: ResolvedManifest,
  manifestSha256: string,
  baseImage: string | null,
  baseImageRevision: string | null,
  previous: PushStateEntry | undefined,
): Plan {
  const before = previous?.projects ?? {};
  const entries: PlanEntry[] = manifest.projects.map((project) => {
    const previousDirHash = Object.hasOwn(before, project.id) ? (before[project.id] ?? null) : null;
    const status: PlanStatus =
      previousDirHash === null
        ? "new"
        : previousDirHash === project.dirHash
          ? "unchanged"
          : "changed";
    return { id: project.id, status, dirHash: project.dirHash, previousDirHash };
  });
  const listed = new Set(manifest.projects.map((project) => project.id));
  for (const [id, dirHash] of Object.entries(before)) {
    if (!listed.has(id))
      entries.push({ id, status: "removed", dirHash: null, previousDirHash: dirHash });
  }
  const nothingToPush =
    previous !== undefined &&
    previous.manifestSha256 === manifestSha256 &&
    previous.baseImage === baseImage &&
    (previous.baseImageRevision ?? null) === baseImageRevision;
  return { entries, nothingToPush };
}

const abbreviated = (hash: string): string => `${hash.slice(0, 4)}…`;

/**
 * The plan lines: `  <status padded to 11><id padded to the longest id plus 3>`, and for a
 * changed project `(dirHash <new>… ≠ <previous>…)`.
 */
export function planLines(plan: Plan): string[] {
  const width = idColumnWidth(plan.entries);
  return plan.entries.map((entry) => {
    const head = `  ${entry.status.padEnd(11)}`;
    if (entry.status === "changed" && entry.dirHash !== null && entry.previousDirHash !== null) {
      return `${head}${entry.id.padEnd(width)}(dirHash ${abbreviated(entry.dirHash)} ≠ ${abbreviated(entry.previousDirHash)})`;
    }
    return `${head}${entry.id}`;
  });
}
