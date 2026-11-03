// Snapshot validator (docs/04-snapshot-and-manifest.md §3.3), shared by the CLI (end of `build`,
// `push` before packaging) and the service (startup). It only reads: it works on a read-only
// tree (files 0444, directories 0555, as in the owner image), never follows a symbolic link and
// never opens anything but a regular file. File contents are hashed as streams; only
// `manifest.json`, `meta.json` and `CARD.md` (for its provenance line, rule 5) are read whole, up
// to `MAX_METADATA_BYTES`.
import { type FileHandle, open, stat } from "node:fs/promises";
import type { z } from "zod";
import { cardProvenanceLine } from "../card-provenance.js";
import {
  INDEX_PATH,
  MANIFEST_PATH,
  MAX_FILE_BYTES_CEILING,
  PROFILE_PATH,
  ProjectMetaSchema,
  type ResolvedManifest,
  ResolvedManifestSchema,
  schemaIssues,
} from "../snapshot.js";
import { SUPPORTED_FORMAT_VERSIONS } from "../versions.js";
import { sha256File, type TreeFile, treeHashOf } from "./tree-hash.js";
import { READ_FLAGS, type WalkEntry, walk } from "./walk.js";

/** The rule numbers of docs/04 §3.3. */
export type SnapshotRule = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export type SnapshotViolation = {
  readonly rule: SnapshotRule;
  /** POSIX path relative to the snapshot root (`.` for the root); control characters escaped. */
  readonly path: string;
  readonly message: string;
};

export type SnapshotValidation =
  | {
      readonly ok: true;
      readonly manifest: ResolvedManifest;
      /** The entries of the validated walk, so a caller need not walk the snapshot again. */
      readonly entries: readonly WalkEntry[];
    }
  | { readonly ok: false; readonly violations: readonly SnapshotViolation[] };

export type ValidateSnapshotOptions = {
  /** `formatVersion` values accepted (rule 1). Default: `SUPPORTED_FORMAT_VERSIONS`. */
  readonly supportedFormatVersions?: readonly number[];
};

/** Largest `manifest.json`, `meta.json` or `CARD.md` read: the ceiling of `limits.maxFileBytes`. */
export const MAX_METADATA_BYTES = MAX_FILE_BYTES_CEILING;
/** Longest path segment, in bytes (rule 10). */
export const MAX_SEGMENT_BYTES = 255;
/** Longest path relative to the snapshot root, in bytes (rule 10). */
export const MAX_PATH_BYTES = 1024;

const TOP_LEVEL = new Map<string, WalkEntry["kind"]>([
  [MANIFEST_PATH, "file"],
  [INDEX_PATH, "file"],
  ["profile", "directory"],
  ["projects", "directory"],
]);
const PROJECT_ENTRIES = new Map<string, WalkEntry["kind"]>([
  ["CARD.md", "file"],
  ["meta.json", "file"],
  ["files", "directory"],
]);
const META_FIELDS = ["id", "title", "tier", "commit", "cardPromptVersion"] as const;

const lossy = new TextDecoder("utf-8");
const strict = new TextDecoder("utf-8", { fatal: true });
const CONTROL = /\p{Cc}/u;
const CONTROL_GLOBAL = /\p{Cc}/gu;

/** A byte path as text: invalid UTF-8 becomes U+FFFD, control characters `\uXXXX`. */
function display(bytes: Uint8Array): string {
  return lossy
    .decode(bytes)
    .replace(
      CONTROL_GLOBAL,
      (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
    );
}

function issuePath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? "(root)" : path.map(String).join(".");
}

function describeIssues(error: z.ZodError): string[] {
  return schemaIssues(error).map((issue) => `${issuePath(issue.path)}: ${issue.message}`);
}

