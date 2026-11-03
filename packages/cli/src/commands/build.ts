// `askfolio build [--project <id>]... [--force] [--cards api|local | --no-cards]`
// (docs/07-maintainer-cli.md §2.5): builds `.askfolio/snapshot/` incrementally under the workspace
// lock, which covers the whole build. `askfolio.yaml` is read once; `lock.json` records the SHA-256
// of the exact bytes read (`configSha256`), which `push` compares with the file. The work itself
// is `build/orchestrate.ts`.
import type { CliConfig } from "@askfolio/shared";
import { type BuildServices, type CardsMode, runBuild } from "../build/orchestrate.js";
import { loadConfigWithDigest } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { usageError } from "../errors.js";
import { emptyLockFile, readLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { findWorkspace, withWorkspaceLock } from "../workspace.js";

export type BuildCommandOptions = {
  readonly workspace: string | undefined;
  readonly projects: readonly string[];
  readonly force: boolean;
  readonly cards: CardsMode;
};

/**
 * The writer mode of `--cards` (default `api`) and `--no-cards` (`none`); a usage error (exit 2)
 * for another value or for both flags together (docs/07 §2.5).
 */
export function cardsMode(cards: string | undefined, noCards: boolean): CardsMode {
  if (cards !== undefined && noCards) {
    throw usageError("--cards and --no-cards cannot be combined");
  }
  if (noCards) return "none";
  if (cards === undefined || cards === "api") return "api";
  if (cards === "local") return "local";
  throw usageError(`--cards takes api or local, not ${JSON.stringify(cards)}`);
}

export async function build(
  context: CliContext,
  cli: CliConfig<"build">,
  options: BuildCommandOptions,
  output: Output,
  services: BuildServices = {},
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  await withWorkspaceLock(paths, "build", context.now(), output, async () => {
    const { loaded, sha256 } = await loadConfigWithDigest(paths, { env: context.env, output });
    const lock = (await readLockFile(paths)) ?? emptyLockFile();
    const result = await runBuild({
      paths,
      config: loaded.config,
      configSha256: sha256,
      cli,
      lock,
      context,
      output,
      services,
      options: {
        projects: [...new Set(options.projects)],
        force: options.force,
        cards: options.cards,
      },
    });
    output.setResult(result);
  });
}
