// Snapshot loading at startup (docs/05-agent-runtime.md §10, docs/04-snapshot-and-manifest.md
// §3.3, docs/02-architecture.md §5.3, D4). `ASKFOLIO_SNAPSHOT_DIR` is read once, validated with
// the shared validator and turned into an immutable `SnapshotVersion`. The directory is never
// written, watched or polled: it is root-owned and read-only in the owner image (files 0444,
// directories 0555), and a new snapshot arrives only with a restart. Files are opened read-only
// without following symbolic links (`READ_FLAGS`).
//
// Outcomes: a valid snapshot is loaded; an absent or empty directory, an unsupported
// `formatVersion` or invalid content leaves the service without a snapshot (health
// `snapshot: null`, chat and job-offer `503`); a `private` project without
// `ASKFOLIO_JUDGE_API_KEY` is fatal.
import { createHash } from "node:crypto";
import { open, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { INDEX_PATH, type ResolvedManifest } from "@askfolio/shared";
import {
  READ_FLAGS,
  type SnapshotViolation,
  validateSnapshot,
  type WalkEntry,
} from "@askfolio/shared/node";
import type { Logger } from "../logger.js";
import { normaliseForPrecheck } from "../validation/precheck.js";
import {
  createSnapshotVersion,
  privateProjectIds,
  type SnapshotEntry,
  type SnapshotVersion,
} from "./version.js";

/** Violations written to the log line of an invalid snapshot; the count is always logged. */
export const LOGGED_VIOLATIONS = 20;

export type SnapshotLoad =
  | { readonly status: "loaded"; readonly snapshot: SnapshotVersion }
  | { readonly status: "absent" }
  | { readonly status: "empty" }
  | { readonly status: "invalid"; readonly violations: readonly SnapshotViolation[] }
  | { readonly status: "unreadable"; readonly errorCode: string };

function errorCode(error: unknown): string {
  return typeof (error as NodeJS.ErrnoException | null)?.code === "string"
    ? ((error as NodeJS.ErrnoException).code as string)
    : error instanceof Error
      ? error.name
      : "unknown";
}

const lossy = new TextDecoder("utf-8");

/** `index.md`, read once, checked against the manifest hash it was validated with. */
async function readIndex(
  dir: string,
  manifest: ResolvedManifest,
): Promise<{ text: string } | { violation: SnapshotViolation }> {
  const handle = await open(join(dir, INDEX_PATH), READ_FLAGS);
  let bytes: Buffer;
  try {
    if (!(await handle.stat()).isFile()) {
      return { violation: { rule: 3, path: INDEX_PATH, message: "not a regular file" } };
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  if (createHash("sha256").update(bytes).digest("hex") !== manifest.index.sha256) {
    return {
      violation: {
        rule: 3,
        path: INDEX_PATH,
        message: "SHA-256 differs from manifest.json index.sha256",
      },
    };
  }
  return { text: lossy.decode(bytes) };
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The regular files and directories of a snapshot (`SnapshotVersion.paths`), from the entries of
 * a walk that followed no link (the validator's): keyed by the virtual path as the pre-check
 * normalises text (`normaliseForPrecheck`, so a name stored in NFD on disk matches its citation),
 * each key holding the raw path and kind of every entry that normalises to it. Links and special
 * entries are left out (the validator already refused them), and so is a name that is not UTF-8.
 */
export function snapshotPaths(entries: readonly WalkEntry[]): Map<string, SnapshotEntry[]> {
  const paths = new Map<string, SnapshotEntry[]>();
  for (const entry of entries) {
    if (entry.kind !== "file" && entry.kind !== "directory") continue;
    let path: string;
    try {
      path = strictUtf8.decode(entry.relative);
    } catch {
      continue;
    }
    const key = normaliseForPrecheck(path);
    const same = paths.get(key);
    const value: SnapshotEntry = Object.freeze({ path, kind: entry.kind });
    if (same === undefined) paths.set(key, [value]);
    else same.push(value);
  }
  return paths;
}

/** Reads and validates the snapshot at `dir`. Never throws for a problem of the directory. */
export async function loadSnapshot(dir: string): Promise<SnapshotLoad> {
  const root = resolve(dir);
  try {
    let names: string[];
    try {
      names = await readdir(root);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") return { status: "absent" };
      if (code !== "ENOTDIR") throw error;
      names = ["(not a directory)"]; // reported by the validator, rule 1
    }
    if (names.length === 0) return { status: "empty" };

    const validation = await validateSnapshot(root);
    if (!validation.ok) return { status: "invalid", violations: validation.violations };
    const index = await readIndex(root, validation.manifest);
    if ("violation" in index) return { status: "invalid", violations: [index.violation] };
    return {
      status: "loaded",
      snapshot: createSnapshotVersion(
        root,
        validation.manifest,
        index.text,
        snapshotPaths(validation.entries),
      ),
    };
  } catch (error) {
    return { status: "unreadable", errorCode: errorCode(error) };
  }
}

export type StartupSnapshot =
  | { readonly ok: true; readonly snapshot: SnapshotVersion | null }
  | { readonly ok: false };

/**
 * Loads the snapshot for a starting service and logs the outcome. `ok: false` when the snapshot
 * holds a `private` project and no judge key is configured: the service must exit with code 1.
 */
export async function loadStartupSnapshot(
  dir: string,
  judgeKeyConfigured: boolean,
  logger: Logger,
): Promise<StartupSnapshot> {
  const result = await loadSnapshot(dir);
  switch (result.status) {
    case "absent":
      logger.warn(
        { event: "snapshot_absent", dir },
        "no snapshot: ASKFOLIO_SNAPSHOT_DIR does not exist; chat and job-offer answer 503",
      );
      return { ok: true, snapshot: null };
    case "empty":
      logger.warn(
        { event: "snapshot_empty", dir },
        "no snapshot: ASKFOLIO_SNAPSHOT_DIR is empty; chat and job-offer answer 503",
      );
      return { ok: true, snapshot: null };
    case "unreadable":
      logger.error(
        { event: "snapshot_unreadable", dir, errorCode: result.errorCode },
        "no snapshot: ASKFOLIO_SNAPSHOT_DIR cannot be read; chat and job-offer answer 503",
      );
      return { ok: true, snapshot: null };
    case "invalid":
      logger.error(
        {
          event: "snapshot_invalid",
          dir,
          violationCount: result.violations.length,
          violations: result.violations.slice(0, LOGGED_VIOLATIONS),
        },
        "no snapshot: the snapshot is invalid (docs/04 §3.3); chat and job-offer answer 503",
      );
      return { ok: true, snapshot: null };
    case "loaded": {
      const { snapshot } = result;
      const privateIds = privateProjectIds(snapshot);
      if (privateIds.length > 0 && !judgeKeyConfigured) {
        logger.error(
          { event: "snapshot_requires_judge_key", dir, privateProjects: privateIds },
          "the snapshot contains a private project and ASKFOLIO_JUDGE_API_KEY is not configured: a snapshot with a private project needs the judge (docs/02 §5.3); exiting",
        );
        return { ok: false };
      }
      logger.info(
        {
          event: "snapshot_loaded",
          dir,
          version: snapshot.name,
          formatVersion: snapshot.manifest.formatVersion,
          projects: snapshot.manifest.projects.length,
        },
        "snapshot loaded",
      );
      return { ok: true, snapshot };
    }
  }
}
