// Target `fly:<app>` (docs/07-maintainer-cli.md §2.6), steps 1 to 3, each through the injectable
// `CommandRunner` with the owner's environment passed through unchanged:
//
// 1. base image: `docker image inspect` reads the `org.opencontainers.image.version` label of the
//    generic image, which must equal the CLI version (`version_mismatch`, exit 10), because step 2
//    deploys the Convex functions of the CLI's own version; then `fly auth whoami --json`
//    checks the flyctl login (docs/07 §1.3), so nothing is deployed with an expired login;
// 2. state functions: the Convex CLI's `convex deploy`, run with `process.execPath` from the
//    directory of the installed `@askfolio/state` package (S55). `askfolio` never reads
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
import { cliVersion } from "../version.js";
import { DOCKERFILE_NAME } from "./package.js";
import { type CommandRunner, lastLine } from "./runner.js";

/** The OCI label holding the generic image's version (docs/07 §2.6 step 1). */
export const VERSION_LABEL = "org.opencontainers.image.version";

export type FlyStep = "base image" | "state functions" | "image deploy";

export function deployFailed(step: FlyStep, message: string): CliError {
  return new CliError("deploy_failed", `${step} step failed: ${message}`);
}

/** The installed `@askfolio/state` package and the Convex CLI of its own dependency. */
export type StatePackage = { readonly dir: string; readonly convexBin: string };

/**
 * Locates the installed `@askfolio/state` package (S55): its directory holds `convex/`, and its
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

/** Step 1: the generic image's version label must equal the CLI version. */
export async function checkBaseImage(baseImage: string, step: StepContext): Promise<string> {
  const result = await step.runner({
    command: "docker",
    args: ["image", "inspect", "--format", "{{json .Config.Labels}}", baseImage],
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
      `docker image inspect ${baseImage} exited with code ${result.code}${detail ? `: ${detail}` : ""}; build the generic image (docker build -f deploy/Dockerfile -t askfolio:${cliVersion()} .) or pass --base-image`,
    );
  }
  let labels: unknown;
  try {
    labels = JSON.parse(result.stdout.trim() || "null");
  } catch {
    throw deployFailed("base image", `docker image inspect ${baseImage} printed unparsable labels`);
  }
  const version =
    labels !== null && typeof labels === "object"
      ? (labels as Record<string, unknown>)[VERSION_LABEL]
      : undefined;
  if (version !== cliVersion()) {
    throw new CliError(
      "version_mismatch",
      `base image ${baseImage} is version ${typeof version === "string" ? version : `unknown (no ${VERSION_LABEL} label)`}, askfolio is ${cliVersion()}: build or obtain the generic image of version ${cliVersion()}, or pass --base-image`,
    );
  }
  return version;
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
      `convex deploy ${result === null ? "could not start" : `exited with code ${result.code}`}${detail ? ` (${detail})` : ""}; export CONVEX_DEPLOY_KEY with the production deploy key of your Convex deployment, then push again`,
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
