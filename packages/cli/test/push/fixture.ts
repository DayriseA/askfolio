// Fixtures of the push tests: an initialised workspace whose `askfolio.yaml` declares the projects
// of its `.askfolio/snapshot/`, a fixture snapshot (`writeFixtureSnapshot`), with a `lock.json`
// that matches them, as a complete build would leave them; a fake `CommandRunner` that records
// every call. Everything lives under os.tmpdir().
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type LockFile,
  LockFileSchema,
  type LockProject,
  type ResolvedManifest,
} from "@askfolio/shared";
import { type FixtureProject, fixtureProjects, writeFixtureSnapshot } from "@askfolio/shared/node";
import type { CommandRunner, RunRequest, RunResult } from "../../src/push/runner.js";
import { cliVersion } from "../../src/version.js";
import { type WorkspacePaths, workspacePaths } from "../../src/workspace.js";
import { cli, workspace } from "../helpers.js";

export type PushWorkspace = {
  readonly root: string;
  readonly paths: WorkspacePaths;
  readonly manifest: ResolvedManifest;
  readonly version: string;
};

const sha256 = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The record of a scan that found nothing, external scanners off. */
export const NO_FINDINGS = {
  allowed: [],
  scanners: { gitleaks: "off", trufflehog: "off" },
} as const satisfies NonNullable<LockProject["scans"]>["files"];

/** A workspace holding a built snapshot of `projects` (default: public, private, summary-only). */
export async function pushWorkspace(
  projects: readonly FixtureProject[] = fixtureProjects({ withPrivate: true }),
  options: { readonly builtAt?: string } = {},
): Promise<PushWorkspace> {
  const root = await workspace();
  const paths = workspacePaths(root);
  const { manifest, version } = await writeFixtureSnapshot(paths.snapshotDir, {
    projects,
    ...(options.builtAt === undefined ? {} : { builtAt: options.builtAt }),
  });
  const lockProjects: Record<string, LockProject> = {};
  for (const project of manifest.projects) {
    const meta = JSON.parse(
      await readFile(join(paths.snapshotDir, "projects", project.id, "meta.json"), "utf8"),
    ) as { committedAt: string; cardSource: LockProject["cardSource"] };
    lockProjects[project.id] = {
      ref: "main",
      commit: project.commit,
      committedAt: meta.committedAt,
      source: {
        kind: "git",
        url: `https://example.com/${project.id}.git`,
        resolvedRef: "refs/heads/main",
      },
      pinnedAt: manifest.builtAt,
      tier: project.tier,
      filesKey: sha256(`files:${project.id}`),
      filesHash: project.tier === "summary-only" ? null : sha256(`tree:${project.id}`),
      cardKey: sha256(`card:${project.id}`),
      cardPromptVersion: project.cardPromptVersion,
      cardSource: meta.cardSource,
      cardPending: false,
      dirHash: project.dirHash,
      builtAt: project.builtAt,
      // Scans that found nothing, as a build of this version records them.
      scans: { files: NO_FINDINGS, card: NO_FINDINGS },
    };
  }
  // The projects of the snapshot, declared with their tiers, before the digest is taken.
  const config = await readFile(paths.config, "utf8");
  const declared = manifest.projects.map((project) =>
    [
      `  - id: ${project.id}`,
      `    title: ${JSON.stringify(project.title)}`,
      `    source: https://example.com/${project.id}.git`,
      `    tier: ${project.tier}`,
    ].join("\n"),
  );
  if (declared.length > 0) {
    const text = config.replace(/^projects: \[\]\n/m, `projects:\n${declared.join("\n")}\n`);
    if (text === config) throw new Error("askfolio.yaml of init holds no empty projects list");
    await writeFile(paths.config, text);
  }
  const lock: LockFile = LockFileSchema.parse({
    lockVersion: 1,
    cliVersion: cliVersion(),
    configSha256: sha256(await readFile(paths.config)),
    profileSha256: manifest.profile.sha256,
    profileScan: NO_FINDINGS,
    projects: lockProjects,
  });
  await writeLock(paths, lock);
  return { root, paths, manifest, version };
}

export async function readLock(paths: WorkspacePaths): Promise<LockFile> {
  return LockFileSchema.parse(JSON.parse(await readFile(paths.lockFile, "utf8")));
}

export async function writeLock(paths: WorkspacePaths, lock: LockFile): Promise<void> {
  await writeFile(paths.lockFile, `${JSON.stringify(lock, null, 2)}\n`);
}

export type Recorded = RunRequest & { readonly outgoingFiles: readonly string[] | null };

/** The short name of a call: `docker`, `whoami` (`fly auth whoami`), `convex`, or the command. */
export function callName(call: Pick<RunRequest, "command" | "args">): string {
  if (call.command === "docker") return "docker";
  if (call.args[0] === "auth") return "whoami";
  if (call.args[1] === "deploy") return "convex";
  return call.command;
}

/** The CLI revision the push tests inject (`PushServices.cliRevision`), and the image's. */
export const TEST_REVISION = "0123456789abcdef0123456789abcdef01234567";
/** The creation time `docker image inspect` reports for the fake image. */
export const TEST_CREATED = "2026-11-04T18:53:40.123456789Z";

/**
 * A fake runner: `docker image inspect` prints `labels` and `created` as the `--format` of
 * docs/07 §2.6 step 1 does (the version and revision labels of the CLI by default), `fly auth
 * whoami`, `convex deploy` and `fly deploy` succeed, unless `respond` says otherwise for that
 * command. Each call is recorded, with the listing of the `fly deploy` working directory at the
 * time of the call.
 */
export class FakeRunner {
  readonly calls: Recorded[] = [];
  labels: Record<string, string> | null = {
    "org.opencontainers.image.version": cliVersion(),
    "org.opencontainers.image.revision": TEST_REVISION,
  };
  created: string = TEST_CREATED;
  respond: (request: RunRequest) => RunResult | null | undefined = () => undefined;

  readonly run: CommandRunner = async (request) => {
    const outgoingFiles =
      request.args[0] === "deploy" && (request.command === "fly" || request.command === "flyctl")
        ? readdirSync(request.cwd).sort()
        : null;
    this.calls.push({ ...request, args: [...request.args], outgoingFiles });
    const custom = this.respond(request);
    if (custom !== undefined) return custom;
    if (request.command === "docker") {
      const inspected = { labels: this.labels, created: this.created };
      return { code: 0, stdout: `${JSON.stringify(inspected)}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };

  /** Short names of the calls: `docker`, `whoami` (`fly auth whoami`), `convex`, `fly`. */
  names(): string[] {
    return this.calls.map(callName);
  }
}

/** The `{ "error": { "code" } }` of a `--json` run, or `null`. */
export function errorCode(stdout: string): string | null {
  const document = JSON.parse(stdout) as { error?: { code?: string } };
  return document.error?.code ?? null;
}

/** `askfolio push --json --target local:<dir>` in the workspace `root`. */
export async function pushLocal(root: string, dir: string, ...extra: string[]) {
  return cli(["push", "--json", "--target", `local:${dir}`, ...extra], { cwd: root });
}
