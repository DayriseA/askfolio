// Preconditions and validation of `askfolio push` (docs/07-maintainer-cli.md §2.6, docs/04 §9.1
// rule 1), in this order:
//
// 1. a built snapshot exists (`lock.json` and `.askfolio/snapshot/manifest.json`), else
//    `build_stale`;
// 2. the SHA-256 of `askfolio.yaml` equals `lock.json` `configSha256`, else `build_stale`, after
//    the lines of check 6 when the file still parses, so they name the projects;
// 3. every manifest project has a lock entry pinning the commit it was built from (S62: a pin
//    moved by `project update` after the build), and every lock entry a manifest project, else
//    `build_stale`;
// 4. no project is `cardPending`, else `card_pending`;
// 5. every project directory matches its `dirHash` in `lock.json`, else `build_stale` (S70);
// 6. the current `scan.allow` still accepts every finding the scans of each built project accepted
//    (`scans` of its lock entry, re-checked as the build does, docs/04 §5.4, task 52), and every
//    built entry has that record, else `build_stale`;
//
// all exit 10. Then the snapshot is validated against docs/04 §3.3 (exit 8, `snapshot_invalid`).
// Every failed check of a kind is listed, one line each.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  type AskfolioConfig,
  type LockFile,
  MANIFEST_PATH,
  PROFILE_PATH,
  type ResolvedManifest,
  ResolvedManifestSchema,
} from "@askfolio/shared";
import { treeHash, validateSnapshot } from "@askfolio/shared/node";
import { parseConfigText } from "../config-file.js";
import { CliError } from "../errors.js";
import { readLockFile } from "../lock-file.js";
import { recheckScan, scanReportPath } from "../scan/index.js";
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

const findingsCount = (n: number): string => `${n} ${n === 1 ? "finding" : "findings"}`;

/**
 * Check 6: one line per built project, and one for the profile, whose recorded scans the current
 * `scan.allow` refuses, naming what to run (the build reports the findings and the entries that
 * would accept them); with `recorded`, one line per built project, or for the profile, without a
 * record (a CLI before task 52).
 */
function allowlistLines(
  paths: WorkspacePaths,
  lock: LockFile,
  config: AskfolioConfig,
  recorded: boolean,
): string[] {
  const lines: string[] = [];
  const reportOf = (target: string, kind: "project" | "card" | "profile") =>
    relative(paths.root, scanReportPath(paths, target, kind))
      .split(sep)
      .join("/");
  if (lock.profileScan === undefined) {
    if (recorded && lock.profileSha256 !== null) {
      lines.push(
        "profile: lock.json does not record the scan of the profile the snapshot holds (made by an earlier version of the CLI); run: askfolio build",
      );
    }
  } else {
    const refused = recheckScan(lock.profileScan, "profile", "profile", config).findings.length;
    if (refused > 0) {
      lines.push(
        `profile: scan.allow no longer accepts ${findingsCount(refused)} of ${PROFILE_PATH} that its last build accepted; run: askfolio build, which reports them (${reportOf("profile", "profile")})`,
      );
    }
  }
  for (const [id, entry] of Object.entries(lock.projects)) {
    if (entry.dirHash === null) continue;
    if (entry.scans === undefined) {
      if (recorded) {
        lines.push(
          `${id}: lock.json does not record the scans of its last build (made by an earlier version of the CLI); run: askfolio build`,
        );
      }
      continue;
    }
    const parts: string[] = [];
    const files = recheckScan(entry.scans.files, id, "project", config).findings.length;
    if (files > 0) parts.push(`${findingsCount(files)} of its files`);
    const card =
      entry.scans.card === null
        ? 0
        : recheckScan(entry.scans.card, id, "card", config).findings.length;
    if (card > 0) parts.push(`${findingsCount(card)} of its CARD.md`);
    if (parts.length === 0) continue;
    const report = (kind: "project" | "card") => reportOf(id, kind);
    lines.push(
      `${id}: scan.allow no longer accepts ${parts.join(" and ")} that its last build accepted; run: askfolio build, which reports them (${[
        ...(files > 0 ? [report("project")] : []),
        ...(card > 0 ? [report("card")] : []),
      ].join(", ")})`,
    );
  }
  return lines;
}

/** Checks the preconditions, then validates the snapshot; returns what the push ships. */
export async function checkSnapshot(paths: WorkspacePaths): Promise<CheckedSnapshot> {
  const lock = await readLockFile(paths);
  const manifestBytes = await readOptional(join(paths.snapshotDir, MANIFEST_PATH));
  if (lock === null || manifestBytes === null) {
    throw new CliError("build_stale", "no built snapshot: run askfolio build");
  }

  const config = await readOptional(paths.config);
  // The current scan.allow, from the file as it is now: only its schema is checked here. A file
  // this CLI cannot read, for whatever reason, leaves `current` null: never an internal error.
  let current: AskfolioConfig | null = null;
  if (config !== null) {
    try {
      const parsed = parseConfigText(config.toString("utf8"));
      if (parsed.ok) current = parsed.loaded.config;
    } catch {
      current = null;
    }
  }
  if (config === null || sha256(config) !== lock.configSha256) {
    throw new CliError(
      "build_stale",
      [
        ...(current === null ? [] : allowlistLines(paths, lock, current, false)),
        `${CONFIG_FILE} changed after the last complete build: run askfolio build`,
      ].join("\n"),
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
  // The record of the profile scan describes the profile whose SHA-256 lock.json records; the
  // snapshot validation then ties manifest.json to the file.
  if (lock.profileSha256 !== manifest.profile.sha256) {
    stale.push(
      `${PROFILE_PATH} differs from the last build (modified by hand?); run: askfolio build`,
    );
  }
  // The file is the one the last complete build read: a CLI that cannot parse it did not build it.
  if (current === null) {
    stale.push(
      `${CONFIG_FILE} cannot be read by this version of the CLI (an earlier version built it): run askfolio build`,
    );
  } else {
    stale.push(...allowlistLines(paths, lock, current, true));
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
