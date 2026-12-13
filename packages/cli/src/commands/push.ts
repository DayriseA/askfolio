// `askfolio push --target (local:<dir> | fly:<app>) [--dry-run] [--force] [--base-image <ref>]
// [--fly-config <path>]` (docs/07-maintainer-cli.md §2.6), under the workspace lock:
//
// 1. preconditions and validation (`push/preconditions.ts`, exit 10 or 8);
// 2. `fly:` — the fly.toml check and the base image check (`push/target-fly.ts`, step 1), whose
//    revision is part of the comparison with the last push;
// 3. the plan against `push-state.json[target]`, `nothing to push` (exit 0) unless `--force`;
// 4. `local:` — the validated snapshot copied into `<dir>` (`push/target-local.ts`);
//    `fly:` — packaging into `.askfolio/outgoing/<pushId>/`, then the Convex functions,
//    `fly deploy --local-only` (`push/target-fly.ts`) and the health check;
// 5. `push-state.json[target]` recorded on success only.
//
// `--dry-run` stops after the plan and the size: for `fly:` it runs the base image check
// (`docker image inspect`, read-only), so it prints the image's revision and creation time and
// fails as the push would, then packages into the outgoing directory (kept for inspection); for
// `local:` it writes nothing.
// The CLI sends no HTTP request of its own, for either target and with or without `--dry-run`,
// except the health check of a `fly:` push at step 4 when `ASKFOLIO_PUBLIC_URL` is set. The rules:
// docs/07 §2.6.
import { existsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type CliConfig, snapshotVersionOf } from "@askfolio/shared";
import { treeHash } from "@askfolio/shared/node";
import { formatBytes } from "../build/filter.js";
import type { CliContext } from "../environment.js";
import { usageError } from "../errors.js";
import type { Output } from "../output.js";
import { checkImageReference } from "../push/dockerfile.js";
import { checkHealth, type FetchFunction, type HealthCheck } from "../push/health.js";
import { newPushId, packageSnapshot, TAR_NAME } from "../push/package.js";
import { computePlan, type PlanEntry, planLines } from "../push/plan.js";
import { checkSnapshot } from "../push/preconditions.js";
import { readPushState, recordPush } from "../push/push-state.js";
import { type CommandRunner, spawnRunner } from "../push/runner.js";
import {
  type BaseImageInfo,
  checkBaseImage,
  checkFlyLogin,
  deployFailed,
  deployImage,
  deployStateFunctions,
  ownerImage,
  resolveStatePackage,
  type StatePackage,
} from "../push/target-fly.js";
import {
  checkLocalTarget,
  localTargetDir,
  manifestSha256Of,
  pushLocal,
  snapshotSize,
} from "../push/target-local.js";
import { cliRevision, cliVersion } from "../version.js";
import { findWorkspace, type WorkspacePaths, withWorkspaceLock } from "../workspace.js";

/** Services a test injects in place of the real tools and network. */
export type PushServices = {
  readonly runner?: CommandRunner;
  readonly fetch?: FetchFunction;
  readonly resolveStatePackage?: () => StatePackage;
  /** The CLI revision compared with the base image's; default `cliRevision()`. */
  readonly cliRevision?: string;
};

export type PushCommandOptions = {
  readonly workspace: string | undefined;
  readonly target: string | undefined;
  readonly dryRun: boolean;
  readonly force: boolean;
  readonly baseImage: string | undefined;
  readonly flyConfig: string | undefined;
};

type LocalTarget = { readonly kind: "local"; readonly key: string; readonly dir: string };
type FlyApp = { readonly kind: "fly"; readonly key: string; readonly app: string };
/** A push target; a fly one with its base image and its fly configuration file. */
type Target = LocalTarget | (FlyApp & { readonly baseImage: string; readonly flyConfig: string });

/** Fly app names: lowercase letters, digits and hyphens, not at either end. */
const FLY_APP_NAME = /^[a-z0-9-]{1,63}$/;