/** Reads a regular file as UTF-8 text; `null` and a reason when that is not possible. */
async function readText(
  entry: WalkEntry | undefined,
): Promise<{ value: string; error: null } | { value: null; error: string }> {
  if (entry === undefined) return { value: null, error: "missing" };
  if (entry.kind !== "file") return { value: null, error: "not a regular file" };
  if (entry.size > MAX_METADATA_BYTES) {
    return { value: null, error: `larger than ${MAX_METADATA_BYTES} bytes` };
  }
  // Opened without following links; size and type checked again on the open descriptor.
  let handle: FileHandle;
  try {
    handle = await open(entry.absolute, READ_FLAGS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      return { value: null, error: "not a regular file" };
    }
    throw error;
  }
  let bytes: Buffer;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return { value: null, error: "not a regular file" };
    if (stats.size > MAX_METADATA_BYTES) {
      return { value: null, error: `larger than ${MAX_METADATA_BYTES} bytes` };
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  try {
    return { value: strict.decode(bytes), error: null };
  } catch {
    return { value: null, error: "not valid UTF-8" };
  }
}

/** Reads and parses a JSON file; `null` and a reason when that is not possible. */
async function readJson(
  entry: WalkEntry | undefined,
): Promise<{ value: unknown; error: null } | { value: null; error: string }> {
  const text = await readText(entry);
  if (text.error !== null) return text;
  try {
    return { value: JSON.parse(text.value) as unknown, error: null };
  } catch (error) {
    return { value: null, error: `unparsable JSON (${(error as Error).message})` };
  }
}

/**
 * The problem of a `CARD.md` whose provenance line is not `expected` (§3.3 rule 5, §6.4), or
 * `null`: the card opens with its H1 title, one blank line, then exactly that line.
 */
function provenanceProblem(card: string, expected: string): string | null {
  const lines = card.split("\n", 3);
  if (!(lines[0] ?? "").startsWith("# ")) return "line 1 is not the H1 title";
  if (lines[1] !== "") return "line 2 is not empty";
  const found = lines[2] ?? "";
  if (found === expected) return null;
  return `line 3 is not the provenance line of meta.json: expected ${JSON.stringify(expected)}, found ${JSON.stringify(found.slice(0, 200))}`;
}

/**
 * Validates the snapshot rooted at `dir` against every rule of docs/04 §3.3. The service's own
 * rule (a `private` project needs `ASKFOLIO_JUDGE_API_KEY`) is not checked here. I/O errors other
 * than a missing root (for example an unreadable directory) are thrown.
 */
export async function validateSnapshot(
  dir: string,
  options: ValidateSnapshotOptions = {},
): Promise<SnapshotValidation> {
  const supported = options.supportedFormatVersions ?? SUPPORTED_FORMAT_VERSIONS;
  const violations: SnapshotViolation[] = [];
  const add = (rule: SnapshotRule, path: string, message: string): void => {
    violations.push({ rule, path, message });
  };

  try {
    if (!(await stat(dir)).isDirectory()) {
      add(1, ".", "the snapshot root is not a directory");
      return { ok: false, violations };
    }
  } catch {
    add(1, ".", "the snapshot root does not exist");
    return { ok: false, violations };
  }

  const entries = await walk(dir);
  const byPath = new Map<string, WalkEntry>();
  for (const entry of entries) byPath.set(entry.relative.toString("latin1"), entry);
  const get = (path: string): WalkEntry | undefined =>
    byPath.get(Buffer.from(path).toString("latin1"));

  // Rules 8 and 10, entry by entry.
  for (const entry of entries) {
    const path = display(entry.relative);
    if (entry.kind === "symlink") add(8, path, "symbolic link");
    else if (entry.kind === "other") add(8, path, "not a regular file or a directory");

    let name: string | null = null;
    try {
      name = strict.decode(entry.name);
    } catch {
      add(10, path, "path segment is not valid UTF-8");
    }
    if (name !== null && CONTROL.test(name))
      add(10, path, "path segment contains a control character");
    if (entry.name.includes(0x5c)) add(10, path, "path segment contains a backslash");
    if (entry.name.length > MAX_SEGMENT_BYTES) {
      add(10, path, `path segment longer than ${MAX_SEGMENT_BYTES} bytes`);
    }
    if (entry.relative.length > MAX_PATH_BYTES) {
      add(10, path, `path longer than ${MAX_PATH_BYTES} bytes`);
    }
  }

  // Rule 2: top-level entries and `profile/`.
  for (const entry of entries) {
    const path = display(entry.relative);
    if (entry.depth === 1) {
      const expected = TOP_LEVEL.get(entry.name.toString("latin1"));
      if (expected === undefined) add(2, path, "unexpected top-level entry");
      else if (expected === "directory" && entry.kind !== "directory") {
        add(2, path, "must be a directory");
      }
    } else if (
      entry.depth === 2 &&
      entry.relative.subarray(0, 8).toString("latin1") === "profile/"
    ) {
      if (entry.name.toString("latin1") !== "PROFILE.md" || entry.kind !== "file") {
        add(2, path, "profile/ may contain PROFILE.md only");
      }
    }
  }

  // Rule 1: the manifest.
  let manifest: ResolvedManifest | null = null;
  const manifestJson = await readJson(get(MANIFEST_PATH));
  if (manifestJson.error !== null) {
    add(1, MANIFEST_PATH, `manifest.json ${manifestJson.error}`);
  } else {
    const formatVersion = (manifestJson.value as { formatVersion?: unknown } | null)?.formatVersion;
    if (typeof formatVersion !== "number" || !supported.includes(formatVersion)) {
      add(
        1,
        MANIFEST_PATH,
        `unsupported formatVersion ${JSON.stringify(formatVersion) ?? "(missing)"}; supported: ${supported.join(", ")}`,
      );
    } else {
      const parsed = ResolvedManifestSchema.safeParse(manifestJson.value);
      if (parsed.success) manifest = parsed.data;
      else for (const message of describeIssues(parsed.error)) add(1, MANIFEST_PATH, message);
    }
  }

  // Rule 3: profile and index, and their hashes.
  const hashes = new Map<WalkEntry, string>();
  const hashOf = async (entry: WalkEntry): Promise<string> => {
    let hash = hashes.get(entry);
    if (hash === undefined) {
      hash = await sha256File(entry.absolute);
      hashes.set(entry, hash);
    }
    return hash;
  };
  for (const [path, key] of [
    [PROFILE_PATH, "profile"],
    [INDEX_PATH, "index"],
  ] as const) {
    const entry = get(path);
    if (entry?.kind !== "file") {
      add(3, path, entry === undefined ? "missing" : "not a regular file");
    } else if (manifest !== null && (await hashOf(entry)) !== manifest[key].sha256) {
      add(3, path, `SHA-256 differs from manifest.json ${key}.sha256`);
    }
  }

  if (manifest === null) return { ok: false, violations: sorted(violations) };
  const { limits } = manifest;

  // Rule 9: every file against maxFileBytes.
  for (const entry of entries) {
    if (entry.kind === "file" && entry.size > limits.maxFileBytes) {
      add(
        9,
        display(entry.relative),
        `file of ${entry.size} bytes exceeds maxFileBytes ${limits.maxFileBytes}`,
      );
    }
  }

  // Rule 4: project directories against the manifest.
  const listed = new Map(manifest.projects.map((project) => [project.id, project]));
  for (const entry of entries) {
    if (entry.depth === 2 && entry.relative.subarray(0, 9).toString("latin1") === "projects/") {
      const id = entry.name.toString("latin1");
      if (entry.kind !== "directory") add(4, display(entry.relative), "not a project directory");
      else if (!listed.has(id))
        add(4, display(entry.relative), "project directory not listed in manifest.json");
    }
  }

  for (const project of manifest.projects) {
    const base = `projects/${project.id}`;
    const root = get(base);
    if (root?.kind !== "directory") {
      add(4, base, "listed in manifest.json but has no directory");
      continue;
    }
    const prefix = Buffer.from(`${base}/`);
    const inProject = entries.filter(
      (entry) =>
        entry.relative.length > prefix.length &&
        entry.relative.subarray(0, prefix.length).equals(prefix),
    );

    // Layout of the project directory (S58: reported under rule 2).
    for (const entry of inProject) {
      if (entry.depth !== 3) continue;
      const expected = PROJECT_ENTRIES.get(entry.name.toString("latin1"));
      if (expected === undefined) {
        add(
          2,
          display(entry.relative),
          "a project directory may contain CARD.md, meta.json and files/ only",
        );
      }
    }

    // Rule 5: CARD.md and meta.json.
    const card = get(`${base}/CARD.md`);
    if (card === undefined) add(5, `${base}/CARD.md`, "missing");
    else if (card.kind !== "file") add(5, `${base}/CARD.md`, "not a regular file");
    else if (card.size === 0) add(5, `${base}/CARD.md`, "empty");

    const metaPath = `${base}/meta.json`;
    const metaJson = await readJson(get(metaPath));
    if (metaJson.error !== null) {
      add(5, metaPath, `meta.json ${metaJson.error}`);
    } else {
      const meta = ProjectMetaSchema.safeParse(metaJson.value);
      if (!meta.success) {
        for (const message of describeIssues(meta.error)) add(5, metaPath, message);
      } else {
        for (const field of META_FIELDS) {
          if (meta.data[field] !== project[field]) {
            add(
              5,
              metaPath,
              `${field} ${JSON.stringify(meta.data[field])} differs from manifest.json ${JSON.stringify(project[field])}`,
            );
          }
        }
        // The provenance line of CARD.md agrees with meta.json (§6.4).
        if (card?.kind === "file" && card.size > 0) {
          const text = await readText(card);
          const problem =
            text.error !== null
              ? `CARD.md ${text.error}`
              : provenanceProblem(text.value, cardProvenanceLine(meta.data));
          if (problem !== null) add(5, `${base}/CARD.md`, problem);
        }
      }
    }

    // Rule 6: files/.
    const files = get(`${base}/files`);
    if (project.tier === "summary-only") {
      if (files !== undefined)
        add(6, `${base}/files`, "a summary-only project must not have files/");
    } else if (files?.kind !== "directory") {
      add(6, `${base}/files`, `a ${project.tier} project must have a files/ directory`);
    }

    // Rule 7: dirHash.
    const treeFiles: TreeFile[] = [];
    for (const entry of inProject) {
      if (entry.kind === "file") {
        treeFiles.push({
          path: entry.relative.subarray(prefix.length),
          sha256: await hashOf(entry),
        });
      }
    }
    if (treeHashOf(treeFiles) !== project.dirHash) {
      add(7, base, "recomputed tree hash differs from manifest.json dirHash");
    }

    // Rule 9: project totals, measured on files/.
    const filesPrefix = Buffer.from(`${base}/files/`);
    let fileCount = 0;
    let bytes = 0;
    for (const entry of inProject) {
      if (
        entry.kind === "file" &&
        entry.relative.subarray(0, filesPrefix.length).equals(filesPrefix)
      ) {
        fileCount += 1;
        bytes += entry.size;
      }
    }
    if (fileCount > limits.maxProjectFiles) {
      add(9, base, `${fileCount} files exceed maxProjectFiles ${limits.maxProjectFiles}`);
    }
    if (bytes > limits.maxProjectBytes) {
      add(9, base, `${bytes} bytes exceed maxProjectBytes ${limits.maxProjectBytes}`);
    }

    // Rule 10: two paths of the project that differ only by case.
    const seen = new Map<string, string>();
    for (const entry of inProject) {
      const path = display(entry.relative);
      const folded = path.toLowerCase();
      const first = seen.get(folded);
      if (first === undefined) seen.set(folded, path);
      else add(10, path, `differs only by case from ${first}`);
    }
  }

  return violations.length === 0
    ? { ok: true, manifest, entries }
    : { ok: false, violations: sorted(violations) };
}

function sorted(violations: SnapshotViolation[]): SnapshotViolation[] {
  return [...violations].sort(
    (a, b) => a.rule - b.rule || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}
