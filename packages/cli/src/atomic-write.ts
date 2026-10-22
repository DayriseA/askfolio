// Atomic file replacement (docs/04-snapshot-and-manifest.md §2: `lock.json` "is written
// atomically"): write a temporary file next to the target, fsync it, rename it over the target,
// then fsync the directory. Windows cannot open a directory for fsync: there the directory sync is
// skipped and the degradation logged with --verbose (S02). A rename refused because another process
// briefly holds the target open (EPERM, EBUSY, EACCES on Windows) is retried.
//
// A directory cannot be renamed over a non-empty one: `replaceDirectory` moves the previous one
// aside first, then moves the new one in and deletes the previous one (the project directories of
// the snapshot, task 11). A crash between the two renames leaves the previous directory at its
// backup path, from which the next build restores it.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { open, rename, rm, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Output } from "./output.js";

const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 50;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `rename`, retried on Windows while another process briefly holds the source or target. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || process.platform !== "win32" || attempt >= RENAME_RETRIES) throw error;
      await delay(RENAME_RETRY_DELAY_MS * (attempt + 1));
    }
  }
}

async function syncDirectory(dir: string, output: Output): Promise<void> {
  if (process.platform === "win32") {
    output.debug(`directory fsync is not supported on win32; skipped for ${dir}`);
    return;
  }
  try {
    const handle = await open(dir, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    output.debug(`directory fsync failed for ${dir}: ${(error as Error).message}; skipped`);
  }
}

/** Replaces `path` with `content` (UTF-8 text, or bytes written as they are) atomically. */
export async function writeFileAtomic(
  path: string,
  content: string | Uint8Array,
  output: Output,
): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(temp, "wx");
  try {
    try {
      if (typeof content === "string") await handle.writeFile(content, "utf8");
      else await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  await syncDirectory(dir, output);
}

/**
 * Replaces the directory `target` with `source` (same file system): `target` is renamed to
 * `backup`, `source` to `target`, then `backup` is deleted. When the second rename fails, the
 * previous directory is moved back before the error is rethrown.
 */
export async function replaceDirectory(
  source: string,
  target: string,
  backup: string,
  output: Output,
): Promise<void> {
  await rm(backup, { recursive: true, force: true, maxRetries: 3 });
  const hadTarget = existsSync(target);
  if (hadTarget) await renameWithRetry(target, backup);
  try {
    await renameWithRetry(source, target);
  } catch (error) {
    if (hadTarget) await renameWithRetry(backup, target).catch(() => undefined);
    throw error;
  }
  await syncDirectory(dirname(target), output);
  await rm(backup, { recursive: true, force: true, maxRetries: 3 });
}
