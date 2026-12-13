// Target `fly:<app>` (docs/07-maintainer-cli.md §2.6), steps 1 to 3, each through the injectable
// `CommandRunner` with the owner's environment passed through unchanged:
//
// 1. base image: `docker image inspect` reads the labels and the creation time of the generic
//    image; its `org.opencontainers.image.version` label must equal the CLI version, because step
//    2 deploys the Convex functions of the CLI's own version, and its
//    `org.opencontainers.image.revision` label the git commit the CLI was built from, so a stale
//    image of the same version is not shipped (`version_mismatch`, exit 10, both); then
//    `fly auth whoami --json` checks the flyctl login (docs/07 §1.3), so nothing is deployed with
//    an expired login;
// 2. state functions: the Convex CLI's `convex deploy`, run with `process.execPath` from the
//    directory of the installed `@askfolio/state` package. `askfolio` never reads
//    `CONVEX_DEPLOY_KEY`: the Convex CLI finds it in the environment it inherits;
// 3. image deploy, the only Fly-specific code path of Askfolio (AGENTS.md rule 15):
//    `fly deploy <outgoing dir> … --local-only`, whose build context is the outgoing directory.
//
// A failing step stops the push with `deploy_failed` (exit 9) naming the step.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EnvInput } from "@askfolio/shared";
import { CliError } from "../errors.js";
import type { TextSink } from "../output.js";
import { cliVersion, UNKNOWN_REVISION } from "../version.js";
import { DOCKERFILE_NAME } from "./package.js";
import { type CommandRunner, lastLine } from "./runner.js";

/** The OCI label holding the generic image's version (docs/07 §2.6 step 1). */
export const VERSION_LABEL = "org.opencontainers.image.version";
/** The OCI label holding the git commit the generic image was built from (docs/07 §2.6 step 1). */
export const REVISION_LABEL = "org.opencontainers.image.revision";

/** `docker image inspect --format`: the labels and the creation time, as one JSON object. */
export const INSPECT_FORMAT = '{"labels":{{json .Config.Labels}},"created":{{json .Created}}}';

/** The command that builds the generic image `ref` from the checkout's HEAD (docs/07 §2.6). */
export function baseImageBuildCommand(ref: string): string {
  return `docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t ${ref} .`;
}

/** The suffix of a revision built from uncommitted changes (scripts/embed-revision.mjs). */
export const DIRTY_SUFFIX = "-dirty";

/** What step 1 read from the generic image. */
export type BaseImageInfo = {
  readonly version: string;
  readonly revision: string;
  /** Docker's `Created`, as it prints it (RFC 3339, UTC), or `unknown`. */
  readonly created: string;
};

export type FlyStep = "base image" | "state functions" | "image deploy";

export function deployFailed(step: FlyStep, message: string): CliError {
  return new CliError("deploy_failed", `${step} step failed: ${message}`);
}

/** The installed `@askfolio/state` package and the Convex CLI of its own dependency. */
export type StatePackage = { readonly dir: string; readonly convexBin: string };

/**
 * Locates the installed `@askfolio/state` package: its directory holds `convex/`, and its
 * `convex` dependency provides the binary. Resolved at run time, never downloaded.
 */
export function resolveStatePackage(): StatePackage {
  let manifestPath: string;
  let convexManifestPath: string;
  try {
    manifestPath = fileURLToPath(import.meta.resolve("@askfolio/state/package.json"));
    convexManifestPath = createRequire(manifestPath).resolve("convex/package.json");
  } catch (error) {
    throw deployFailed(
      "state functions",
      `cannot locate the installed @askfolio/state package or its convex dependency (${(error as Error).message}); reinstall @askfolio/cli`,
    );
  }
  const dir = dirname(manifestPath);
  if (!existsSync(join(dir, "convex")) || !statSync(join(dir, "convex")).isDirectory()) {
    throw deployFailed(
      "state functions",
      `${dir} holds no convex/ directory; reinstall @askfolio/cli`,
    );
  }
  const convexManifest = JSON.parse(readFileSync(convexManifestPath, "utf8")) as {
    bin?: string | Record<string, string>;
  };
  const bin =
    typeof convexManifest.bin === "string" ? convexManifest.bin : convexManifest.bin?.convex;
  if (bin === undefined) {
    throw deployFailed(
      "state functions",
      `the convex package at ${dirname(convexManifestPath)} has no convex binary`,
    );
  }
  return { dir, convexBin: join(dirname(convexManifestPath), bin) };
}

type StepContext = {
  readonly runner: CommandRunner;
  readonly env: EnvInput;
  readonly cwd: string;
  /** Where the deploy commands' output is streamed (stderr). */
  readonly log: TextSink;
};

/**
 * Step 1: the generic image's version label must equal the CLI version, and its revision label
 * the CLI's revision (`version_mismatch`). A missing label, an empty one, a CLI revision of
 * `unknown` and a `-dirty` revision on either side never match.
 */
