// `filesKey` (docs/04-snapshot-and-manifest.md §4.3): the hash of every input that affects a
// project's `files/`: commit, tier, effective `include`, `exclude`, `defaults.exclude`, limits,
// `FILTER_RULES_VERSION`, and the path of the workspace's `askfolio.yaml` when the project's
// repository holds it (task 53). A project is re-filtered when it differs from `lock.json`.
//
// The inputs are serialised as one JSON array in a fixed order (glob lists keep the owner's order)
// and hashed with SHA-256, lowercase hex, so the key has the `lock.json` hash format.
import { createHash } from "node:crypto";
import type { SnapshotLimits, Tier } from "@askfolio/shared";
import { FILTER_RULES_VERSION } from "./filter-rules.js";

export type FilesKeyInput = {
  readonly commit: string;
  readonly tier: Tier;
  /** Effective `include` (default `["**"]`). */
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly defaultsExclude: readonly string[];
  readonly limits: SnapshotLimits;
  /**
   * The path of the workspace's `askfolio.yaml` in the project's repository, which the files stage
   * drops (`workspace-manifest`), or `null`; an input only when not `null`, so the key of every
   * other project is unchanged (task 53).
   */
  readonly workspaceManifest?: string | null;
  /** Defaults to `FILTER_RULES_VERSION`. */
  readonly filterRulesVersion?: number;
};

export function computeFilesKey(input: FilesKeyInput): string {
  const canonical = JSON.stringify([
    "askfolio-files-key",
    input.commit,
    input.tier,
    [...input.include],
    [...input.exclude],
    [...input.defaultsExclude],
    [input.limits.maxFileBytes, input.limits.maxProjectBytes, input.limits.maxProjectFiles],
    input.filterRulesVersion ?? FILTER_RULES_VERSION,
    ...(input.workspaceManifest == null ? [] : [["workspace-manifest", input.workspaceManifest]]),
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
