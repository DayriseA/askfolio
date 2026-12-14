// Preconditions and validation of `askfolio push` (docs/07-maintainer-cli.md §2.6, docs/04 §9.1
// rule 1), in this order:
//
// 1. a built snapshot exists (`lock.json` and `.askfolio/snapshot/manifest.json`), else
//    `build_stale`;
// 2. the SHA-256 of `askfolio.yaml` equals `lock.json` `configSha256`, else `build_stale`, after
//    the lines of checks 6 and 7 when the file still parses, so they name the projects; a
//    `configSha256` of `UNBUILT_HASH` (no complete build since an incomplete one changed the
//    snapshot) is said as such;
// 3. every manifest project has a lock entry pinning the commit it was built from (a pin
//    moved by `project update` after the build), and every lock entry a manifest project, else
//    `build_stale`;
// 4. no project is `cardPending`, else `card_pending`;
// 5. every project directory matches its `dirHash` in `lock.json`, else `build_stale`;
// 6. the current `scan.allow` still accepts every finding the scans of each built project accepted
//    (`scans` of its lock entry, re-checked as the build does, docs/04 §5.4), and every
//    built entry has that record, else `build_stale`;
// 7. no built project's `CARD.md`, nor its line of `index.md`, as the snapshot holds them, holds a
//    term of its current `card.forbiddenTerms` (D6, docs/04 §6.3), else `build_stale`,
//    one line per project naming the term's key, never the term;
// 8. every project of `manifest.json` is declared by `askfolio.yaml` as it is now, with the tier
//    it was built under, else `build_stale` (AGENTS.md rule 8: never ship the files of a project
//    the file declares `summary-only`, nor a project it does not declare);
//
// all exit 10. Then the snapshot is validated against docs/04 §3.3 (exit 8, `snapshot_invalid`).
// Every failed check of a kind is listed, one line each.
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import {
  type AskfolioConfig,
  INDEX_PATH,
  isPlaceholderCard,
  type LockFile,
  MANIFEST_PATH,
  PROFILE_PATH,
  type ResolvedManifest,
  ResolvedManifestSchema,
} from "@askfolio/shared";
import { validateSnapshot } from "@askfolio/shared/node";
import { type IndexEntry, indexLineEnd, indexLineStart } from "../build/index-md.js";
import { isIntact } from "../build/manifest.js";
import { CARD_FILE, readProjectMeta } from "../build/meta.js";
import { describeTermFinding, forbiddenTermFindings } from "../cards/limits.js";
import { declaresLimit } from "../cards/terms.js";
import { parseConfigText } from "../config-file.js";
import { CliError } from "../errors.js";
import { readOptional, readRegularFile } from "../file-system.js";
import { readLockFile, UNBUILT_HASH } from "../lock-file.js";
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

function invalidSnapshot(message: string): CliError {
  return new CliError("snapshot_invalid", `${STATE_DIR}/snapshot is invalid:\n${message}`);
}

const findingsCount = (n: number): string => `${n} ${n === 1 ? "finding" : "findings"}`;

/**
 * Check 6: one line per built project, and one for the profile, whose recorded scans the current
 * `scan.allow` refuses, naming what to run (the build reports the findings and the entries that
 * would accept them); with `recorded`, one line per built project, or for the profile, without a
 * record.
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
        "profile: lock.json does not record the scan of the profile the snapshot holds; run: askfolio build",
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
          `${id}: lock.json does not record the scans of its last build; run: askfolio build --project ${id} --force`,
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

/**
 * The line of `index.md` the build wrote for a project (docs/04 §7, `index-md.ts`): the one that
 * starts with its title, scope and tier and ends with the path of its card, as `indexLine` writes
 * them, so a title or a description that quotes another project's scope is never taken for that
 * project's line; `null` unless exactly one line has that form (the validation reports the rest).
 */
function projectLine(
  lines: readonly string[],
  project: Pick<IndexEntry, "id" | "title" | "tier">,
): string | null {
  const start = indexLineStart(project);
  const end = indexLineEnd(project.id);
  const found = lines.filter((line) => line.startsWith(start) && line.endsWith(end));
  return found.length === 1 ? (found[0] ?? null) : null;
}

