// Segment 2 of the prompt: the scope block (docs/05-agent-runtime.md §1.2, §1.3; docs/02 §6).
//
//   profile        <scope kind="profile">, ## profile/PROFILE.md, the file, </scope>
//   project:<id>   <scope kind="project" id="<id>">, ## Project summary, ## projects/<id>/CARD.md,
//                  the card, </scope>
//   all            <scope kind="all">, ## index.md, the index, </scope>
//
// The `## Project` summary is serialised from the project's `meta.json` with a fixed key order,
// one `key: value` per line: `id`, `title`, `tier`, `commit` (12 characters), and `source` (the
// repository URL) for a `public` project only, so a private repository URL never reaches the
// model. No timestamp and no card prompt version: the block depends on the snapshot version only,
// and holds nothing variable (no date, session id or request data, AGENTS.md rule 10). Files are
// read as UTF-8 (invalid sequences become U+FFFD), line endings normalised to `\n`, trailing
// whitespace at the end trimmed; nothing else is altered. `index.md` is embedded as is, with the
// tier its lines carry (docs/04 §7).
//
// Decision (S80 (b)): the parts are separated by one blank line, the opening tag and the closing
// tag each on their own line. The block is built once per `(version, scope)` and kept in the
// version's `scopeBlockCache`; the snapshot is read only (opened with `O_NOFOLLOW`).
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INDEX_PATH,
  PROFILE_PATH,
  type ProjectMeta,
  ProjectMetaSchema,
  parseScope,
  type Scope,
} from "@askfolio/shared";
import { READ_FLAGS } from "@askfolio/shared/node";
import type { SnapshotVersion } from "../snapshot/version.js";

/** Characters of the commit hash shown in the `## Project` summary. */
export const SCOPE_BLOCK_COMMIT_CHARS = 12;

const lossy = new TextDecoder("utf-8");

/** Line endings to `\n`, trailing whitespace at the end of the text trimmed. */
export function normaliseEmbedded(text: string): string {
  return text.replace(/\r\n?/g, "\n").trimEnd();
}

/** Reads a snapshot file as UTF-8 without following a symbolic link. */
function readSnapshotFile(version: SnapshotVersion, virtualPath: string): string {
  const fd = openSync(join(version.dir, ...virtualPath.split("/")), READ_FLAGS);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${virtualPath} is not a regular file`);
    return lossy.decode(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

/** The `## Project` summary lines of a project's `meta.json`. */
export function projectSummary(meta: ProjectMeta): string {
  const lines = [
    `id: ${meta.id}`,
    `title: ${meta.title}`,
    `tier: ${meta.tier}`,
    `commit: ${meta.commit.slice(0, SCOPE_BLOCK_COMMIT_CHARS)}`,
  ];
  // The URL exists only for a public git project (docs/04 §3.1); a private one is never shown.
  if (meta.tier === "public" && meta.source.url !== null) lines.push(`source: ${meta.source.url}`);
  return lines.join("\n");
}

function readMeta(version: SnapshotVersion, id: string): ProjectMeta {
  const meta = ProjectMetaSchema.parse(
    JSON.parse(readSnapshotFile(version, `projects/${id}/meta.json`)),
  );
  if (meta.id !== id) throw new Error(`projects/${id}/meta.json names another project`);
  return meta;
}

function block(open: string, parts: readonly string[]): string {
  return `${open}\n${parts.join("\n\n")}\n</scope>`;
}

function build(version: SnapshotVersion, scope: Scope): string {
  const parsed = parseScope(scope);
  if (parsed === null) throw new Error(`invalid scope ${JSON.stringify(scope)}`);
  switch (parsed.kind) {
    case "profile":
      return block('<scope kind="profile">', [
        `## ${PROFILE_PATH}`,
        normaliseEmbedded(readSnapshotFile(version, PROFILE_PATH)),
      ]);
    case "all":
      return block('<scope kind="all">', [`## ${INDEX_PATH}`, normaliseEmbedded(version.index)]);
    case "project": {
      if (!version.tiers.has(parsed.id)) throw new Error(`unknown project ${parsed.id}`);
      const card = `projects/${parsed.id}/CARD.md`;
      return block(`<scope kind="project" id="${parsed.id}">`, [
        "## Project",
        projectSummary(readMeta(version, parsed.id)),
        `## ${card}`,
        normaliseEmbedded(readSnapshotFile(version, card)),
      ]);
    }
  }
}

/**
 * The scope block of `scope` in `version`, memoised per `(version, scope)`. Throws for a scope the
 * version does not have; the caller checks the scope first (`createScopeView`).
 */
export function buildScopeBlock(version: SnapshotVersion, scope: Scope): string {
  const cached = version.scopeBlockCache.get(scope);
  if (cached !== undefined) return cached;
  const built = build(version, scope);
  version.scopeBlockCache.set(scope, built);
  return built;
}

/** The scopes of a snapshot version: `profile`, `all` and one per project. */
export function scopesOf(version: SnapshotVersion): Scope[] {
  return [
    "profile",
    "all",
    ...version.manifest.projects.map((project): Scope => `project:${project.id}`),
  ];
}

/** Builds every scope block of `version` into its cache; throws on the first that cannot be built. */
export function warmScopeBlocks(version: SnapshotVersion): void {
  for (const scope of scopesOf(version)) buildScopeBlock(version, scope);
}
