// Packaging of `askfolio push` (docs/04-snapshot-and-manifest.md §9.1, docs/07 §2.6): the
// directory `.askfolio/outgoing/<pushId>/` with exactly `snapshot.tar`, the generated
// `Dockerfile` and `push.json`. It is the whole build context of the owner image, so nothing else
// of the workspace (caches of private repositories, `lock.json`, `askfolio.yaml`, reports) can
// reach the image. The archived content is checked against the validated snapshot: every
// project's tree hash, `manifest.json`, `PROFILE.md` and `index.md`.
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  MANIFEST_PATH,
  type PushDescriptor,
  PushDescriptorSchema,
  type ResolvedManifest,
  snapshotVersionOf,
} from "@askfolio/shared";
import { treeHashOf } from "@askfolio/shared/node";
import { renameWithRetry, writeFileAtomic } from "../atomic-write.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import { cliVersion } from "../version.js";
import { STATE_DIR, type WorkspacePaths } from "../workspace.js";
import { renderDockerfile } from "./dockerfile.js";
import { type ArchivedFile, writeSnapshotTar } from "./tar.js";

export const TAR_NAME = "snapshot.tar";
export const DOCKERFILE_NAME = "Dockerfile";
export const DESCRIPTOR_NAME = "push.json";

/** `<YYYYMMDDTHHMMSSZ>-<8 hex>`, UTC (docs/04 §9.1). */
export function newPushId(now: Date): string {
  return `${snapshotVersionOf(now.toISOString())}-${randomBytes(4).toString("hex")}`;
}

export function outgoingRoot(paths: WorkspacePaths): string {
  return join(paths.stateDir, "outgoing");
}

/** Fails unless the archived files are exactly the validated snapshot. */
export function checkArchivedContent(
  files: readonly ArchivedFile[],
  manifest: ResolvedManifest,
  manifestSha256: string,
): void {
  const byPath = new Map(files.map((file) => [file.path, file.sha256]));
  const problems: string[] = [];
  if (byPath.get(MANIFEST_PATH) !== manifestSha256) problems.push(MANIFEST_PATH);
  if (byPath.get(manifest.profile.path) !== manifest.profile.sha256) {
    problems.push(manifest.profile.path);
  }
  if (byPath.get(manifest.index.path) !== manifest.index.sha256) problems.push(manifest.index.path);
  for (const project of manifest.projects) {
    const prefix = `projects/${project.id}/`;
    const tree = files
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({ path: file.path.slice(prefix.length), sha256: file.sha256 }));
    if (treeHashOf(tree) !== project.dirHash) problems.push(`projects/${project.id}`);
  }
  if (problems.length > 0) {
    throw new CliError(
      "snapshot_invalid",
      `${STATE_DIR}/snapshot changed while it was packaged (${problems.join(", ")}); run askfolio push again`,
    );
  }
}

export type Packaged = {
  readonly pushId: string;
  readonly dir: string;
  readonly descriptor: PushDescriptor;
};

/** Writes `.askfolio/outgoing/<pushId>/`: the archive first, then `Dockerfile`, then `push.json`. */
export async function packageSnapshot(input: {
  readonly paths: WorkspacePaths;
  readonly pushId: string;
  readonly now: Date;
  readonly manifest: ResolvedManifest;
  readonly manifestSha256: string;
  readonly baseImage: string;
  readonly output: Output;
}): Promise<Packaged> {
  const { paths, pushId, manifest, manifestSha256, baseImage, output } = input;
  const snapshotVersion = snapshotVersionOf(manifest.builtAt);
  await mkdir(outgoingRoot(paths), { recursive: true });
  const dir = join(outgoingRoot(paths), pushId);
  await mkdir(dir); // a new push id: fails rather than reuse a directory

  const tarPath = join(dir, TAR_NAME);
  const partial = `${tarPath}.partial`;
  let result: Awaited<ReturnType<typeof writeSnapshotTar>>;
  try {
    const stream = createWriteStream(partial, { flags: "wx" });
    result = await writeSnapshotTar(paths.snapshotDir, stream);
    const handle = await open(partial, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    checkArchivedContent(result.files, manifest, manifestSha256);
    await renameWithRetry(partial, tarPath);
  } catch (error) {
    await unlink(partial).catch(() => undefined);
    throw error;
  }

  await writeFileAtomic(
    join(dir, DOCKERFILE_NAME),
    renderDockerfile(baseImage, snapshotVersion, pushId),
    output,
  );
  const descriptor = PushDescriptorSchema.parse({
    formatVersion: 1,
    pushId,
    createdAt: input.now.toISOString(),
    cliVersion: cliVersion(),
    snapshotVersion,
    manifestSha256,
    tarSha256: result.sha256,
    tarBytes: result.bytes,
    baseImage,
  } satisfies PushDescriptor);
  await writeFileAtomic(
    join(dir, DESCRIPTOR_NAME),
    `${JSON.stringify(descriptor, null, 2)}\n`,
    output,
  );
  return { pushId, dir, descriptor };
}
