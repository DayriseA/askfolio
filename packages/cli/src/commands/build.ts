// `askfolio build [--project <id>]... [--force] [--no-cards]` (docs/07-maintainer-cli.md §2.5):
// builds `.askfolio/snapshot/` incrementally under the workspace lock, which covers the whole
// build. `askfolio.yaml` is read once; `lock.json` records the SHA-256 of the exact bytes read
// (`configSha256`), which `push` compares with the file. The work itself is `build/orchestrate.ts`.
import type { CliConfig } from "@askfolio/shared";
import { type BuildServices, runBuild } from "../build/orchestrate.js";
import { loadConfigWithDigest } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { emptyLockFile, readLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { findWorkspace, withWorkspaceLock } from "../workspace.js";

export type BuildCommandOptions = {
  readonly workspace: string | undefined;
  readonly projects: readonly string[];
  readonly force: boolean;
  readonly noCards: boolean;
};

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
        noCards: options.noCards,
      },
    });
    output.setResult(result);
  });
}
