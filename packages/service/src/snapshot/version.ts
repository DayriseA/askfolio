// The loaded snapshot (docs/05-agent-runtime.md §10): one immutable `SnapshotVersion` per
// process, built once at startup and serving every request until the process ends.
import {
  type HealthResponse,
  type ResolvedManifest,
  type Scope,
  snapshotVersionOf,
  type Tier,
} from "@askfolio/shared";

export type SnapshotEntryKind = "file" | "directory";

/** A regular file or a directory of the snapshot: its raw virtual path and its kind. */
export type SnapshotEntry = { readonly path: string; readonly kind: SnapshotEntryKind };

export type SnapshotVersion = {
  /** The manifest's `builtAt` as `YYYYMMDDTHHMMSSZ`: health and the question log report it. */
  readonly name: string;
  /** Absolute path of `ASKFOLIO_SNAPSHOT_DIR`; read only, never written. */
  readonly dir: string;
  /** The validated `manifest.json`, deeply frozen. */
  readonly manifest: ResolvedManifest;
  /** `index.md` as read at startup (UTF-8; invalid sequences become U+FFFD). */
  readonly index: string;
  /** Tier of each project id of the manifest. */
  readonly tiers: ReadonlyMap<string, Tier>;
  /**
   * Every regular file and directory of the snapshot (raw virtual path, POSIX, UTF-8, no leading or
   * trailing `/`), from the validator's walk at startup, which follows no link, keyed by that path
   * as the pre-check normalises text: the file list the scope views filter with `place` on the raw
   * segments, read by the pre-check's path exemption (docs/05 §5.2, S89). Empty for a version
   * built without a walk (tests): then no span is exempt.
   */
  readonly paths: ReadonlyMap<string, readonly SnapshotEntry[]>;
  /**
   * Scope blocks built for this version, keyed by scope (`buildScopeBlock`, task 18). The only
   * mutable part: a memo, never visible to a caller as anything but the block it would rebuild.
   */
  readonly scopeBlockCache: Map<Scope, string>;
};

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function createSnapshotVersion(
  dir: string,
  manifest: ResolvedManifest,
  index: string,
  paths: ReadonlyMap<string, readonly SnapshotEntry[]> = new Map(),
): SnapshotVersion {
  const frozen = deepFreeze(structuredClone(manifest));
  return Object.freeze({
    name: snapshotVersionOf(frozen.builtAt),
    dir,
    manifest: frozen,
    index,
    tiers: new Map(frozen.projects.map((project) => [project.id, project.tier] as const)),
    paths,
    scopeBlockCache: new Map<Scope, string>(),
  });
}

/** Ids of the `private` projects, which need `ASKFOLIO_JUDGE_API_KEY` (docs/02 §5.3). */
export function privateProjectIds(snapshot: SnapshotVersion): string[] {
  return snapshot.manifest.projects
    .filter((project) => project.tier === "private")
    .map((project) => project.id);
}

/** The `snapshot` field of `GET /v1/health`. */
export function healthSnapshot(snapshot: SnapshotVersion | null): HealthResponse["snapshot"] {
  if (snapshot === null) return null;
  return { version: snapshot.name, formatVersion: snapshot.manifest.formatVersion };
}
