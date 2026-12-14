// File-system helpers shared by the commands: reading a file that may be missing, creating a
// directory that must be a real one, and the byte order of the paths in every report.
import { lstat, mkdir, readFile } from "node:fs/promises";
import { CliError } from "./errors.js";

/** Reads a file, or `null` when it does not exist; its text with `"utf8"`. */
export async function readOptional(path: string): Promise<Buffer | null>;
export async function readOptional(path: string, encoding: "utf8"): Promise<string | null>;
export async function readOptional(
  path: string,
  encoding?: "utf8",
): Promise<Buffer | string | null> {
  try {
    return encoding === undefined ? await readFile(path) : await readFile(path, encoding);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The text of `path`, or `null` when it is not a regular file or cannot be read. */
export async function readRegularFile(path: string): Promise<string | null> {
  try {
    return (await lstat(path)).isFile() ? await readFile(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** Creates `dir` if needed (its parent must exist) and checks that it is a real directory. */
export async function realDirectory(dir: string): Promise<void> {
  await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stats = await lstat(dir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new CliError(
      "internal_error",
      `${dir} must be a directory, not a link or a file; remove it and run the build again`,
    );
  }
}

/** Compares POSIX paths by their UTF-8 bytes (the order of every report). */
export function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
