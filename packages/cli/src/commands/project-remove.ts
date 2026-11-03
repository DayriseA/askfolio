// `askfolio project remove` (docs/07-maintainer-cli.md §2.4): removes the entry from
// `askfolio.yaml` and `lock.json`, and deletes `.askfolio/snapshot/projects/<id>/`,
// `.askfolio/cache/<id>.git` and the prepared directory `.askfolio/cards/<id>/` (with a backup an
// interrupted `card prepare` left) when present, then regenerates `index.md` and `manifest.json` of the
// local snapshot from the remaining project directories, without any LLM call (nothing to do when
// no snapshot was built). An unknown id exits 3. A `scan.allow`
// entry that targets the project would leave `askfolio.yaml` invalid: the command refuses (exit 3)
// and names the entries to remove first (S64).
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { regenerateIndexAndManifest } from "../build/manifest.js";
import { isoSeconds } from "../build/orchestrate.js";
import { preparedBackup, preparedDir } from "../cards/local/prepared.js";
import { checkEdit, configError, issueAt, loadConfig, removeProjectText } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { CliError } from "../errors.js";
import { emptyLockFile, readLockFile, writeLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { cliVersion } from "../version.js";
import { CONFIG_FILE, findWorkspace, STATE_DIR, withWorkspaceLock } from "../workspace.js";

export type ProjectRemoveOptions = {
  readonly workspace: string | undefined;
  readonly id: string;
};

export async function projectRemove(
  context: CliContext,
  options: ProjectRemoveOptions,
  output: Output,
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  await withWorkspaceLock(paths, "project remove", context.now(), output, async () => {
    const loaded = await loadConfig(paths, { env: context.env, output });
    const { config } = loaded;
    const { id } = options;
    if (!config.projects.some((project) => project.id === id)) {
      throw new CliError("invalid_config", `unknown project id ${JSON.stringify(id)}`);
    }
    const allowIssues = config.scan.allow.flatMap((entry, index) =>
      entry.target === id
        ? [
            issueAt(
              loaded,
              ["scan", "allow", index, "target"],
              `invalid allow entry #${index + 1}: target ${JSON.stringify(id)} is the project being removed; remove the entry first`,
            ),
          ]
        : [],
    );
    if (allowIssues.length > 0) throw configError(allowIssues);
    const lock = await readLockFile(paths);

    const text = removeProjectText(loaded, id);
    const edited = checkEdit(
      text,
      (next) =>
        next.projects.length === config.projects.length - 1 &&
        !next.projects.some((project) => project.id === id),
    );
    await writeFileAtomic(paths.config, text, output);

    const pinned = lock !== null && id in lock.projects;
    const remaining =
      lock === null
        ? emptyLockFile()
        : {
            ...lock,
            projects: Object.fromEntries(
              Object.entries(lock.projects).filter(([key]) => key !== id),
            ),
          };
    if (lock !== null && pinned) {
      await writeLockFile(
        paths,
        remaining,
        edited.config.projects.map((project) => project.id),
        output,
      );
    }

    // The id follows the scope grammar, so these paths stay inside .askfolio/.
    const deleted: string[] = [];
    for (const [path, label] of [
      [join(paths.snapshotDir, "projects", id), `${STATE_DIR}/snapshot/projects/${id}/`],
      [join(paths.cacheDir, `${id}.git`), `${STATE_DIR}/cache/${id}.git`],
      [preparedDir(paths, id), `${STATE_DIR}/cards/${id}/`],
      [preparedBackup(paths, id), `${STATE_DIR}/cards/${id}.previous/`],
    ] as const) {
      if (existsSync(path)) {
        await rm(path, { recursive: true, force: true, maxRetries: 3 });
        deleted.push(label);
      }
    }

    const regenerated = await regenerateIndexAndManifest(
      paths,
      {
        config: edited.config,
        lock: remaining,
        builtAt: isoSeconds(context.now()),
        cliVersion: cliVersion(),
      },
      output,
    );

    output.line(
      `✔ removed ${id} from ${CONFIG_FILE}${pinned ? ` and ${STATE_DIR}/lock.json` : ""}`,
    );
    for (const label of deleted) output.line(`  deleted ${label}`);
    if (regenerated) {
      output.line(`  regenerated ${STATE_DIR}/snapshot/index.md and manifest.json`);
    }
    output.line("Run askfolio build, then askfolio push, to remove it from the deployed snapshot.");
    output.setResult({ removed: id, deleted });
  });
}
