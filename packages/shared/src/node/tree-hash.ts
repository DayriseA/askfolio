// Tree hash (docs/04-snapshot-and-manifest.md §2), used for `filesHash` and `dirHash`: every
// regular file as `<posix path>\0<sha256 of content>\n`, the lines sorted by byte order, then the
// SHA-256 of their concatenation, lowercase hex. Directories, empty or not, contribute nothing;
// anything that is not a regular file is skipped (the snapshot validator rejects it, rule 8).
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { walk } from "./walk.js";

/** `O_NOFOLLOW` where the platform has it (not on Windows). */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** Lowercase hex SHA-256 of a file's content, streamed; a symbolic link is refused. */
export async function sha256File(path: string | Buffer): Promise<string> {
  const hash = createHash("sha256");
  const handle = await open(path, READ_FLAGS);
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      hash.update(chunk as Buffer);
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/** A regular file of a tree: its POSIX path relative to the tree root and its content hash. */
export type TreeFile = { readonly path: string | Uint8Array; readonly sha256: string };

const NUL = Buffer.from([0]);
const LF = Buffer.from("\n");

/** The tree hash of a list of files, in any order. */
export function treeHashOf(files: Iterable<TreeFile>): string {
  const lines: Buffer[] = [];
  for (const file of files) {
    const path = typeof file.path === "string" ? Buffer.from(file.path, "utf8") : file.path;
    lines.push(Buffer.concat([path, NUL, Buffer.from(file.sha256, "ascii"), LF]));
  }
  lines.sort(Buffer.compare);
  const hash = createHash("sha256");
  for (const line of lines) hash.update(line);
  return hash.digest("hex");
}

/** The tree hash of the regular files under `dir`, paths relative to `dir`. */
export async function treeHash(dir: string): Promise<string> {
  const files: TreeFile[] = [];
  for (const entry of await walk(dir)) {
    if (entry.kind === "file") {
      files.push({ path: entry.relative, sha256: await sha256File(entry.absolute) });
    }
  }
  return treeHashOf(files);
}
