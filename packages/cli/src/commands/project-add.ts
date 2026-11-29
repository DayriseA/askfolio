// `askfolio project add` (docs/07-maintainer-cli.md §2.2): validates the id, source and tier as
// in docs/04 §1.3, resolves the ref (`--ref`, else `defaults.ref`, else `main`) to a commit with
// the owner's credentials, appends the project to `askfolio.yaml` (comments and order preserved;
// `title` defaults to the id; `ref` written only when given) and records the pin in `lock.json`.
// Does not build (S43: resolve and pin only; a shallow fetch reads the committer date).
import { MAX_PROJECTS, ProjectConfigSchema, schemaIssues, type Tier } from "@askfolio/shared";
import { writeFileAtomic } from "../atomic-write.js";
import { notesOverlaps } from "../cards/notes.js";
import {
  appendProjectText,
  checkEdit,
  configError,
  issueAt,
  isTableMessage,
  loadConfig,
  type NewProject,
} from "../config-file.js";
import type { CliContext } from "../environment.js";
import { CliError } from "../errors.js";
import { isGitWorkTree } from "../git.js";
import { emptyLockFile, pinnedProject, readLockFile, writeLockFile } from "../lock-file.js";
import type { Output } from "../output.js";
import { pinProject, shortCommit } from "../pin.js";
import { classifySource, isSourceProblem, localSourcePath } from "../source.js";
import { CONFIG_FILE, findWorkspace, withWorkspaceLock } from "../workspace.js";

export type ProjectAddOptions = {
  readonly workspace: string | undefined;
  readonly id: string;
  readonly source: string;
  readonly tier: string;
  readonly ref: string | undefined;
  readonly title: string | undefined;
};

const ARGUMENT_NAMES: Record<string, string> = {
  id: "<id>",
  title: "--title",
  source: "--source",
  ref: "--ref",
  tier: "--tier",
};

/** The docs/04 §1.3 messages for the command-line values (no position: they are not in a file). */
function argumentProblems(project: NewProject): string[] {
  const result = ProjectConfigSchema.safeParse(project);
  if (result.success) return [];
  return schemaIssues(result.error).map((issue) => {
    if (isTableMessage(issue.message)) return issue.message;
    const name = ARGUMENT_NAMES[String(issue.path[0])] ?? String(issue.path[0]);
    return `${name}: ${issue.message}`;
  });
}

export async function projectAdd(
  context: CliContext,
  options: ProjectAddOptions,
  output: Output,
): Promise<void> {
  const paths = findWorkspace(context.cwd, options.workspace);
  await withWorkspaceLock(paths, "project add", context.now(), output, async () => {
    const loaded = await loadConfig(paths, { env: context.env, output });
    const { config } = loaded;
    const project: NewProject = {
      id: options.id,
      title: options.title ?? options.id,
      source: options.source,
      ...(options.ref !== undefined ? { ref: options.ref } : {}),
      tier: options.tier as Tier,
    };

    const problems = argumentProblems(project);
    const source = classifySource(project.source);
    if (isSourceProblem(source)) problems.push(source.message);
    if (problems.length > 0) throw new CliError("invalid_config", problems.join("\n"));

    const existing = config.projects.findIndex((entry) => entry.id === project.id);
    if (existing !== -1) {
      throw configError([
        issueAt(
          loaded,
          ["projects", existing, "id"],
          `duplicate project id ${JSON.stringify(project.id)}`,
        ),
      ]);
    }
    if (config.projects.length >= MAX_PROJECTS) {
      throw configError([issueAt(loaded, ["projects"], `at most ${MAX_PROJECTS} projects`)]);
    }
    if (
      !isSourceProblem(source) &&
      source.kind === "local" &&
      !(await isGitWorkTree(localSourcePath(paths.root, source.path), { env: context.env, output }))
    ) {
      throw new CliError(
        "invalid_config",
        `local source ${JSON.stringify(source.path)} is not a git repository`,
      );
    }
    // Owner notes of a declared project inside the new source: its repository would publish them
    // (docs/04 §1.3), and every later command would refuse the workspace.
    const overlaps = await notesOverlaps(
      paths.root,
      { profile: config.profile, projects: [...config.projects, project] },
      "add",
    );
    if (overlaps.length > 0) {
      throw new CliError("invalid_config", overlaps.map((overlap) => overlap.message).join("\n"));
    }
    const lock = (await readLockFile(paths)) ?? emptyLockFile();

    const ref = project.ref ?? config.defaults.ref;
    const { pin } = await pinProject(paths, project, ref, context, output);

    const text = appendProjectText(loaded, project);
    const edited = checkEdit(text, (next) => {
      const added = next.projects.at(-1);
      return (
        next.projects.length === config.projects.length + 1 &&
        added?.id === project.id &&
        added.title === project.title &&
        added.source === project.source &&
        added.ref === project.ref &&
        added.tier === project.tier
      );
    });
    await writeFileAtomic(paths.config, text, output);

    lock.projects[project.id] = pinnedProject(undefined, pin);
    await writeLockFile(
      paths,
      lock,
      edited.config.projects.map((entry) => entry.id),
      output,
    );

    output.line(
      `✔ ${project.id}: ${project.source} ${ref} → ${shortCommit(pin.commit)} (${pin.committedAt.slice(0, 10)})`,
    );
    output.line(`Added to ${CONFIG_FILE} as tier ${project.tier}.`);
    output.line(
      `Next: askfolio card prepare ${project.id}, write and check its card.json (askfolio card check ${project.id}), then askfolio build`,
    );
    output.setResult({
      project: {
        id: project.id,
        title: project.title,
        tier: project.tier,
        ref,
        commit: pin.commit,
        committedAt: pin.committedAt,
        resolvedRef: pin.source.resolvedRef,
      },
    });
  });
}