/**
 * Check 7: one line per built project whose `CARD.md` or line of `index.md`, as the snapshot holds
 * them, holds a term of the project's `card.forbiddenTerms` in `config` (the file as it is now).
 * Whatever sequence of edits and targeted builds led there, such a snapshot is never pushed. The
 * placeholder of `--no-cards` is exempt (check 4 refuses it). Never the term, never a card text.
 * Nothing is read unless a built project declares terms, so a workspace without them reads
 * nothing here; a file this check cannot read as a regular file is left to the validation.
 * It fails closed on the line of `index.md`: a regular `index.md` without exactly one line of the
 * form the build writes for such a project (a stale index that still carries another title, for
 * example) is a `build_stale` line, since the validation checks the digest of `index.md`, not its
 * lines.
 */
async function forbiddenTermLines(paths: WorkspacePaths, lock: LockFile, config: AskfolioConfig) {
  const lines: string[] = [];
  let indexLines: string[] | null | undefined;
  for (const project of config.projects) {
    const entry = lock.projects[project.id];
    if (entry === undefined || entry.dirHash === null) continue;
    if (!declaresLimit(project)) continue;
    const dir = join(paths.snapshotDir, "projects", project.id);
    const card = await readRegularFile(join(dir, CARD_FILE));
    if (card === null || isPlaceholderCard(card)) continue;
    const meta = await readProjectMeta(dir);
    const shown = {
      id: project.id,
      title: meta?.title ?? project.title,
      tier: meta?.tier ?? project.tier,
    };
    if (indexLines === undefined) {
      indexLines =
        (await readRegularFile(join(paths.snapshotDir, INDEX_PATH)))?.split("\n") ?? null;
    }
    const line = indexLines === null ? null : projectLine(indexLines, shown);
    if (indexLines !== null && line === null) {
      lines.push(
        `${project.id}: ${INDEX_PATH} holds no line, or more than one, of the form the build writes for this project, so its card.forbiddenTerms and card.forbiddenPatterns cannot be checked there; run: askfolio build`,
      );
    }
    const findings = forbiddenTermFindings({
      project: { ...shown, card: project.card },
      markdown: card,
      indexLine: line ?? "",
      languages: meta?.stack.languages.map((language) => language.name) ?? [],
      card: null,
    });
    if (findings.length === 0) continue;
    lines.push(
      `${project.id}: the snapshot holds what its card.forbiddenTerms or card.forbiddenPatterns forbid (${findings.map(describeTermFinding).join("; ")}); run: askfolio card check ${project.id} and do what it reports, then askfolio build`,
    );
  }
  return lines;
}

/**
 * Check 8: one line per project of `manifest.json` that `config` (the file as it is now) does not
 * declare, or declares under another tier. The validation ties each `meta.json` to its manifest
 * entry.
 */
function declaredLines(manifest: ResolvedManifest, config: AskfolioConfig): string[] {
  const declared = new Map(config.projects.map((project) => [project.id, project.tier]));
  return manifest.projects.flatMap((project) => {
    const tier = declared.get(project.id);
    if (tier === undefined) {
      return [`${project.id}: built, but ${CONFIG_FILE} does not declare it; run: askfolio build`];
    }
    return tier === project.tier
      ? []
      : [
          `${project.id}: built as ${project.tier}, but ${CONFIG_FILE} declares it ${tier}; run: askfolio build`,
        ];
  });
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
        ...(current === null ? [] : await forbiddenTermLines(paths, lock, current)),
        lock.configSha256 === UNBUILT_HASH
          ? `${STATE_DIR}/lock.json records no complete build of the snapshot (the last build was incomplete): run askfolio build`
          : `${CONFIG_FILE} changed after the last complete build: run askfolio build`,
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
    const dir = join(paths.snapshotDir, "projects", project.id);
    if (!(await isIntact(dir, entry.dirHash, "throw"))) {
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
    stale.push(...(await forbiddenTermLines(paths, lock, current)));
    stale.push(...declaredLines(manifest, current));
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
