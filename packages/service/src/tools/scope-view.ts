// The scope view (docs/02-architecture.md §6, docs/05-agent-runtime.md §3.1, docs/04 §10): the
// virtual file tree a scope exposes over the pinned snapshot version. Virtual paths mirror the
// snapshot layout, so `profile/PROFILE.md` maps to `<version dir>/profile/PROFILE.md`.
//
//   scope          allowed roots
//   profile        profile/PROFILE.md
//   project:<id>   profile/PROFILE.md, projects/<id>/CARD.md, projects/<id>/files (if any)
//   all            index.md, profile/PROFILE.md, projects/*/CARD.md, projects/*/files (if any)
//
// Their ancestors (the root, `profile/`, `projects/`, `projects/<id>/`) are synthesised: they list
// only what the view holds, never the real directory. `meta.json` is never part of a view, and a
// `summary-only` project has no `files/` (rule 8). Paths are compared segment by segment, never as
// string prefixes, so `projects/app` does not admit `projects/app-secret` (CVE-2025-53110).
import { INDEX_PATH, PROFILE_PATH, parseScope, type Scope, type Tier } from "@askfolio/shared";
import type { SnapshotVersion } from "../snapshot/version.js";

export type ViewProject = {
  readonly id: string;
  readonly tier: Tier;
  /** `false` for `summary-only`: the project has no `files/`. */
  readonly hasFiles: boolean;
};

export type ScopeView = {
  readonly scope: Scope;
  readonly version: SnapshotVersion;
  /** `index.md` is visible (scope `all`). */
  readonly includesIndex: boolean;
  /** The projects of the view by id, in byte order of their ids. */
  readonly projects: ReadonlyMap<string, ViewProject>;
};

/** Where a virtual path (as segments) sits in a view. */
export type Placement =
  /** The root, `profile`, `projects` or `projects/<id>`: a directory the view synthesises. */
  | { readonly kind: "synthetic" }
  /** An allowed root, or a path below one; `root` holds the root's segments. */
  | { readonly kind: "rooted"; readonly root: readonly string[] };

export type SyntheticChild = { readonly name: string; readonly type: "file" | "dir" };

const PROFILE_SEGMENTS = PROFILE_PATH.split("/");
const [PROFILE_DIR, PROFILE_FILE] = PROFILE_SEGMENTS as [string, string];
const PROJECTS_DIR = "projects";
const CARD_FILE = "CARD.md";
const FILES_DIR = "files";

/** The view of `scope` over `version`, or `null` when the scope is invalid or names an unknown project. */
export function createScopeView(version: SnapshotVersion, scope: Scope): ScopeView | null {
  const parsed = parseScope(scope);
  if (parsed === null) return null;
  const selected =
    parsed.kind === "all"
      ? version.manifest.projects
      : parsed.kind === "project"
        ? version.manifest.projects.filter((project) => project.id === parsed.id)
        : [];
  if (parsed.kind === "project" && selected.length !== 1) return null;
  const projects = new Map<string, ViewProject>();
  for (const project of [...selected].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    projects.set(
      project.id,
      Object.freeze({
        id: project.id,
        tier: project.tier,
        hasFiles: project.tier !== "summary-only",
      }),
    );
  }
  return Object.freeze({ scope, version, includesIndex: parsed.kind === "all", projects });
}

/** The project a path under `projects/<id>/` belongs to, when that project is in the view. */
export function projectOf(view: ScopeView, segments: readonly string[]): ViewProject | undefined {
  if (segments[0] !== PROJECTS_DIR || segments.length < 2) return undefined;
  return view.projects.get(segments[1] as string);
}

/** `true` for a path strictly inside `projects/<id>/files/` (docs/05 §3.5, touched projects). */
export function isInsideFiles(segments: readonly string[]): boolean {
  return segments.length > 3 && segments[0] === PROJECTS_DIR && segments[2] === FILES_DIR;
}

/** Places a normalised virtual path in the view; `null` when it is outside. */
export function place(view: ScopeView, segments: readonly string[]): Placement | null {
  const [first, second, third] = segments;
  if (first === undefined) return { kind: "synthetic" };
  if (first === INDEX_PATH) {
    return view.includesIndex && segments.length === 1
      ? { kind: "rooted", root: [INDEX_PATH] }
      : null;
  }
  if (first === PROFILE_DIR) {
    if (segments.length === 1) return { kind: "synthetic" };
    return second === PROFILE_FILE && segments.length === 2
      ? { kind: "rooted", root: PROFILE_SEGMENTS }
      : null;
  }
  if (first === PROJECTS_DIR && view.projects.size > 0) {
    if (second === undefined) return { kind: "synthetic" };
    const project = view.projects.get(second);
    if (project === undefined) return null;
    if (third === undefined) return { kind: "synthetic" };
    if (third === CARD_FILE && segments.length === 3) {
      return { kind: "rooted", root: [PROJECTS_DIR, project.id, CARD_FILE] };
    }
    if (third === FILES_DIR && project.hasFiles) {
      return { kind: "rooted", root: [PROJECTS_DIR, project.id, FILES_DIR] };
    }
  }
  return null;
}

