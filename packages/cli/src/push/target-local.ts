// Target `local:<dir>` (docs/07-maintainer-cli.md §2.6, docs/04 §9.2): the validated snapshot
// copied into a directory that docker compose mounts read-only at `/snapshot` in the generic image
// (docs/10 §6). No image, no Convex deploy, no request to the service. Platform-neutral: plain
// file copies, no POSIX mode is needed (S02).
//
// `<dir>` is refused (`target_not_snapshot`, exit 10) unless it does not exist, is empty or holds
// a `manifest.json`, so a wrong path cannot wipe unrelated files; a directory overlapping the
// workspace's `.askfolio/` is refused too. The copy is staged next to `<dir>` and checked against
// the snapshot's tree hash, then moved in: `<dir>` itself is kept (a bind mount keeps working), its
// previous entries other than `manifest.json` are removed, the new ones moved in, and the new
// `manifest.json` replaces the previous one last. A push interrupted at any point leaves a
// `manifest.json` in a directory that was a snapshot, so the next push may replace it.
import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { MANIFEST_PATH } from "@askfolio/shared";
import { treeHash, walk } from "@askfolio/shared/node";
import { renameWithRetry } from "../atomic-write.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import { STATE_DIR, type WorkspacePaths } from "../workspace.js";

/** A Git Bash (MSYS) drive path: `/c/Users/…` is `C:\Users\…` on Windows (S71). */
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

/** Checks that `dir` may receive the snapshot; returns whether it exists. */
export async function checkLocalTarget(dir: string, paths: WorkspacePaths): Promise<boolean> {
  if (contains(dir, paths.stateDir) || contains(paths.stateDir, dir)) {
    throw refuse(dir, `overlaps the workspace's ${STATE_DIR}/`);
  }
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!stats.isDirectory()) throw refuse(dir, "is not a directory");
  const names = await readdir(dir);
  if (names.length === 0) return true;
  const manifest = await lstat(join(dir, MANIFEST_PATH)).catch(() => null);
  if (manifest === null || !manifest.isFile()) {
    throw refuse(dir, "is not empty and holds no manifest.json");
  }
  return true;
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

/** Replaces the content of `dir` with the snapshot, whose tree hash is `expectedTreeHash`. */
export async function pushLocal(
  dir: string,
  paths: WorkspacePaths,
  expectedTreeHash: string,
  output: Output,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const staging = join(
    dirname(dir),
    `.${basename(dir)}.askfolio-${randomBytes(4).toString("hex")}`,
  );
  try {
    await copyTree(paths.snapshotDir, staging);
    const copied = await treeHash(staging);
    if (copied !== expectedTreeHash) {
      throw new CliError(
        "snapshot_invalid",
        `${STATE_DIR}/snapshot changed while it was copied; run askfolio push again`,
      );
    }
    for (const name of await readdir(dir)) {
      if (name !== MANIFEST_PATH) {
        await rm(join(dir, name), { recursive: true, force: true, maxRetries: 3 });
      }
    }
    for (const name of await readdir(staging)) {
      if (name !== MANIFEST_PATH) await renameWithRetry(join(staging, name), join(dir, name));
    }
    await renameWithRetry(join(staging, MANIFEST_PATH), join(dir, MANIFEST_PATH));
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
