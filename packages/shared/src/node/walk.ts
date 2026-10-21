// Directory walk shared by the tree hash and the snapshot validator. Names are read as raw bytes
// (`readdir` with `encoding: "buffer"`), entries are inspected with `lstat` and symbolic links are
// never followed. Relative paths are POSIX byte strings, whatever the platform: the separator is
// always `/`, so a tree hash computed on Windows equals the one computed on Linux.

import { constants, type Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";

/**
 * Flags for reading a walked file: read only, plus `O_NOFOLLOW` and `O_NONBLOCK` where the
 * platform has them (not on Windows), so an entry replaced after `lstat` by a symbolic link is not
 * followed and one replaced by a FIFO does not block.
 */
export const READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export type EntryKind = "file" | "directory" | "symlink" | "other";

export type WalkEntry = {
  /** POSIX path relative to the walked root, as raw bytes. */
  readonly relative: Buffer;
  /** Path usable with `node:fs`: the root, then `/`, then the relative path. */
  readonly absolute: Buffer;
  /** The last path segment, as raw bytes. */
  readonly name: Buffer;
  /** Number of segments of `relative` (1 for a direct child of the root). */
  readonly depth: number;
  readonly kind: EntryKind;
  /** Size in bytes, for regular files; 0 otherwise. */
  readonly size: number;
};

const SLASH = Buffer.from("/");

function kindOf(stats: Stats): EntryKind {
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "directory";
  if (stats.isSymbolicLink()) return "symlink";
  return "other"; // device, FIFO, socket
}

/**
 * Every entry under `root` (the root itself excluded), depth first, siblings in byte order.
 * Directories are entered; nothing else is opened.
 */
export async function walk(root: string): Promise<WalkEntry[]> {
  const entries: WalkEntry[] = [];
  const rootBytes = Buffer.from(root);

  async function visit(absolute: Buffer, relative: Buffer | null, depth: number): Promise<void> {
    const names = await readdir(absolute, { encoding: "buffer" });
    names.sort(Buffer.compare);
    for (const name of names) {
      const childAbsolute = Buffer.concat([absolute, SLASH, name]);
      const childRelative = relative === null ? name : Buffer.concat([relative, SLASH, name]);
      const stats = await lstat(childAbsolute);
      const kind = kindOf(stats);
      entries.push({
        relative: childRelative,
        absolute: childAbsolute,
        name,
        depth: depth + 1,
        kind,
        size: kind === "file" ? stats.size : 0,
      });
      if (kind === "directory") await visit(childAbsolute, childRelative, depth + 1);
    }
  }

  await visit(rootBytes, null, 0);
  return entries;
}
