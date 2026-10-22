// `snapshot.tar` (docs/04-snapshot-and-manifest.md §9.1 rule 2): the validated snapshot as a
// reproducible archive, with `tar-stream` (S09). Regular files and directories only, POSIX paths
// relative to the snapshot root (directories with a trailing `/`), sorted by the byte order of
// their path, mtime 0, uid and gid 0, empty user and group names, files `0444`, directories
// `0555`. Modes and ownership are set in the archive, never read from the owner's file system, so
// the same snapshot yields a byte-identical archive on Windows, macOS and Linux.
//
// Each file is hashed while it is archived: the caller compares the archived content with the
// validated tree hashes, so a file changed between validation and packaging cannot ship unseen.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { READ_FLAGS, walk } from "@askfolio/shared/node";
import { pack } from "tar-stream";
import { CliError } from "../errors.js";

export const TAR_FILE_MODE = 0o444;
export const TAR_DIRECTORY_MODE = 0o555;
const EPOCH = new Date(0);

/** One archived regular file: its POSIX path relative to the snapshot root and content hash. */
export type ArchivedFile = { readonly path: string; readonly sha256: string };

export type TarResult = {
  /** SHA-256 of the archive bytes. */
  readonly sha256: string;
  readonly bytes: number;
  readonly files: readonly ArchivedFile[];
};

function header(name: string, type: "file" | "directory", size: number) {
  return {
    name,
    type,
    size,
    mode: type === "file" ? TAR_FILE_MODE : TAR_DIRECTORY_MODE,
    uid: 0,
    gid: 0,
    uname: "",
    gname: "",
    mtime: EPOCH,
  };
}

function entryDone(write: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    write((error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Archives the snapshot under `snapshotDir` into `destination` (a file stream, or a sink that
 * only counts for `--dry-run` sizes). Refuses anything that is not a regular file or a directory.
 */
export async function writeSnapshotTar(
  snapshotDir: string,
  destination: Writable,
): Promise<TarResult> {
  const entries = (await walk(snapshotDir)).sort((a, b) => Buffer.compare(a.relative, b.relative));
  for (const entry of entries) {
    if (entry.kind !== "file" && entry.kind !== "directory") {
      throw new CliError(
        "snapshot_invalid",
        `.askfolio/snapshot/${entry.relative.toString("utf8")} is not a regular file or a directory`,
      );
    }
  }

  const archive = pack();
  const hash = createHash("sha256");
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  const written = pipeline(archive, counter, destination);

  const files: ArchivedFile[] = [];
  const feed = (async () => {
    for (const entry of entries) {
      const path = entry.relative.toString("utf8");
      if (entry.kind === "directory") {
        await entryDone((done) => archive.entry(header(`${path}/`, "directory", 0), done));
        continue;
      }
      const handle = await open(entry.absolute, READ_FLAGS);
      try {
        const { size } = await handle.stat();
        const fileHash = createHash("sha256");
        let read = 0;
        const sinkDone = entryDone((done) => {
          const sink = archive.entry(header(path, "file", size), done);
          const source = handle.createReadStream({ autoClose: false });
          const tap = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              fileHash.update(chunk);
              read += chunk.length;
              callback(null, chunk);
            },
          });
          pipeline(source, tap, sink).catch((error: Error) => done(error));
        });
        await sinkDone;
        if (read !== size) {
          throw new CliError(
            "snapshot_invalid",
            `.askfolio/snapshot/${path} changed while it was archived; run askfolio push again`,
          );
        }
        files.push({ path, sha256: fileHash.digest("hex") });
      } finally {
        await handle.close();
      }
    }
    archive.finalize();
  })();

  try {
    await feed;
  } catch (error) {
    archive.destroy(error as Error);
    await written.catch(() => undefined);
    throw error;
  }
  await written;
  return { sha256: hash.digest("hex"), bytes, files };
}
