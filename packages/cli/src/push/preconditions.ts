// Preconditions and validation of `askfolio push` (docs/07-maintainer-cli.md §2.6, docs/04 §9.1
// rule 1), in this order:
//
// 1. a built snapshot exists (`lock.json` and `.askfolio/snapshot/manifest.json`), else
//    `build_stale`;
// 2. the SHA-256 of `askfolio.yaml` equals `lock.json` `configSha256`, else `build_stale`;
// 3. every manifest project has a lock entry pinning the commit it was built from (S62: a pin
//    moved by `project update` after the build), and every lock entry a manifest project, else
//    `build_stale`;
// 4. no project is `cardPending`, else `card_pending`;
// 5. every project directory matches its `dirHash` in `lock.json`, else `build_stale` (S70);
//
// all exit 10. Then the snapshot is validated against docs/04 §3.3 (exit 8, `snapshot_invalid`).
// Every failed check of a kind is listed, one line each.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type LockFile,
  MANIFEST_PATH,
  type ResolvedManifest,
  ResolvedManifestSchema,
} from "@askfolio/shared";
import { treeHash, validateSnapshot } from "@askfolio/shared/node";
import { CliError } from "../errors.js";
import { readLockFile } from "../lock-file.js";
import { CONFIG_FILE, STATE_DIR, type WorkspacePaths } from "../workspace.js";

export type CheckedSnapshot = {
  readonly lock: LockFile;
  readonly manifest: ResolvedManifest;
  /** SHA-256 of the exact bytes of `manifest.json`. */
  readonly manifestSha256: string;
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const short = (commit: string): string => commit.slice(0, 12);

async function readOptional(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function invalidSnapshot(message: string): CliError {
  return new CliError("snapshot_invalid", `${STATE_DIR}/snapshot is invalid:\n${message}`);
}

async function directoryHash(dir: string): Promise<string | null> {
  try {
    return await treeHash(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Checks the preconditions, then validates the snapshot; returns what the push ships. */
export async function checkSnapshot(paths: WorkspacePaths): Promise<CheckedSnapshot> {
  const lock = await readLockFile(paths);
  const manifestBytes = await readOptional(join(paths.snapshotDir, MANIFEST_PATH));
  if (lock === null || manifestBytes === null) {
    throw new CliError("build_stale", "no built snapshot: run askfolio build");
  }

  const config = await readOptional(paths.config);
  if (config === null || sha256(config) !== lock.configSha256) {
    throw new CliError(
      "build_stale",
      `${CONFIG_FILE} changed after the last complete build: run askfolio build`,
    );
  }

  let manifest: ResolvedManifest;
  try {
    manifest = ResolvedManifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")));
  } catch {
    throw invalidSnapshot(`  rule 1: ${MANIFEST_PATH}: unparsable or failing the schema`);
  }

  // A project whose card must be written first: an agent writes it before the build can take it.
  // A card already written and checked only needs the build: `card prepare` would replace its
  // prepared directory and move the card aside, so the hint never sends there unconditionally.
  const writeCard = (id: string) =>
    `run: askfolio build if its prepared card is current (askfolio card check ${id}); otherwise askfolio card prepare ${id}, write and check its card.json, then askfolio build`;
  const stale: string[] = [];
  const pending: string[] = [];
  const listed = new Set(manifest.projects.map((project) => project.id));
  for (const project of manifest.projects) {
    const entry = lock.projects[project.id];
    if (entry === undefined) {
      stale.push(`${project.id}: no pin in lock.json; ${writeCard(project.id)}`);
      continue;
    }
    if (entry.commit !== project.commit) {
      stale.push(
        `${project.id}: pinned to ${short(entry.commit)} but built from ${short(project.commit)}; ${writeCard(project.id)}`,
      );
    }
    if (entry.cardPending) {
      pending.push(
        `${project.id}: card pending (last build used --no-cards); ${writeCard(project.id)}`,
      );
    }
    const hash = await directoryHash(join(paths.snapshotDir, "projects", project.id));
    if (entry.dirHash === null || hash !== entry.dirHash) {
      stale.push(
        `projects/${project.id} differs from the last build (modified by hand?); run askfolio build --project ${project.id} --force`,
      );
    }
  }
  for (const id of Object.keys(lock.projects)) {
    if (!listed.has(id)) stale.push(`${id}: pinned in lock.json but not built; ${writeCard(id)}`);
  }
  if (stale.length > 0) throw new CliError("build_stale", stale.join("\n"));
  if (pending.length > 0) throw new CliError("card_pending", pending.join("\n"));

  const validation = await validateSnapshot(paths.snapshotDir);
  if (!validation.ok) {
    throw invalidSnapshot(
      validation.violations
        .map((violation) => `  rule ${violation.rule}: ${violation.path}: ${violation.message}`)
        .join("\n"),
    );
  }
  return { lock, manifest: validation.manifest, manifestSha256: sha256(manifestBytes) };
}
