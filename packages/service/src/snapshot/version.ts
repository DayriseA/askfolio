// The loaded snapshot (docs/05-agent-runtime.md §10): one immutable `SnapshotVersion` per
// process, built once at startup and serving every request until the process ends.
import {
  type HealthResponse,
  type ResolvedManifest,
  type Scope,
  snapshotVersionOf,
  type Tier,
} from "@askfolio/shared";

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
): SnapshotVersion {
  const frozen = deepFreeze(structuredClone(manifest));
  return Object.freeze({
    name: snapshotVersionOf(frozen.builtAt),
    dir,
    manifest: frozen,
    index,
    tiers: new Map(frozen.projects.map((project) => [project.id, project.tier] as const)),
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
