// Stage 1 of the file filter pipeline (docs/04-snapshot-and-manifest.md §4.2): `git archive
// --format=tar <commit>` streamed into a `tar-stream` extractor, entry by entry; the archive is
// never buffered. `git archive` reads attributes from the archived tree, so a committed
// `export-ignore` excludes paths and uncommitted `.gitattributes` changes have no effect.
//
// The archive is read from the bare cache under the controlled configuration of
// `isolated-git.ts`: no filter driver of the owner runs. It also runs with `core.autocrlf=false`,
// `core.eol=lf` and an empty `core.attributesFile`, so the content is the committed bytes (stage
// 11 normalises line endings) and Git LFS files stay pointers (stage 8 drops them).
// `core.protectNTFS=false` lets git for Windows read a tree holding names NTFS refuses (`aux.c`,
// `a:b`), as git on Linux does: git checks nothing out, and stage 1 drops those names on every
// platform (S66).
//
// Every entry path is checked before the caller sees it: an absolute path, or a `.`, `..` or empty
// segment (with `/` or `\` as separator) would escape or alias the target directory, and fails the
// project. Writing is the caller's choice, through `writeEntry`, which creates files exclusively
// under the target directory and never follows a link.
import { constants } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { extract } from "tar-stream";
import { CliError } from "../errors.js";
import { type GitOptions, gitReason, runGit, spawnError, spawnGit } from "../git.js";

export type ArchiveEntryType = "file" | "directory" | "link" | "other";

export type ArchiveEntry = {
  /** POSIX path relative to the repository root, without a trailing `/`. */
  readonly path: string;
  readonly segments: readonly string[];
  /** `link`: a symbolic or hard link; `other`: any other tar entry type. */
  readonly type: ArchiveEntryType;
  readonly size: number;
  /** The entry content; `extractArchive` drains whatever the callback leaves unread. */
  readonly content: AsyncIterable<Uint8Array>;
};

const ESCAPING_SEGMENT = new Set(["", ".", ".."]);

/** The segments of a tar entry name; fails on a path that could escape the target directory. */
export function archiveSegments(name: string, commit: string): string[] {
  const trimmed = name.endsWith("/") ? name.slice(0, -1) : name;
  const unsafe =
    trimmed === "" ||
    trimmed.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.split(/[\\/]/).some((segment) => ESCAPING_SEGMENT.has(segment));
  if (unsafe) {
    throw new CliError(
      "source_unreachable",
      `the archive of ${commit} contains the unsafe path ${JSON.stringify(name)}; nothing was kept`,
    );
  }
  return trimmed.split("/");
}

function entryType(type: string | null | undefined): ArchiveEntryType {
  if (type === "file" || type === "contiguous-file") return "file";
  if (type === "directory") return "directory";
  if (type === "symlink" || type === "link") return "link";
  return "other";
}

async function drain(stream: AsyncIterable<Uint8Array>): Promise<void> {
  for await (const _ of stream) {
    // Discard.
  }
}

/**
 * Streams `git archive --format=tar <commit>` of `repository` (the bare cache) and calls
 * `onEntry` for each entry, in archive order. `git` must be the controlled options of
 * `isolatedGit`, whose empty attributes file is `attributesFile`. Fails with
 * `source_unreachable` when git fails.
 */
