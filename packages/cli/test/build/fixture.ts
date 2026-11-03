// Fixture repositories for the files stage, built through the git index (`hash-object`,
// `update-index --cacheinfo`) rather than the file system: symbolic links, submodule gitlinks,
// paths that differ only by case and names Windows refuses are committed the same way on every
// platform, without creating them on disk (S02). Everything lives under os.tmpdir().
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AskfolioConfig,
  type AskfolioConfigInput,
  AskfolioConfigSchema,
  type LockProject,
} from "@askfolio/shared";
import type { GitOptions } from "../../src/git.js";
import { UNBUILT_HASH } from "../../src/lock-file.js";
import { Output } from "../../src/output.js";
import { type WorkspacePaths, workspacePaths } from "../../src/workspace.js";
import { git, tempDir, testEnv } from "../helpers.js";

/** Git with a fixed identity and NTFS path protection off, so any tree can be committed. */
async function plumbing(cwd: string, args: string[], input?: Buffer): Promise<string> {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.protectNTFS=false",
      ...args,
    ],
    {
      cwd,
      env: await testEnv(),
      encoding: "utf8",
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    },
  ).trim();
}

export class FixtureRepo {
  readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  static async create(): Promise<FixtureRepo> {
    const path = await tempDir("askfolio-filter-repo-");
    await git(path, "init", "-q", "-b", "main");
    return new FixtureRepo(path);
  }

  /** Stores `content` as a blob; returns its id. */
  async blob(content: string | Buffer): Promise<string> {
    const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    return plumbing(this.path, ["hash-object", "-w", "--no-filters", "--stdin"], data);
  }

  async entry(mode: string, oid: string, path: string): Promise<void> {
    await plumbing(this.path, ["update-index", "--add", "--cacheinfo", `${mode},${oid},${path}`]);
  }

  async file(path: string, content: string | Buffer): Promise<void> {
    await this.entry("100644", await this.blob(content), path);
  }

  async symlink(path: string, target: string): Promise<void> {
    await this.entry("120000", await this.blob(target), path);
  }

  async gitlink(path: string, commit: string): Promise<void> {
    await this.entry("160000", commit, path);
  }

  /**
   * Commits `files` (POSIX path → content) as a tree built with `git mktree`, bypassing the
   * index: git for Windows refuses some names in the index (`x:y.txt`) even with
   * `core.protectNTFS=false`. Returns the commit hash, also set as `main`.
   */
  async commitTree(files: Record<string, string>): Promise<string> {
    const build = async (entries: [string[], string][]): Promise<string> => {
      const lines: string[] = [];
      const dirs = new Map<string, [string[], string][]>();
      for (const [segments, content] of entries) {
        const [head, ...rest] = segments;
        if (head === undefined) continue;
        if (rest.length === 0) lines.push(`100644 blob ${await this.blob(content)}\t${head}`);
        else dirs.set(head, [...(dirs.get(head) ?? []), [rest, content]]);
      }
      for (const [name, children] of dirs)
        lines.push(`040000 tree ${await build(children)}\t${name}`);
      return plumbing(this.path, ["mktree"], Buffer.from(`${lines.join("\n")}\n`));
    };
    const tree = await build(
      Object.entries(files).map(([path, content]) => [path.split("/"), content]),
    );
    const commit = await plumbing(this.path, ["commit-tree", tree, "-m", "tree"]);
    await plumbing(this.path, ["update-ref", "refs/heads/main", commit]);
    return commit;
  }

  /** Commits the index; returns the commit hash. */
  async commit(message = "fixture"): Promise<string> {
    await plumbing(this.path, ["commit", "-q", "--allow-empty", "-m", message]);
    return plumbing(this.path, ["rev-parse", "HEAD"]);
  }

  /** Writes a file in the work tree only (an uncommitted change). */
  async uncommitted(path: string, content: string): Promise<void> {
    await mkdir(dirname(join(this.path, path)), { recursive: true });
    await writeFile(join(this.path, path), content);
  }
}

export type Captured = { readonly output: Output; readonly stderr: () => string };

export function capture(verbose = false): Captured {
  let stderr = "";
  const output = new Output({
    json: false,
    verbose,
    stdout: { write() {} },
    stderr: {
      write(chunk: string) {
        stderr += chunk;
      },
    },
  });
  return { output, stderr: () => stderr };
}

export async function gitOptions(output: Output): Promise<GitOptions> {
  return { env: await testEnv(), output };
}

/** A workspace directory (no `askfolio.yaml` needed by the files stage) and its paths. */
export async function filterWorkspace(): Promise<WorkspacePaths> {
  return workspacePaths(await tempDir("askfolio-filter-ws-"));
}

/** A parsed configuration with one project `demo` from `source`. */
export function configWith(
  source: string,
  project: Partial<AskfolioConfigInput["projects"][number]> = {},
  defaults: AskfolioConfigInput["defaults"] = {},
): AskfolioConfig {
  return AskfolioConfigSchema.parse({
    version: 1,
    owner: { name: "Test Owner", emails: [] },
    defaults,
    projects: [{ id: "demo", title: "Demo", source, tier: "public", ...project }],
  });
}

/** A lock entry pinning `commit` of a local repository or a remote URL. */
export function lockFor(
  source: { kind: "local"; path: string } | { kind: "git"; url: string },
  commit: string,
  tier: LockProject["tier"] = "public",
): LockProject {
  return {
    ref: "main",
    commit,
    committedAt: "2026-10-01T00:00:00Z",
    source: { ...source, resolvedRef: "refs/heads/main" },
    pinnedAt: "2026-10-01T00:00:00Z",
    tier,
    filesKey: UNBUILT_HASH,
    filesHash: null,
    cardKey: UNBUILT_HASH,
    cardPromptVersion: `card-${tier}@2`,
    cardModel: "unbuilt",
    cardSource: "none",
    cardPending: false,
    dirHash: null,
    builtAt: null,
  };
}
