// The files stage of `askfolio build` (docs/04-snapshot-and-manifest.md §4; docs/07 §2.5 steps
// 1-2): one project at its pinned commit becomes a filtered file set in
// `.askfolio/work/<id>/files/`, with the filter report `.askfolio/reports/<id>.filter.json`, the
// computed `meta.stack` and `meta.stats`, `filesKey` and `filesHash`. Nothing is moved into the
// snapshot here. The stage runs for every tier: a `summary-only` project's files feed the
// checks of its card and its scan, and never leave `work/` (docs/04 §4, §6.7, AGENTS.md rule 8).
//
// Stages 1 to 6 judge paths only, so they run while the archive streams: what they drop is never
// written, and neither is a binary that stage 9 drops for sure (no lockfile name, not small
// enough to be an LFS pointer). Stages 7 to 15 read the written files; stage 16 checks the totals.
// Each file is recorded with the reason of the first stage that drops it. A file a `keep` glob
// matches is not judged by stages 5, 12 and 13; every other stage judges it as any file
// (docs/04 §4).
//
// Writes happen only under `.askfolio/work/<id>/`, `.askfolio/cache/` (fetch) and
// `.askfolio/reports/`; no link is ever created or followed.
import { lstat, readFile, rm, rmdir, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  type AskfolioConfig,
  DeclaredProjectIdSchema,
  type LockProject,
  type ProjectConfig,
  type ProjectMeta,
  type SnapshotLimits,
} from "@askfolio/shared";
import { MAX_PATH_BYTES, MAX_SEGMENT_BYTES, treeHash, walk } from "@askfolio/shared/node";
import { writeFileAtomic } from "../atomic-write.js";
import { CliError } from "../errors.js";
import { byteOrder, realDirectory } from "../file-system.js";
import type { GitOptions } from "../git.js";
import { compileGlob } from "../globs.js";
import { formatBytes, type Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import {
  type ArchiveEntry,
  extractArchive,
  listTree,
  pathUnder,
  readBlob,
  replaceFile,
  writeEntry,
} from "./archive.js";
import {
  analyzeFile,
  analyzeText,
  isBinaryContent,
  readHead,
  type TextAnalysis,
  utf16Bom,
} from "./encoding.js";
import { cachePath, fetchProject } from "./fetch.js";
import { computeFilesKey } from "./files-key.js";
import {
  CONTROL_SNIFF_BYTES,
  DATA_DUMP_EXTENSIONS,
  DATA_DUMP_MAX_BYTES,
  dependencyDirOf,
  extensionOf,
  FILTER_REASONS,
  type FilterReason,
  inDependencyDir,
  invalidSegment,
  isBinaryByName,
  isGitMetadata,
  isLockfile,
  isManifest,
  isNotebook,
  isSensitive,
  LFS_POINTER_MAX_BYTES,
  LFS_POINTER_PREFIX,
  NOTEBOOK_READ_FACTOR,
  nameOf,
} from "./filter-rules.js";
import { generatedByContent, generatedByName, LinguistAttributes } from "./generated.js";
import { checkCleanCache, isolatedGit, prepareCleanCache } from "./isolated-git.js";
import { rewriteNotebook } from "./notebook.js";
import { detectDependencies, detectLanguages, type SourceText, type Stack } from "./stack.js";
import { workspaceManifestPath } from "./workspace-manifest.js";

/** `.askfolio/reports/<id>.filter.json`. */
export type FilterReport = {
  readonly id: string;
  readonly commit: string;
  /** Kept POSIX paths, in byte order. */
  readonly kept: readonly string[];
  /** Dropped paths with the reason of the first stage that dropped them, in byte order. */
  readonly dropped: readonly { readonly path: string; readonly reason: FilterReason }[];
  /** Number of drops per reason, in stage order; reasons without a drop are absent. */
  readonly countsByReason: Readonly<Partial<Record<FilterReason, number>>>;
};

export type FilesStageInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  /** The project's entry of `config.projects`. */
  readonly project: ProjectConfig;
  /** The project's pin in `lock.json`. */
  readonly lock: LockProject;
  readonly git: GitOptions;
};

export type FilesStageResult = {
  /** `.askfolio/work/<id>/files`. */
  readonly filesDir: string;
  readonly reportPath: string;
  readonly report: FilterReport;
  readonly stack: Stack;
  readonly stats: ProjectMeta["stats"];
  readonly filesKey: string;
  /** Tree hash of `filesDir` (docs/04 §2). */
  readonly filesHash: string;
};

