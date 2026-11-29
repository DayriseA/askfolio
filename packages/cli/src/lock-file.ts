// `.askfolio/lock.json` (docs/04-snapshot-and-manifest.md §2), as `project add|update|remove`
// write it: validated against `LockFileSchema` of @askfolio/shared before every write, and written
// atomically.
//
// A pin carries only what is known when it is made (ref, commit, committer date, source, tier,
// time). The build fields keep their values from the last build when the entry already exists;
// a new entry has `filesHash`, `dirHash` and `builtAt` null and, for the fields the schema
// requires as hashes (`configSha256`, `filesKey`, `cardKey`), `UNBUILT_HASH`, which no computed
// SHA-256 equals: the next build runs both stages and `push` refuses until then (S62). Its card
// has no writer yet: `cardSource` `none` (docs/04 §2).
import { readFile } from "node:fs/promises";
import {
  CARD_PROMPT_VERSIONS,
  type LockFile,
  LockFileSchema,
  type LockProject,
  schemaIssues,
  type Tier,
} from "@askfolio/shared";
import { writeFileAtomic } from "./atomic-write.js";
import { CliError } from "./errors.js";
import type { Output } from "./output.js";
import { cliVersion } from "./version.js";
import type { WorkspacePaths } from "./workspace.js";

/** Placeholder for a hash the build has not computed yet (S62). */
export const UNBUILT_HASH = "0".repeat(64);

const LOCK_LABEL = ".askfolio/lock.json";

/** The lock file, or `null` when it does not exist. An invalid file fails with exit 3. */
export async function readLockFile(paths: WorkspacePaths): Promise<LockFile | null> {
  let text: string;
  try {
    text = await readFile(paths.lockFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliError(
      "invalid_config",
      `${LOCK_LABEL} is not valid JSON; repair it to keep the pins, or delete it to re-pin every project at the latest commit of its ref`,
    );
  }
  const result = LockFileSchema.safeParse(value);
  if (!result.success) {
    const details = schemaIssues(result.error)
      .map(
        (issue) =>
          `${LOCK_LABEL}: ${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`,
      )
      .join("\n");
    throw new CliError(
      "invalid_config",
      `${details}\nfix the named field or entry of ${LOCK_LABEL} to keep the pins, or delete it to re-pin every project at the latest commit of its ref`,
    );
  }
  return result.data;
}

export function emptyLockFile(): LockFile {
  return {
    lockVersion: 1,
    cliVersion: cliVersion(),
    configSha256: UNBUILT_HASH,
    profileSha256: null,
    projects: {},
  };
}

/** A resolved pin. */
export type Pin = {
  readonly ref: string;
  readonly commit: string;
  readonly committedAt: string;
  readonly source: LockProject["source"];
  readonly tier: Tier;
  readonly pinnedAt: string;
};

/** The lock entry for `pin`, keeping the build fields of `previous` when there is one. */
export function pinnedProject(previous: LockProject | undefined, pin: Pin): LockProject {
  const build =
    previous !== undefined
      ? {
          filesKey: previous.filesKey,
          filesHash: previous.filesHash,
          cardKey: previous.cardKey,
          cardPromptVersion: previous.cardPromptVersion,
          cardSource: previous.cardSource,
          cardPending: previous.cardPending,
          dirHash: previous.dirHash,
          builtAt: previous.builtAt,
          // The scans of the directory the entry describes (docs/04 §2, task 52).
          ...(previous.scans === undefined ? {} : { scans: previous.scans }),
        }
      : {
          filesKey: UNBUILT_HASH,
          filesHash: null,
          cardKey: UNBUILT_HASH,
          cardPromptVersion: CARD_PROMPT_VERSIONS[pin.tier],
          cardSource: "none" as const,
          cardPending: false,
          dirHash: null,
          builtAt: null,
        };
  return {
    ref: pin.ref,
    commit: pin.commit,
    committedAt: pin.committedAt,
    source: pin.source,
    pinnedAt: pin.pinnedAt,
    tier: pin.tier,
    ...build,
  };
}

/**
 * Writes `lock` atomically, its projects in `order` (the order of `askfolio.yaml`) then any other
 * entry. Fails with `internal_error` if the result does not pass `LockFileSchema`.
 */
export async function writeLockFile(
  paths: WorkspacePaths,
  lock: LockFile,
  order: readonly string[],
  output: Output,
): Promise<void> {
  const projects: Record<string, LockProject> = {};
  for (const id of [...order, ...Object.keys(lock.projects)]) {
    const entry = lock.projects[id];
    if (entry !== undefined && !(id in projects)) projects[id] = entry;
  }
  // The keys in the order of docs/04 §2, whatever order `lock` holds them in, so that a build that
  // changes nothing writes the same bytes.
  const value: LockFile = {
    lockVersion: lock.lockVersion,
    cliVersion: cliVersion(),
    configSha256: lock.configSha256,
    profileSha256: lock.profileSha256,
    ...(lock.profileScan === undefined ? {} : { profileScan: lock.profileScan }),
    projects,
  };
  const result = LockFileSchema.safeParse(value);
  if (!result.success) {
    throw new CliError(
      "internal_error",
      `refusing to write an invalid ${LOCK_LABEL}: ${schemaIssues(result.error)
        .map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  await writeFileAtomic(paths.lockFile, `${JSON.stringify(value, null, 2)}\n`, output);
}