export async function extractArchive(
  repository: string,
  commit: string,
  git: GitOptions,
  attributesFile: string,
  onEntry: (entry: ArchiveEntry) => Promise<void>,
): Promise<void> {
  const child = spawnGit(
    [
      "-c",
      `core.attributesFile=${attributesFile}`,
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.eol=lf",
      "-c",
      "core.protectNTFS=false",
      "-C",
      repository,
      "archive",
      "--format=tar",
      commit,
    ],
    git,
    { GIT_LFS_SKIP_SMUDGE: "1" },
  );
  const stderr: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const exit = new Promise<number>((resolveExit, rejectExit) => {
    child.on("error", (error: NodeJS.ErrnoException) => rejectExit(spawnError(error)));
    child.on("close", (code) => resolveExit(code ?? 1));
  });
  // Every line git printed: the cause (`error: invalid path …`) precedes the final `fatal:`.
  const failure = (code: number) => {
    const lines = Buffer.concat(stderr)
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const reason =
      lines.length > 0 ? lines.join("; ") : gitReason({ code, stdout: "", stderr: "" });
    return new CliError("source_unreachable", `git archive of ${commit} failed: ${reason}`);
  };

  const extractor = extract();
  child.stdout.pipe(extractor);
  try {
    for await (const entry of extractor) {
      const header = entry.header;
      // tar-stream entries are streams of Buffer chunks; their typings yield `unknown`.
      const content = entry as unknown as AsyncIterable<Uint8Array>;
      const segments = archiveSegments(header.name, commit);
      await onEntry({
        path: segments.join("/"),
        segments,
        type: entryType(header.type),
        size: header.size ?? 0,
        content,
      });
      await drain(content);
    }
  } catch (error) {
    child.stdout.unpipe(extractor);
    child.kill();
    const code = await exit.catch(() => 1);
    if (error instanceof CliError) throw error;
    if (code !== 0) throw failure(code);
    throw error;
  }
  const code = await exit;
  if (code !== 0) throw failure(code);
}

const WRITE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

/** The absolute path of `segments` under `root`; fails if it would leave `root`. */
export function pathUnder(root: string, segments: readonly string[]): string {
  const target = resolve(root, ...segments);
  const rel = relative(resolve(root), target);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new CliError(
      "internal_error",
      `refusing to write outside ${root}: ${segments.join("/")}`,
    );
  }
  return target;
}

/**
 * Writes `content` to a new file at `segments` under `root`, creating the parent directories.
 * The file is created exclusively (`O_EXCL`, plus `O_NOFOLLOW` where the platform has it): an
 * existing entry, a link included, is never overwritten or followed.
 */
export async function writeEntry(
  root: string,
  segments: readonly string[],
  content: AsyncIterable<Uint8Array>,
): Promise<void> {
  const target = pathUnder(root, segments);
  if (segments.length > 1) {
    await mkdir(pathUnder(root, segments.slice(0, -1)), { recursive: true });
  }
  const handle = await open(target, WRITE_FLAGS, 0o644);
  try {
    for await (const chunk of content) await handle.write(chunk);
  } finally {
    await handle.close();
  }
}

/**
 * Replaces the regular file `path` (written by `writeEntry`) with `text`: the file is removed
 * and created again exclusively, so a link put in its place is never followed. (Opening with
 * `O_TRUNC` alone is refused on Windows.)
 */
export async function replaceFile(path: string, text: string): Promise<void> {
  await unlink(path);
  const handle = await open(path, WRITE_FLAGS, 0o644);
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
}

/** A tree entry of `git ls-tree -r`. */
export type TreeEntry = { readonly mode: string; readonly type: string; readonly oid: string };

/**
 * Every entry of the commit's tree, recursively (`git ls-tree -r -z --full-tree`), by POSIX path.
 * Submodule gitlinks have type `commit`.
 */
export async function listTree(
  repository: string,
  commit: string,
  git: GitOptions,
): Promise<Map<string, TreeEntry>> {
  const result = await runGit(
    ["-C", repository, "ls-tree", "-r", "-z", "--full-tree", commit],
    git,
  );
  if (result.code !== 0) {
    throw new CliError(
      "source_unreachable",
      `cannot list the tree of ${commit}: ${gitReason(result)}`,
    );
  }
  const entries = new Map<string, TreeEntry>();
  for (const record of result.stdout.split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    if (tab === -1 || mode === undefined || type === undefined || oid === undefined) continue;
    entries.set(record.slice(tab + 1), { mode, type, oid });
  }
  return entries;
}

/** The content of a blob, as UTF-8 text (`git cat-file blob`). */
export async function readBlob(repository: string, oid: string, git: GitOptions): Promise<string> {
  const result = await runGit(["-C", repository, "cat-file", "blob", oid], git);
  if (result.code !== 0) {
    throw new CliError("source_unreachable", `cannot read blob ${oid}: ${gitReason(result)}`);
  }
  return result.stdout;
}