function parseTarget(
  spec: string | undefined,
  context: CliContext,
  output: Output,
): LocalTarget | FlyApp {
  if (spec === undefined) throw usageError("push needs --target local:<dir> or --target fly:<app>");
  if (spec.startsWith("local:") && spec.length > "local:".length) {
    const dir = localTargetDir(spec.slice("local:".length), context.cwd, process.platform, output);
    return { kind: "local", key: `local:${dir}`, dir };
  }
  if (spec.startsWith("fly:")) {
    const app = spec.slice("fly:".length);
    if (FLY_APP_NAME.test(app) && !app.startsWith("-") && !app.endsWith("-")) {
      return { kind: "fly", key: `fly:${app}`, app };
    }
  }
  throw usageError(
    `--target ${JSON.stringify(spec)} is neither local:<dir> nor fly:<app> (app names: lowercase letters, digits and hyphens)`,
  );
}

type PushResult = {
  target: string;
  dryRun: boolean;
  nothingToPush: boolean;
  snapshotVersion: string;
  baseImage: string | null;
  baseImageRevision: string | null;
  baseImageCreated: string | null;
  plan: readonly PlanEntry[];
  pushId: string | null;
  outgoing: string | null;
  tarBytes: number | null;
  image: string | null;
  health: HealthCheck | null;
};

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export async function push(
  context: CliContext,
  cli: CliConfig<"push">,
  options: PushCommandOptions,
  output: Output,
  services: PushServices = {},
): Promise<void> {
  const parsed = parseTarget(options.target, context, output);
  let target: Target;
  let paths: WorkspacePaths;
  if (parsed.kind === "local") {
    if (options.baseImage !== undefined || options.flyConfig !== undefined) {
      throw usageError("--base-image and --fly-config apply to fly: targets only");
    }
    paths = findWorkspace(context.cwd, options.workspace);
    target = parsed;
  } else {
    const baseImage = checkImageReference(options.baseImage ?? `askfolio:${cliVersion()}`);
    paths = findWorkspace(context.cwd, options.workspace);
    const flyConfig =
      options.flyConfig === undefined
        ? join(paths.root, "fly.toml")
        : resolve(context.cwd, options.flyConfig);
    target = { ...parsed, baseImage, flyConfig };
  }
  const baseImage = target.kind === "fly" ? target.baseImage : null;

  await withWorkspaceLock(paths, "push", context.now(), output, async () => {
    const checked = await checkSnapshot(paths);
    const snapshotVersion = snapshotVersionOf(checked.manifest.builtAt);
    if (target.kind === "local") await checkLocalTarget(target.dir, paths);

    const step = {
      runner: services.runner ?? spawnRunner,
      env: context.env,
      cwd: paths.root,
      log: context.stderr,
    };
    // fly: the configuration, then step 1, before the plan: the base image's revision is compared
    // with the last push's, so an image rebuilt from a new commit is something to push.
    let base: BaseImageInfo | null = null;
    if (target.kind === "fly") {
      // Checked before step 1 and packaging: a dry run reports it, and nothing is deployed.
      if (!existsSync(target.flyConfig) || !statSync(target.flyConfig).isFile()) {
        throw deployFailed(
          "image deploy",
          `fly configuration ${target.flyConfig} not found; copy deploy/fly.toml.example there (docs/07 §3.1) or pass --fly-config`,
        );
      }
      base = await checkBaseImage(target.baseImage, services.cliRevision ?? cliRevision(), step);
    }

    const previous = (await readPushState(paths))[target.key];
    const plan = computePlan(
      checked.manifest,
      checked.manifestSha256,
      baseImage,
      base?.revision ?? null,
      previous,
    );
    output.line(
      `Target ${target.key}   ${baseImage === null ? "" : `base image ${baseImage}   `}snapshot ${snapshotVersion}`,
    );
    for (const line of planLines(plan)) output.line(line);
    if (base !== null) {
      output.line(
        `Base image ${baseImage}: version ${base.version}, revision ${base.revision}, created ${base.created}`,
      );
      if (previous !== undefined && previous.baseImageRevision !== base.revision) {
        output.line(
          `  base image revision changed since the last push (${previous.baseImageRevision ?? "not recorded"} → ${base.revision})`,
        );
      }
    }
    // A local target counts as pushed only while it still holds that manifest: a directory
    // emptied by hand, or a fresh checkout whose gitignored snapshot/ is gone, is pushed again.
    let targetIntact = true;
    if (plan.nothingToPush && target.kind === "local") {
      targetIntact = (await manifestSha256Of(target.dir)) === previous?.manifestSha256;
      if (!targetIntact && !options.force) {
        output.line(`${target.dir} no longer holds the pushed snapshot; pushing it again`);
      }
    }

    const result: PushResult = {
      target: target.key,
      dryRun: options.dryRun,
      nothingToPush: plan.nothingToPush && targetIntact && !options.force,
      snapshotVersion,
      baseImage,
      baseImageRevision: base?.revision ?? null,
      baseImageCreated: base?.created ?? null,
      plan: plan.entries,
      pushId: null,
      outgoing: null,
      tarBytes: null,
      image: null,
      health: null,
    };
    if (result.nothingToPush) {
      output.line("nothing to push");
      output.setResult(result);
      return;
    }

    const started = context.now();
    const pushId = newPushId(started);
    const entry = {
      pushId,
      snapshotVersion,
      manifestSha256: checked.manifestSha256,
      baseImage,
      ...(base === null ? {} : { baseImageRevision: base.revision }),
      projects: Object.fromEntries(
        checked.manifest.projects.map((project) => [project.id, project.dirHash]),
      ),
    };

    if (target.kind === "local") {
      const size = await snapshotSize(paths.snapshotDir);
      if (options.dryRun) {
        output.line(
          `dry run: would copy ${size.files} files, ${formatBytes(size.bytes)} into ${target.dir}; nothing written`,
        );
        output.setResult(result);
        return;
      }
      output.line(`Copying snapshot… ${size.files} files, ${formatBytes(size.bytes)}`);
      await pushLocal(target.dir, paths, await treeHash(paths.snapshotDir), output);
      await recordPush(
        paths,
        target.key,
        { ...entry, pushedAt: context.now().toISOString() },
        output,
      );
      output.line("restart the service to load it (docker compose restart askfolio)");
      output.setResult({ ...result, pushId });
      return;
    }

    // fly:<app>, whose configuration and base image were checked above.
    const { app, flyConfig } = target;
    const packaged = await packageSnapshot({
      paths,
      pushId,
      now: started,
      manifest: checked.manifest,
      manifestSha256: checked.manifestSha256,
      baseImage: target.baseImage,
      output,
    });
    output.line(`Packaging ${TAR_NAME}… ${formatBytes(packaged.descriptor.tarBytes)}`);
    Object.assign(result, {
      pushId,
      outgoing: packaged.dir,
      tarBytes: packaged.descriptor.tarBytes,
    });
    if (options.dryRun) {
      output.line(`dry run: ${packaged.dir} kept for inspection; nothing deployed`);
      output.setResult(result);
      return;
    }
    await checkFlyLogin(step);

    const statePackage = (services.resolveStatePackage ?? resolveStatePackage)();
    let mark = context.now().getTime();
    await deployStateFunctions(statePackage, process.execPath, step);
    output.line(
      `Deploying state functions (convex deploy)… done (${seconds(context.now().getTime() - mark)})`,
    );

    mark = context.now().getTime();
    await deployImage({ outgoingDir: packaged.dir, app, flyConfig, pushId }, step);
    output.line(
      `Building and deploying owner image (fly deploy --local-only)… done (${seconds(context.now().getTime() - mark)})`,
    );

    const image = ownerImage(app, pushId);
    await recordPush(
      paths,
      target.key,
      { ...entry, pushedAt: context.now().toISOString(), image },
      output,
    );
    // The image holds the archive now; the Dockerfile and push.json stay as the push's record.
    await rm(join(packaged.dir, TAR_NAME), { force: true, maxRetries: 3 });
    Object.assign(result, { image });

    if (cli.publicUrl !== null) {
      const fetchImpl: FetchFunction = services.fetch ?? ((url, init) => fetch(url, init));
      const health = await checkHealth(cli.publicUrl, snapshotVersion, fetchImpl);
      if (health.warning === null) {
        output.line(`✔ health: snapshot ${health.snapshotVersion}, state ${health.state}`);
      } else {
        output.warn(health.warning);
      }
      result.health = health;
    }
    output.setResult(result);
  });
}
