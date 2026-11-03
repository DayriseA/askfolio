// `askfolio card prepare (<id>... | --all)` and `askfolio card check (<id>... | --all)`
// (docs/07-maintainer-cli.md §2.9, §2.10): the inputs of a card written by a local agent, and the
// build's checks on that card. `card prepare` holds the workspace lock; `card check` does not take
// it (one agent per card may run it in parallel) and refuses while another command holds it. Both
// read no `ASKFOLIO_LLM_*` variable and make no model call. The work is `cards/local/`.
import type { BuildServices } from "../build/orchestrate.js";
import { runCheck } from "../cards/local/check.js";
import { runPrepare } from "../cards/local/prepare.js";
import { selectCardProjects } from "../cards/local/prepared.js";
import { loadConfig } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { usageError } from "../errors.js";
import { emptyLockFile, readLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { findWorkspace, refuseWhileBusy, withWorkspaceLock } from "../workspace.js";

export type CardCommandOptions = {
  readonly workspace: string | undefined;
  readonly ids: readonly string[];
  readonly all: boolean;
};

/** `<id>...` or `--all`, not both and not neither (exit 2). */
export function checkCardSelection(command: string, ids: readonly string[], all: boolean): void {
  if (all && ids.length > 0)
    throw usageError(`askfolio ${command}: give <id>... or --all, not both`);
  if (!all && ids.length === 0) throw usageError(`askfolio ${command} needs <id>... or --all`);
}

export async function cardPrepare(
  context: CliContext,
  options: CardCommandOptions,
  output: Output,
  services: Pick<BuildServices, "scannerRunner"> = {},
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  await withWorkspaceLock(paths, "card prepare", context.now(), output, async () => {
    const { config } = await loadConfig(paths, { env: context.env, output });
    const projects = selectCardProjects(config, options.ids, options.all);
    const lock = (await readLockFile(paths)) ?? emptyLockFile();
    output.setResult(
      await runPrepare({ paths, config, lock, context, output, services, projects }),
    );
  });
}

export async function cardCheck(
  context: CliContext,
  options: CardCommandOptions,
  output: Output,
  services: Pick<BuildServices, "scannerRunner"> = {},
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  await refuseWhileBusy(paths);
  const { config } = await loadConfig(paths, { env: context.env, output });
  const projects = selectCardProjects(config, options.ids, options.all);
  const lock = await readLockFile(paths);
  output.setResult(await runCheck({ paths, config, lock, context, output, services, projects }));
}