/** Number of directories `project_too_large` lists. */
export const LARGEST_DIRECTORIES = 20;

/**
 * `filesKey` of a project as `askfolio.yaml` and its pin describe it (docs/04 §4.3), in the
 * workspace whose root is `workspaceRoot`.
 */
export function filesKeyOf(
  config: AskfolioConfig,
  project: ProjectConfig,
  commit: string,
  workspaceRoot: string,
): string {
  return computeFilesKey({
    workspaceManifest: workspaceManifestPath(workspaceRoot, project),
    commit,
    tier: project.tier,
    include: project.include,
    exclude: project.exclude,
    keep: project.keep,
    defaultsExclude: config.defaults.exclude,
    limits: config.defaults.limits,
  });
}

/** Case-insensitive collisions (stage 3): full paths and their directories, in archive order. */
class CaseFold {
  readonly #seen = new Map<string, string>();

  /** `true` when `segments` collides with an earlier path; otherwise records it. */
  collides(segments: readonly string[]): boolean {
    const prefixes = segments.map((_, i) => segments.slice(0, i + 1).join("/"));
    for (const prefix of prefixes) {
      const earlier = this.#seen.get(prefix.toLowerCase());
      if (earlier !== undefined && earlier !== prefix) return true;
    }
    for (const prefix of prefixes) this.#seen.set(prefix.toLowerCase(), prefix);
    return false;
  }
}

type Written = {
  readonly path: string;
  readonly segments: readonly string[];
  /** Matched by a `keep` glob: stages 12 and 13 do not judge it. */
  readonly exempt: boolean;
};
type Kept = { readonly path: string; readonly bytes: number; readonly lines: number };

/** The `project_too_large` error: the exceeded limits, then the largest directories. */
function tooLarge(id: string, kept: readonly Kept[], limits: SnapshotLimits): CliError | null {
  const bytes = kept.reduce((sum, file) => sum + file.bytes, 0);
  const overFiles = kept.length > limits.maxProjectFiles;
  const overBytes = bytes > limits.maxProjectBytes;
  if (!overFiles && !overBytes) return null;
  const dirs = new Map<string, { bytes: number; files: number }>();
  for (const file of kept) {
    const segments = file.path.split("/");
    for (let i = 1; i < segments.length; i += 1) {
      const dir = segments.slice(0, i).join("/");
      const entry = dirs.get(dir) ?? { bytes: 0, files: 0 };
      entry.bytes += file.bytes;
      entry.files += 1;
      dirs.set(dir, entry);
    }
  }
  const largest = [...dirs.entries()]
    .sort(([a, x], [b, y]) =>
      overBytes
        ? y.bytes - x.bytes || y.files - x.files || byteOrder(a, b)
        : y.files - x.files || y.bytes - x.bytes || byteOrder(a, b),
    )
    .slice(0, LARGEST_DIRECTORIES);
  const lines = [
    `project ${id} is too large after filtering: ${kept.length} files, ${bytes} bytes (${formatBytes(bytes)})`,
  ];
  if (overFiles)
    lines.push(`${kept.length} files exceed maxProjectFiles ${limits.maxProjectFiles}`);
  if (overBytes) lines.push(`${bytes} bytes exceed maxProjectBytes ${limits.maxProjectBytes}`);
  lines.push(
    largest.length === 0
      ? "every file is at the top level of the repository"
      : `largest directories (exclude some in askfolio.yaml, or raise the limits):`,
  );
  for (const [dir, entry] of largest) {
    lines.push(`  ${formatBytes(entry.bytes).padStart(10)}  ${entry.files} files  ${dir}/`);
  }
  return new CliError("project_too_large", lines.join("\n"));
}

/** The `--verbose` lines of a report: kept and dropped totals, then the count per reason. */
export function filterCountLines(report: FilterReport): string[] {
  const lines = [
    `${report.id}: kept ${report.kept.length} files, dropped ${report.dropped.length}`,
  ];
  for (const reason of FILTER_REASONS) {
    const count = report.countsByReason[reason];
    if (count !== undefined) lines.push(`  ${reason}: ${count}`);
  }
  return lines;
}

/** Number of directories the stage-5 warning lists before `and <n> more`. */
export const DEPENDENCY_WARNING_DIRECTORIES = 10;