/**
 * `true` when `path` is, exactly, a regular file or a directory of the view (S89, docs/05 §5.2):
 * an entry of the snapshot's walked file list (`SnapshotVersion.paths`) that `place` puts under an
 * allowed root of the view, written as a canonical virtual path (no leading `/`, no empty, `.` or
 * `..` segment), a directory optionally with one trailing `/`. Synthesised directories (the root,
 * `profile`, `projects`, `projects/<id>`) and anything outside the view, `meta.json` included, are
 * not. `path` is compared with the list's keys, the paths as the pre-check normalises text (NFKC,
 * invisible characters removed; the caller passes normalised text), and `place` checks the raw
 * segments of the entry it matched. Nothing is resolved or completed.
 */
export function isViewEntry(view: ScopeView, path: string): boolean {
  const directory = path.length > 1 && path.endsWith("/");
  const bare = directory ? path.slice(0, -1) : path;
  const entries = view.version.paths.get(bare) ?? [];
  return entries.some((entry) => {
    if (directory && entry.kind !== "directory") return false;
    const segments = entry.path.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return false;
    }
    return place(view, segments)?.kind === "rooted";
  });
}

/** Where a path-shaped span ends its path part: a line or anchor reference, a call, a list. */
const PATH_END = /[:#(,;\s]/;

/**
 * A content-free label of how a path-shaped span relates to the view (task 26a review), for the
 * pre-check diagnostics: `in_view` (an entry of the view), `leading_slash` (an entry once one
 * leading `/` is removed), `view_path_then_more` (an entry followed by `:`, `#`, `(`, `,`, `;`
 * or a space and more), `relative_to_files` (an entry once `projects/<id>/files/` of a project of
 * the view is prefixed), `not_listed` (under `projects/<id>/` of a project of the view, but not an
 * entry), `other_project` (a project of the snapshot outside the view), `unknown_project` (an id
 * the snapshot does not have) or `other`.
 */
export function viewPathRelation(view: ScopeView, span: string): string {
  if (isViewEntry(view, span)) return "in_view";
  if (span.startsWith("/") && isViewEntry(view, span.slice(1))) return "leading_slash";
  const end = span.search(PATH_END);
  if (end > 0 && isViewEntry(view, span.slice(0, end))) return "view_path_then_more";
  for (const project of view.projects.values()) {
    if (
      project.hasFiles &&
      isViewEntry(view, `${PROJECTS_DIR}/${project.id}/${FILES_DIR}/${span}`)
    ) {
      return "relative_to_files";
    }
  }
  const segments = span.split("/");
  if (segments[0] === PROJECTS_DIR && segments.length > 2) {
    const id = segments[1] as string;
    if (view.projects.has(id)) return "not_listed";
    return view.version.tiers.has(id) ? "other_project" : "unknown_project";
  }
  return "other";
}

/** What a synthesised directory lists (it is never read from disk). */
export function syntheticChildren(view: ScopeView, segments: readonly string[]): SyntheticChild[] {
  const [first, second] = segments;
  if (first === undefined) {
    return [
      ...(view.includesIndex ? [{ name: INDEX_PATH, type: "file" as const }] : []),
      { name: PROFILE_DIR, type: "dir" },
      ...(view.projects.size > 0 ? [{ name: PROJECTS_DIR, type: "dir" as const }] : []),
    ];
  }
  if (first === PROFILE_DIR && segments.length === 1) return [{ name: PROFILE_FILE, type: "file" }];
  if (first === PROJECTS_DIR && second === undefined) {
    return [...view.projects.keys()].map((id) => ({ name: id, type: "dir" }));
  }
  const project = projectOf(view, segments);
  if (project !== undefined && segments.length === 2) {
    return [
      { name: CARD_FILE, type: "file" },
      ...(project.hasFiles ? [{ name: FILES_DIR, type: "dir" as const }] : []),
    ];
  }
  return [];
}

/** Every allowed root of the view, as segments, in byte order of their paths. */
export function allowedRoots(view: ScopeView): string[][] {
  const roots: string[][] = [];
  if (view.includesIndex) roots.push([INDEX_PATH]);
  roots.push([...PROFILE_SEGMENTS]);
  for (const project of view.projects.values()) {
    roots.push([PROJECTS_DIR, project.id, CARD_FILE]);
    if (project.hasFiles) roots.push([PROJECTS_DIR, project.id, FILES_DIR]);
  }
  return roots;
}

/** The allowed roots below a synthesised directory (segment-wise), for `search_files`. */
export function rootsWithin(view: ScopeView, segments: readonly string[]): string[][] {
  return allowedRoots(view).filter((root) => segments.every((segment, i) => root[i] === segment));
}
