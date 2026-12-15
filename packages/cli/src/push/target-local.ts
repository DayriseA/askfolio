// Target `local:<dir>` (docs/07-maintainer-cli.md §2.6, docs/04 §9.2): the validated snapshot
// copied into a directory that docker compose mounts read-only at `/snapshot` in the generic image
// (docs/10 §6). No image, no Convex deploy, no request to the service. Platform-neutral: plain
// file copies, no POSIX mode is needed.
//
// `<dir>` is refused (`target_not_snapshot`, exit 10) unless it does not exist, is empty or holds
// a `manifest.json`, so a wrong path cannot wipe unrelated files; a directory overlapping the
// workspace's `.askfolio/` is refused too. The copy is staged inside `<dir>`, in
// `.askfolio-staging-<hex>` (so every move stays on one file system, even when `<dir>` is a mount
// point), and checked against the snapshot's tree hash; then the previous entries other than
// `manifest.json` are removed, the new ones moved in, and the new `manifest.json` replaces the
// previous one last. `<dir>` itself is kept (a bind mount keeps working). A push writes
// `PUSH_MARK` in `<dir>` before it removes or moves any entry and removes it after the move of
// `manifest.json`, so a push interrupted at any point leaves a `manifest.json` or that mark, and the
// next push may replace the directory; a leftover staging directory is tolerated by the check and
// removed by the next push.
import { createHash, randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { MANIFEST_PATH } from "@askfolio/shared";
import { treeHash, walk } from "@askfolio/shared/node";
import { renameWithRetry } from "../atomic-write.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import { STATE_DIR, type WorkspacePaths } from "../workspace.js";

/** Name prefix of the staging directory a push creates inside `<dir>`. */
export const STAGING_PREFIX = ".askfolio-staging-";

const isStaging = (name: string): boolean => name.startsWith(STAGING_PREFIX);

/**
 * The file a push writes in `<dir>` before its first change of the entries and removes after the
 * move of `manifest.json`: a directory that holds it is one a push was writing when it stopped.
 */
export const PUSH_MARK = ".askfolio-push-in-progress";

/** A Git Bash (MSYS) drive path: `/c/Users/…` is `C:\Users\…` on Windows. */
const MSYS_DRIVE_PATH = /^\/([A-Za-z])(?:\/|$)/;

/**
 * The absolute directory of a `local:` target, resolved against `cwd`. On Windows a Git Bash
 * drive path (`/c/…`, which Git Bash passes unconverted inside `local:/c/…`) means that drive.
 */
export function localTargetDir(
  spec: string,
  cwd: string,
  platform: NodeJS.Platform,
  output: Output,
): string {
  let path = spec;
  const drive = platform === "win32" ? MSYS_DRIVE_PATH.exec(spec) : null;
  if (drive?.[1] !== undefined) {
    path = `${drive[1].toUpperCase()}:\\${spec.slice(3).replace(/\//g, "\\")}`;
    output.debug(`local target ${spec} read as the Windows path ${path}`);
  }
  return (platform === "win32" ? win32 : posix).resolve(cwd, path);
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function refuse(dir: string, reason: string): CliError {
  return new CliError(
    "target_not_snapshot",
    `${dir} ${reason}; push --target local: only replaces an empty directory or one holding a snapshot (manifest.json)`,
  );
}

/** Checks that `dir` may receive the snapshot. */
export async function checkLocalTarget(dir: string, paths: WorkspacePaths): Promise<void> {
  if (contains(dir, paths.stateDir) || contains(paths.stateDir, dir)) {
    throw refuse(dir, `overlaps the workspace's ${STATE_DIR}/`);
  }
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!stats.isDirectory()) throw refuse(dir, "is not a directory");
  const names = (await readdir(dir)).filter((name) => !isStaging(name));
  if (names.length === 0 || names.includes(PUSH_MARK)) return;
  const manifest = await lstat(join(dir, MANIFEST_PATH)).catch(() => null);
  if (manifest === null || !manifest.isFile()) {
    throw refuse(dir, "is not empty and holds no manifest.json");
  }
}

/** SHA-256 of `<dir>/manifest.json`, or `null` when it is missing. */
export async function manifestSha256Of(dir: string): Promise<string | null> {
  try {
    return createHash("sha256")
      .update(await readFile(join(dir, MANIFEST_PATH)))
      .digest("hex");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Number and total size of the snapshot's regular files (the `--dry-run` summary). */
export async function snapshotSize(
  snapshotDir: string,
): Promise<{ readonly files: number; readonly bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await walk(snapshotDir)) {
    if (entry.kind === "file") {
      files += 1;
      bytes += entry.size;
    }
  }
  return { files, bytes };
}

async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(to);
  for (const entry of await walk(from)) {
    const target = join(to, ...entry.relative.toString("utf8").split("/"));
    if (entry.kind === "directory") await mkdir(target);
    else if (entry.kind === "file") await copyFile(entry.absolute, target);
    else
      throw new CliError(
        "snapshot_invalid",
        `${entry.relative.toString("utf8")} is not a regular file or a directory`,
      );
  }
}

/**
 * Replaces the content of `dir` with the snapshot, whose tree hash is `expectedTreeHash`.
 * `rename` is injectable so tests can make a move fail.
 */
export async function pushLocal(
  dir: string,
  paths: WorkspacePaths,
  expectedTreeHash: string,
  output: Output,
  rename: (from: string, to: string) => Promise<void> = renameWithRetry,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const stagingName = `${STAGING_PREFIX}${randomBytes(4).toString("hex")}`;
  const staging = join(dir, stagingName);
  try {
    await copyTree(paths.snapshotDir, staging);
    const copied = await treeHash(staging);
    if (copied !== expectedTreeHash) {
      throw new CliError(
        "snapshot_invalid",
        `${STATE_DIR}/snapshot changed while it was copied; run askfolio push again`,
      );
    }
    await writeFile(join(dir, PUSH_MARK), "");
    // Previous entries, and staging directories an interrupted push left, go first.
    for (const name of await readdir(dir)) {
      if (name !== MANIFEST_PATH && name !== stagingName && name !== PUSH_MARK) {
        await rm(join(dir, name), { recursive: true, force: true, maxRetries: 3 });
      }
    }
    for (const name of await readdir(staging)) {
      if (name !== MANIFEST_PATH) await rename(join(staging, name), join(dir, name));
    }
    await rename(join(staging, MANIFEST_PATH), join(dir, MANIFEST_PATH));
    await rm(join(dir, PUSH_MARK), { force: true, maxRetries: 3 });
    output.debug(`snapshot copied to ${dir} through ${staging}`);
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  const written = await treeHash(dir);
  if (written !== expectedTreeHash) {
    throw new CliError(
      "snapshot_invalid",
      `${dir} does not hold the pushed snapshot after the copy (another process wrote to it?)`,
    );
  }
}
