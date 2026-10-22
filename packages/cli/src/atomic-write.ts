// Atomic file replacement (docs/04-snapshot-and-manifest.md §2: `lock.json` "is written
// atomically"): write a temporary file next to the target, fsync it, rename it over the target,
// then fsync the directory. Windows cannot open a directory for fsync: there the directory sync is
// skipped and the degradation logged with --verbose (S02). A rename refused because another process
// briefly holds the target open (EPERM, EBUSY, EACCES on Windows) is retried.
import { randomBytes } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Output } from "./output.js";

const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 50;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function renameWithRetry(from: string, to: string): Promise<void> {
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

/** Replaces `path` with `content` atomically. */
export async function writeFileAtomic(
  path: string,
  content: string,
  output: Output,
): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(temp, "wx");
  try {
    try {
      await handle.writeFile(content, "utf8");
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
