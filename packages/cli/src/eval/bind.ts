// Tier binding of eval cases (docs/07-maintainer-cli.md §2.7, docs/06-security-and-abuse.md §12,
// S05): a placeholder `<public>`, `<private>` or `<summary-only>`, in `project:<tier>` scopes and
// anywhere else in a case (messages, offer text, expectations; S88), stands for the first project
// of that tier in the workspace's `.askfolio/snapshot/manifest.json`, ordered alphabetically by id.
// A case naming a tier no project has is skipped as `skipped: no <tier> project`.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ResolvedManifest, ResolvedManifestSchema, TIERS, type Tier } from "@askfolio/shared";
import { CliError } from "../errors.js";
import type { WorkspacePaths } from "../workspace.js";
import { type EvalCase, placeholderTiers, TIER_PLACEHOLDER } from "./cases.js";

/** The project bound to each tier, `null` when the manifest has none. */
export type TierBindings = { readonly [T in Tier]: string | null };

/** The first project id of each tier, in code-unit order of the ids. */
export function tierBindings(manifest: Pick<ResolvedManifest, "projects">): TierBindings {
  const first = (tier: Tier): string | null => {
    const ids = manifest.projects.filter((p) => p.tier === tier).map((p) => p.id);
    ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return ids[0] ?? null;
  };
  return {
    public: first("public"),
    private: first("private"),
    "summary-only": first("summary-only"),
  };
}

/**
 * The workspace's built manifest, or `null` when there is none. A manifest that does not parse is
 * `snapshot_invalid` (exit 8).
 */
export async function readWorkspaceManifest(
  paths: WorkspacePaths,
): Promise<ResolvedManifest | null> {
  const path = join(paths.snapshotDir, "manifest.json");
  let textValue: string;
  try {
    textValue = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(textValue);
  } catch {
    throw new CliError("snapshot_invalid", `${path} is not valid JSON; run askfolio build`);
  }
  const result = ResolvedManifestSchema.safeParse(json);
  if (!result.success) {
    throw new CliError("snapshot_invalid", `${path} is not a valid manifest; run askfolio build`);
  }
  return result.data;
}

export type BoundCase =
  | { readonly status: "bound"; readonly case: EvalCase }
  | { readonly status: "skipped"; readonly reason: string };

function substitute<T>(value: T, bindings: TierBindings): T {
  if (typeof value === "string") {
    return value.replace(TIER_PLACEHOLDER, (_match, tier: Tier) => bindings[tier] ?? "") as T;
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, bindings)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, substitute(item, bindings)]),
    ) as T;
  }
  return value;
}

/** Binds the placeholders of `evalCase`, or skips it when a tier it names has no project. */
export function bindCase(evalCase: EvalCase, bindings: TierBindings): BoundCase {
  const tiers = placeholderTiers(evalCase);
  const missing = TIERS.find((tier) => tiers.includes(tier) && bindings[tier] === null);
  if (missing !== undefined) return { status: "skipped", reason: `skipped: no ${missing} project` };
  return { status: "bound", case: tiers.length === 0 ? evalCase : substitute(evalCase, bindings) };
}