/**
 * The warning of stage 5 (docs/04 §4.2), or `null` when it dropped nothing: the number of files,
 * the directories they lie under with their counts (largest first, then byte order, at most
 * `DEPENDENCY_WARNING_DIRECTORIES`), the two remedies and the report's path (`report`, POSIX,
 * relative to the workspace).
 */
export function dependencyDirWarning(
  id: string,
  dropped: FilterReport["dropped"],
  report: string,
): string | null {
  const counts = new Map<string, number>();
  for (const entry of dropped) {
    if (entry.reason !== "dependency-dir") continue;
    const dir = dependencyDirOf(entry.path.split("/"));
    if (dir === null) {
      throw new CliError(
        "internal_error",
        `${entry.path} was dropped as dependency-dir under no dependency directory`,
      );
    }
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const dirs = [...counts.entries()].sort(([a, x], [b, y]) => y - x || byteOrder(a, b));
  const listed = dirs
    .slice(0, DEPENDENCY_WARNING_DIRECTORIES)
    .map(([dir, count]) => `${dir}/ (${count})`);
  const more = dirs.length - DEPENDENCY_WARNING_DIRECTORIES;
  if (more > 0) listed.push(`and ${more} more`);
  const files = total === 1 ? "1 tracked file" : `${total} tracked files`;
  return `${id}: ${files} dropped under directories named like dependency or build output: ${listed.join(", ")}; if a directory holds source code, list "<directory>/**" under keep of ${id} in askfolio.yaml; otherwise list it under exclude, which also silences this warning; see ${report}`;
}

/** Prints the filter counts per reason as debug lines (`build --verbose`, docs/07 §1.1). */
export function printFilterCounts(report: FilterReport, output: Output): void {
  for (const line of filterCountLines(report)) output.debug(line);
}

/** Runs the files stage for one project (docs/04 §4). */
export async function runFilesStage(input: FilesStageInput): Promise<FilesStageResult> {
  const { paths, config, project, lock, git } = input;
  const id = DeclaredProjectIdSchema.parse(project.id);
  const { commit } = lock;
  const limits = config.defaults.limits;
  const filesKey = filesKeyOf(config, project, commit, paths.root);
  // The workspace's askfolio.yaml, when this repository holds it: never a file of the snapshot.
  const manifestPath = workspaceManifestPath(paths.root, project);
  const output = git.output;

  // Every directory the stage writes in is a real one; the work directory starts empty.
  await realDirectory(paths.stateDir);
  await realDirectory(paths.cacheDir);
  await realDirectory(paths.workDir);
  await realDirectory(paths.reportsDir);
  const workProject = join(paths.workDir, id);
  await rm(workProject, { recursive: true, force: true });
  await realDirectory(workProject);
  const filesDir = join(workProject, "files");
  await realDirectory(filesDir);

  // Content is read from the bare cache under a configuration the CLI controls: no filter driver
  // of the owner ever runs (isolated-git.ts). Only the fetch uses the owner's configuration.
  const isolated = await isolatedGit(paths.cacheDir, git);
  const cache = cachePath(paths, id);
  await prepareCleanCache(cache, isolated);
  const fetched = await fetchProject({ paths, id, lock }, git);
  await checkCleanCache(fetched.repository, isolated);
  const reader = isolated.options;
  const tree = await listTree(fetched.repository, commit, reader);
  const gitlinks = new Set<string>();
  const attributeFiles = new Map<string, string>();
  for (const [path, entry] of tree) {
    if (entry.type === "commit") gitlinks.add(path);
    else if (entry.type === "blob" && nameOf(path) === ".gitattributes") {
      attributeFiles.set(path, await readBlob(fetched.repository, entry.oid, reader));
    }
  }
  const attributes = new LinguistAttributes(attributeFiles);

  const include = project.include.map(compileGlob);
  const exclude = [...project.exclude, ...config.defaults.exclude].map(compileGlob);
  const keep = project.keep.map(compileGlob);
  const isKept = (path: string) => keep.some((match) => match(path));
  const prefixBytes = Buffer.byteLength(`projects/${id}/files/`);
  const dropped: { path: string; reason: FilterReason }[] = [];
  const drop = (path: string, reason: FilterReason) => dropped.push({ path, reason });
  const caseFold = new CaseFold();
  const written: Written[] = [];

  // Stages 1 to 6 (and the sure part of 9), while the archive streams.
  const pathStages = (entry: ArchiveEntry): FilterReason | "write" | null => {
    const { path, segments } = entry;
    const invalid =
      segments.some(
        (segment) =>
          invalidSegment(segment) !== null || Buffer.byteLength(segment) > MAX_SEGMENT_BYTES,
      ) || prefixBytes + Buffer.byteLength(path) > MAX_PATH_BYTES;
    if (invalid) return entry.type === "directory" ? null : "invalid-path";
    if (isGitMetadata(segments)) return entry.type === "directory" ? null : "git-metadata";
    if (entry.type === "directory") {
      if (gitlinks.has(path)) return "submodule";
      return null;
    }
    if (entry.type === "link") return "symlink";
    if (entry.type === "other") {
      throw new CliError(
        "internal_error",
        `unexpected entry type in the archive of ${commit}: ${JSON.stringify(path)}`,
      );
    }
    if (caseFold.collides(segments)) return "case-collision";
    if (!include.some((match) => match(path))) return "not-included";
    if (exclude.some((match) => match(path))) return "excluded";
    if (inDependencyDir(segments) && !isKept(path)) return "dependency-dir";
    const name = nameOf(path);
    if (isSensitive(name)) return "sensitive-name";
    if (path === manifestPath) return "workspace-manifest";
    if (isBinaryByName(name) && !isLockfile(name) && entry.size >= LFS_POINTER_MAX_BYTES) {
      return "binary-extension";
    }
    return "write";
  };

  await extractArchive(
    fetched.repository,
    commit,
    reader,
    isolated.attributesFile,
    async (entry) => {
      const decision = pathStages(entry);
      if (decision === null) return;
      if (decision === "write") {
        await writeEntry(filesDir, entry.segments, entry.content);
        written.push({ path: entry.path, segments: entry.segments, exempt: isKept(entry.path) });
        return;
      }
      if (decision === "submodule") {
        output.warn(`submodule ${entry.path} skipped; declare it as its own project`);
      }
      drop(entry.path, decision);
    },
  );

  const absolute = (file: Written) => pathUnder(filesDir, file.segments);

  // Stage 7: lockfiles are read with the manifests, then dropped.
  const manifests: SourceText[] = [];
  const lockfiles = new Map<string, string>();
  const remaining: Written[] = [];
  for (const file of written) {
    const name = nameOf(file.path);
    if (isLockfile(name)) {
      lockfiles.set(file.path, (await readFile(absolute(file))).toString("utf8"));
      await unlink(absolute(file));
      drop(file.path, "lockfile");
      continue;
    }
    if (isManifest(name)) {
      manifests.push({ path: file.path, text: (await readFile(absolute(file))).toString("utf8") });
    }
    remaining.push(file);
  }
  const dependencies = detectDependencies(manifests, lockfiles);

  // Stages 8 to 15, file by file.
  const kept: Kept[] = [];
  for (const file of remaining) {
    const reason = await contentStages(file, absolute(file), limits, attributes, kept);
    if (reason !== null) {
      await unlink(absolute(file));
      drop(file.path, reason);
    }
  }

  // Leave no directory that only held dropped files.
  const dirs = (await walk(filesDir)).filter((entry) => entry.kind === "directory");
  for (const dir of dirs.sort((a, b) => b.depth - a.depth)) {
    await rmdir(dir.absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
    });
  }
  await checkTree(filesDir, kept);

  kept.sort((a, b) => byteOrder(a.path, b.path));
  dropped.sort((a, b) => byteOrder(a.path, b.path));
  const countsByReason: Partial<Record<FilterReason, number>> = {};
  for (const reason of FILTER_REASONS) {
    const count = dropped.filter((entry) => entry.reason === reason).length;
    if (count > 0) countsByReason[reason] = count;
  }
  const report: FilterReport = {
    id,
    commit,
    kept: kept.map((file) => file.path),
    dropped,
    countsByReason,
  };
  const reportPath = join(paths.reportsDir, `${id}.filter.json`);
  await writeFileAtomic(reportPath, `${JSON.stringify(report, null, 2)}\n`, output);

  // Stage 5 drops tracked files only, which may be source code: always said (docs/04 §4.2).
  const warning = dependencyDirWarning(
    id,
    dropped,
    relative(paths.root, reportPath).split(sep).join("/"),
  );
  if (warning !== null) output.warn(warning);

  // Stage 16: nothing is silently truncated.
  const overLimit = tooLarge(id, kept, limits);
  if (overLimit !== null) throw overLimit;

  const stack: Stack = { languages: detectLanguages(kept), dependencies };
  const stats: ProjectMeta["stats"] = {
    fileCount: kept.length,
    lines: kept.reduce((sum, file) => sum + file.lines, 0),
    bytes: kept.reduce((sum, file) => sum + file.bytes, 0),
  };
  return {
    filesDir,
    reportPath,
    report,
    stack,
    stats,
    filesKey,
    filesHash: await treeHash(filesDir),
  };
}

