// `askfolio project update` (docs/07-maintainer-cli.md §2.3): fetches and re-resolves the ref of
// one project (or every project with `--all`) and moves its pin in `lock.json` to the latest
// commit. With `--ref` (single project only), the new ref is also written to `askfolio.yaml`; it
// is resolved first, so a ref that does not resolve leaves both files untouched. Does not build.
// Prints old and new commits, or `unchanged`. With `--all`, a project that fails does not stop
// the others; the command then exits with the first failure's code.
import { type LockProject, RefSchema, schemaIssues } from "@askfolio/shared";
import { writeFileAtomic } from "../atomic-write.js";
import { checkEdit, loadConfig, setProjectRefText } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { CliError, usageError } from "../errors.js";
import { countCommits } from "../git.js";
import { emptyLockFile, pinnedProject, readLockFile, writeLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { pinProject, shortCommit } from "../pin.js";
import { findWorkspace, withWorkspaceLock } from "../workspace.js";

export type ProjectUpdateOptions = {
  readonly workspace: string | undefined;
  readonly id: string | undefined;
  readonly all: boolean;
  readonly ref: string | undefined;
};

type UpdateResult = {
  id: string;
  ref: string;
  status: "moved" | "unchanged" | "pinned" | "failed";
  from: string | null;
  to: string | null;
  commits: number | null;
  error?: { code: string; message: string };
};

function samePin(previous: LockProject, next: LockProject): boolean {
  return (
    previous.commit === next.commit &&
    previous.ref === next.ref &&
    previous.tier === next.tier &&
    JSON.stringify(previous.source) === JSON.stringify(next.source)
  );
}

export async function projectUpdate(
  context: CliContext,
  options: ProjectUpdateOptions,
  output: Output,
): Promise<void> {
  if (options.all === (options.id !== undefined)) {
    throw usageError("project update takes either <id> or --all");
  }
  if (options.all && options.ref !== undefined) {
    throw usageError("--ref needs a single <id>; it cannot be used with --all");
  }
  if (options.ref !== undefined) {
    const check = RefSchema.safeParse(options.ref);
    if (!check.success) {
      throw new CliError(
        "invalid_config",
        schemaIssues(check.error)
          .map((issue) => issue.message)
          .join("\n"),
      );
    }
  }

  const paths = findWorkspace(context.cwd, options.workspace);
  await withWorkspaceLock(paths, "project update", context.now(), output, async () => {
    const loaded = await loadConfig(paths, { env: context.env, output });
    const { config } = loaded;
    const selected = options.all
      ? config.projects
      : config.projects.filter((project) => project.id === options.id);
    if (selected.length === 0 && !options.all) {
      throw new CliError("invalid_config", `unknown project id ${JSON.stringify(options.id)}`);
    }
    const lock = (await readLockFile(paths)) ?? emptyLockFile();

    const results: UpdateResult[] = [];
    let firstFailure: CliError | null = null;
    let lockChanged = false;
    for (const project of selected) {
      const ref = options.ref ?? project.ref ?? config.defaults.ref;
      const previous = lock.projects[project.id];
      try {
        const { pin, target } = await pinProject(paths, project, ref, context, output);
        const next = pinnedProject(previous, pin);
        if (previous !== undefined && samePin(previous, next)) {
          results.push({
            id: project.id,
            ref,
            status: "unchanged",
            from: previous.commit,
            to: pin.commit,
            commits: 0,
          });
          output.line(`· ${project.id}: ${ref} ${shortCommit(pin.commit)} unchanged`);
          continue;
        }
        lock.projects[project.id] = next;
        lockChanged = true;
        if (previous === undefined) {
          results.push({
            id: project.id,
            ref,
            status: "pinned",
            from: null,
            to: pin.commit,
            commits: null,
          });
          output.line(`✔ ${project.id}: ${ref} → ${shortCommit(pin.commit)} (pinned)`);
          continue;
        }
        const commits =
          previous.commit === pin.commit
            ? 0
            : await countCommits(target, previous, pin.commit, { env: context.env, output });
        const status = previous.commit === pin.commit ? "unchanged" : "moved";
        results.push({
          id: project.id,
          ref,
          status,
          from: previous.commit,
          to: pin.commit,
          commits,
        });
        if (status === "unchanged") {
          output.line(`· ${project.id}: ${ref} ${shortCommit(pin.commit)} unchanged`);
        } else {
          const count = commits === null ? "" : ` (${commits} commit${commits === 1 ? "" : "s"})`;
          output.line(
            `✔ ${project.id}: ${ref} ${shortCommit(previous.commit)} → ${shortCommit(pin.commit)}${count}`,
          );
        }
      } catch (error) {
        if (!(error instanceof CliError) || !options.all) throw error;
        firstFailure ??= error;
        results.push({
          id: project.id,
          ref,
          status: "failed",
          from: previous?.commit ?? null,
          to: null,
          commits: null,
          error: { code: error.code, message: error.message },
        });
      }
    }

    let order = config.projects.map((project) => project.id);
    let refWritten = false;
    if (options.ref !== undefined && options.id !== undefined) {
      const id = options.id;
      const ref = options.ref;
      const current = config.projects.find((project) => project.id === id);
      if (current?.ref !== ref) {
        const text = setProjectRefText(loaded, id, ref);
        const edited = checkEdit(
          text,
          (next) =>
            next.projects.length === config.projects.length &&
            next.projects.find((project) => project.id === id)?.ref === ref,
        );
        await writeFileAtomic(paths.config, text, output);
        order = edited.config.projects.map((project) => project.id);
        output.line(`  ${id}: ref set to ${ref} in askfolio.yaml`);
        refWritten = true;
      }
    }
    // Nothing moved: lock.json (and its cliVersion) stays as it is.
    if (lockChanged || refWritten) await writeLockFile(paths, lock, order, output);

    if (firstFailure !== null) {
      const failed = results.filter((result) => result.status === "failed");
      throw new CliError(
        firstFailure.code,
        failed.map((result) => `${result.id}: ${result.error?.message ?? ""}`).join("\n"),
      );
    }
    output.setResult({ projects: results });
  });
}
