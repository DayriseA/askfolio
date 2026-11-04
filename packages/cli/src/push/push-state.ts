// `.askfolio/push-state.json` (docs/07-maintainer-cli.md §1.4): per target string, the last
// successful push. Only the CLI reads and writes it. It is validated on read and before every
// write, written atomically, and updated only when a push succeeds (§2.6).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PushDescriptorSchema, SnapshotVersionNameSchema, schemaIssues } from "@askfolio/shared";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-write.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";

const LABEL = ".askfolio/push-state.json";

// The fields push.json shares with this file reuse its schemas (docs/04 §9.1).
const { pushId, createdAt, manifestSha256 } = PushDescriptorSchema.shape;

export const PushStateEntrySchema = z.strictObject({
  pushId,
  pushedAt: createdAt,
  snapshotVersion: SnapshotVersionNameSchema,
  manifestSha256,
  /** The generic image of the owner image; `null` for a `local:` target, which builds no image. */
  baseImage: z.string().min(1).nullable(),
  /**
   * The `org.opencontainers.image.revision` of that generic image (task 37); absent for `local:`
   * targets and in entries written before task 37, which then differ from any `fly:` image.
   */
  baseImageRevision: z.string().min(1).optional(),
  /** `registry.fly.io/<app>:<pushId>`; absent for `local:` targets. */
  image: z.string().min(1).optional(),
  /** Project id → `dirHash` of the pushed snapshot. */
  projects: z.record(z.string(), manifestSha256),
});
export type PushStateEntry = z.infer<typeof PushStateEntrySchema>;

export const PushStateSchema = z.record(z.string().min(1), PushStateEntrySchema);
export type PushState = z.infer<typeof PushStateSchema>;

export function pushStatePath(paths: WorkspacePaths): string {
  return join(paths.stateDir, "push-state.json");
}

/** The push state; `{}` when the file does not exist. An invalid file fails with exit 3. */
export async function readPushState(paths: WorkspacePaths): Promise<PushState> {
  let text: string;
  try {
    text = await readFile(pushStatePath(paths), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliError(
      "invalid_config",
      `${LABEL} is not valid JSON; delete it (the next push of every target then ships as new)`,
    );
  }
  const result = PushStateSchema.safeParse(value);
  if (!result.success) {
    const details = schemaIssues(result.error)
      .map((issue) => `${LABEL}: ${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new CliError(
      "invalid_config",
      `${details}\ndelete ${LABEL} (the next push of every target then ships as new)`,
    );
  }
  return result.data;
}

/** Records the successful push of `target`, keeping the other targets' entries. */
export async function recordPush(
  paths: WorkspacePaths,
  target: string,
  entry: PushStateEntry,
  output: Output,
): Promise<void> {
  const state = await readPushState(paths);
  const next = PushStateSchema.parse({ ...state, [target]: PushStateEntrySchema.parse(entry) });
  await writeFileAtomic(pushStatePath(paths), `${JSON.stringify(next, null, 2)}\n`, output);
}