/**
 * Stages 8 to 15 for one written file: the drop reason, or `null` after the file was kept (and
 * rewritten when its transformation changed it).
 */
async function contentStages(
  file: Written,
  path: string,
  limits: SnapshotLimits,
  attributes: LinguistAttributes,
  kept: Kept[],
): Promise<FilterReason | null> {
  const stats = await lstat(path);
  if (!stats.isFile()) {
    throw new CliError(
      "internal_error",
      `${file.path} is not a regular file in the work directory`,
    );
  }
  const name = nameOf(file.path);
  const head = await readHead(path, Math.min(stats.size, CONTROL_SNIFF_BYTES));
  // 8: Git LFS pointers.
  if (
    stats.size < LFS_POINTER_MAX_BYTES &&
    head.subarray(0, LFS_POINTER_PREFIX.length).equals(LFS_POINTER_PREFIX)
  ) {
    return "lfs-pointer";
  }
  // 9: binaries by extension.
  if (isBinaryByName(name)) return "binary-extension";
  // 10: binaries by content; a UTF-16 BOM is detected first.
  const utf16 = utf16Bom(head);
  if (utf16 === null && isBinaryContent(head)) return "binary-content";
  // 11: encoding and line endings.
  const notebook = isNotebook(name);
  // A notebook is collected up to NOTEBOOK_READ_FACTOR times maxFileBytes (its rewrite usually
  // shrinks it); beyond that it is too large.
  const cap = notebook ? limits.maxFileBytes * NOTEBOOK_READ_FACTOR : limits.maxFileBytes;
  const decoded = await analyzeFile(path, utf16 ?? "utf-8", cap);
  if (decoded === null) return "encoding";
  // 12: minified and generated, unless kept; a notebook's content is judged rewritten (stage 14).
  if (!file.exempt && generatedByName(file.path, attributes)) return "generated";
  // A notebook beyond the read cap cannot be rewritten, hence not judged: too large.
  if (notebook && decoded.text === null) return "too-large";
  let text: TextAnalysis = decoded;
  let rewritten: string | null = null;
  if (notebook) {
    rewritten = decoded.text === null ? null : rewriteNotebook(decoded.text);
    if (rewritten !== null) text = analyzeText(rewritten);
  }
  if (!file.exempt && generatedByContent(name, text)) return "generated";
  // 13: data dumps, unless kept.
  if (
    !file.exempt &&
    DATA_DUMP_EXTENSIONS.has(extensionOf(name)) &&
    text.bytes > DATA_DUMP_MAX_BYTES
  ) {
    return "data-dump";
  }
  // 14: notebooks that do not parse.
  if (notebook && rewritten === null) return "notebook";
  // 15: file size after transformation.
  if (text.bytes > limits.maxFileBytes || text.text === null) return "too-large";

  if (rewritten !== null) await replaceFile(path, rewritten);
  else if (decoded.changed) await replaceFile(path, text.text);
  kept.push({ path: file.path, bytes: text.bytes, lines: text.lines });
  return null;
}

/** The work directory holds exactly the kept files, all regular files (rules 4 and 8). */
async function checkTree(filesDir: string, kept: readonly Kept[]): Promise<void> {
  const expected = new Set(kept.map((file) => file.path));
  for (const entry of await walk(filesDir)) {
    const path = entry.relative.toString("utf8");
    if (entry.kind === "directory") continue;
    if (entry.kind !== "file" || !expected.delete(path)) {
      throw new CliError("internal_error", `unexpected entry in the work directory: ${path}`);
    }
  }
  if (expected.size > 0) {
    throw new CliError(
      "internal_error",
      `kept files missing from the work directory: ${[...expected].join(", ")}`,
    );
  }
}