export async function checkBaseImage(
  baseImage: string,
  revision: string,
  step: StepContext,
): Promise<BaseImageInfo> {
  const result = await step.runner({
    command: "docker",
    args: ["image", "inspect", "--format", INSPECT_FORMAT, baseImage],
    cwd: step.cwd,
    env: step.env,
    stream: null,
  });
  if (result === null) {
    throw deployFailed(
      "base image",
      "docker not found on PATH; install Docker and start it (docker info)",
    );
  }
  if (result.code !== 0) {
    const detail = lastLine(result.stderr);
    throw deployFailed(
      "base image",
      `docker image inspect ${baseImage} exited with code ${result.code}${detail ? `: ${detail}` : ""}; build the generic image in the Askfolio checkout the CLI was built from (${baseImageBuildCommand(`askfolio:${cliVersion()}`)}) or pass --base-image`,
    );
  }
  let inspected: unknown;
  try {
    inspected = JSON.parse(result.stdout.trim() || "null");
  } catch {
    throw deployFailed("base image", `docker image inspect ${baseImage} printed unparsable labels`);
  }
  const record =
    inspected !== null && typeof inspected === "object"
      ? (inspected as { labels?: unknown; created?: unknown })
      : {};
  const labels =
    record.labels !== null && typeof record.labels === "object"
      ? (record.labels as Record<string, unknown>)
      : {};
  const label = (name: string): string | null => {
    const value = labels[name];
    return typeof value === "string" && value.trim() !== "" ? value : null;
  };
  const version = label(VERSION_LABEL);
  if (version !== cliVersion()) {
    throw new CliError(
      "version_mismatch",
      `base image ${baseImage} is version ${version ?? `unknown (no ${VERSION_LABEL} label)`}, askfolio is ${cliVersion()}: build or obtain the generic image of version ${cliVersion()}, or pass --base-image`,
    );
  }
  const imageRevision = label(REVISION_LABEL);
  if (
    revision === UNKNOWN_REVISION ||
    imageRevision !== revision ||
    revision.endsWith(DIRTY_SUFFIX) ||
    imageRevision.endsWith(DIRTY_SUFFIX)
  ) {
    const cliSide =
      revision === UNKNOWN_REVISION
        ? `${UNKNOWN_REVISION} (built without git and without REVISION)`
        : revision.endsWith(DIRTY_SUFFIX)
          ? `${revision} (built from uncommitted changes)`
          : revision;
    throw new CliError(
      "version_mismatch",
      `base image ${baseImage} is revision ${imageRevision ?? `unknown (no ${REVISION_LABEL} label)`}, askfolio is revision ${cliSide}: build both from one commit, with no uncommitted change, in the Askfolio checkout: pnpm install --frozen-lockfile && pnpm build && ${baseImageBuildCommand(baseImage)}`,
    );
  }
  const created =
    typeof record.created === "string" && record.created !== "" ? record.created : "unknown";
  return { version, revision: imageRevision, created };
}

/**
 * Before step 2: flyctl must be logged in (docs/07 §1.3, `fly auth whoami --json`), so that an
 * expired login stops the push before the Convex functions are deployed rather than at step 3.
 * The output names the account: it is captured and never printed.
 */
export async function checkFlyLogin(step: StepContext): Promise<void> {
  for (const command of ["fly", "flyctl"]) {
    const result = await step.runner({
      command,
      args: ["auth", "whoami", "--json"],
      cwd: step.cwd,
      env: step.env,
      stream: null,
    });
    if (result === null) continue;
    if (result.code !== 0) {
      const detail = lastLine(result.stderr);
      throw deployFailed(
        "image deploy",
        `${command} auth whoami exited with code ${result.code}${detail ? ` (${detail})` : ""}: flyctl is not logged in; run fly auth login, then push again (nothing was deployed)`,
      );
    }
    return;
  }
  throw deployFailed("image deploy", "neither fly nor flyctl was found on PATH; install flyctl");
}

/** Step 2: `convex deploy` from the installed `@askfolio/state` package. */
export async function deployStateFunctions(
  statePackage: StatePackage,
  execPath: string,
  step: StepContext,
): Promise<void> {
  const result = await step.runner({
    command: execPath,
    args: [statePackage.convexBin, "deploy", "--codegen", "disable"],
    cwd: statePackage.dir,
    env: step.env,
    stream: step.log,
  });
  if (result === null || result.code !== 0) {
    const detail = result === null ? "" : lastLine(result.stderr);
    throw deployFailed(
      "state functions",
      `convex deploy ${result === null ? "could not start" : `exited with code ${result.code}`}${detail ? ` (${detail})` : ""}; set CONVEX_DEPLOY_KEY to the production deploy key of the right Convex deployment for the push command only, then push again`,
    );
  }
}

/** The arguments of step 3, exactly as docs/07 §2.6 writes them. */
export function flyDeployArgs(input: {
  readonly outgoingDir: string;
  readonly app: string;
  readonly flyConfig: string;
  readonly pushId: string;
}): string[] {
  return [
    "deploy",
    input.outgoingDir,
    "--app",
    input.app,
    "--config",
    input.flyConfig,
    "--dockerfile",
    join(input.outgoingDir, DOCKERFILE_NAME),
    "--local-only",
    "--image-label",
    input.pushId,
    "--ha=false",
  ];
}

/** Step 3: `fly deploy --local-only` of the owner image (`fly`, else `flyctl`, on PATH). */
export async function deployImage(
  input: Parameters<typeof flyDeployArgs>[0],
  step: StepContext,
): Promise<void> {
  const args = flyDeployArgs(input);
  for (const command of ["fly", "flyctl"]) {
    const result = await step.runner({
      command,
      args,
      cwd: input.outgoingDir,
      env: step.env,
      stream: step.log,
    });
    if (result === null) continue;
    if (result.code !== 0) {
      const detail = lastLine(result.stderr);
      throw deployFailed(
        "image deploy",
        `fly deploy exited with code ${result.code}${detail ? ` (${detail})` : ""}; check docker info, fly auth whoami and fly logs -a ${input.app}, then push again`,
      );
    }
    return;
  }
  throw deployFailed("image deploy", "neither fly nor flyctl was found on PATH; install flyctl");
}

/** The owner image reference in the app's private registry. */
export function ownerImage(app: string, pushId: string): string {
  return `registry.fly.io/${app}:${pushId}`;
}
