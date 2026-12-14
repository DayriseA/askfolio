// Test helpers: temporary directories under os.tmpdir(), fixture git repositories built with the
// real `git` (init, commits, branches, tags), and an in-process CLI run with captured streams.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll } from "vitest";
import type { CliContext } from "../src/environment.js";
import { type RunServices, run } from "../src/main.js";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** A new empty directory, removed when the test file ends. */
export async function tempDir(prefix = "askfolio-cli-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

let isolatedEnv: Record<string, string> | undefined;

/**
 * The environment of git and of the CLI under test: this process's environment without any
 * `ASKFOLIO_*` variable, with the owner's global and system git configuration ignored.
 */
export async function testEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  if (isolatedEnv === undefined) {
    const dir = await mkdtemp(join(tmpdir(), "askfolio-gitconfig-"));
    const global = join(dir, "gitconfig");
    await writeFile(global, "");
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && !name.startsWith("ASKFOLIO_") && !name.startsWith("GIT_")) {
        env[name] = value;
      }
    }
    isolatedEnv = { ...env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1" };
  }
  return { ...isolatedEnv, ...extra };
}

/**
 * Where and how `git` runs: `env` adds to the test environment (fixed commit dates, for example),
 * `config` adds `-c` settings, `input` is written to its standard input.
 */
export type GitRun = {
  readonly cwd: string;
  readonly env?: Record<string, string>;
  readonly config?: readonly string[];
  readonly input?: Buffer;
};

/**
 * Runs `git` synchronously in `at` (a directory, or a `GitRun`), with a fixed identity; returns
 * trimmed stdout.
 */
export async function git(at: string | GitRun, ...args: string[]): Promise<string> {
  const { cwd, env, config = [], input } = typeof at === "string" ? { cwd: at } : at;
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
      "tag.gpgsign=false",
      ...config.flatMap((setting) => ["-c", setting]),
      ...args,
    ],
    {
      cwd,
      env: await testEnv(env),
      encoding: "utf8",
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    },
  ).trim();
}

/** Writes `files` (paths with `/`, relative to `root`), creating their directories. */
export async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** A git work tree holding `files` in one commit on `main`; `env` as in `GitRun`. Returns its path. */
export async function repoWith(
  files: Record<string, string>,
  env?: Record<string, string>,
): Promise<string> {
  const repo = await tempDir("askfolio-repo-");
  await git({ cwd: repo, env }, "init", "-q", "-b", "main");
  await writeTree(repo, files);
  await git({ cwd: repo, env }, "add", ".");
  await git({ cwd: repo, env }, "commit", "-q", "-m", "init");
  return repo;
}

/** Commits `files` on top of `repo`; `env` as in `GitRun`. Returns the new commit. */
export async function commitFiles(
  repo: string,
  files: Record<string, string>,
  env?: Record<string, string>,
): Promise<string> {
  await writeTree(repo, files);
  await git({ cwd: repo, env }, "add", ".");
  await git({ cwd: repo, env }, "commit", "-q", "-m", "change");
  return git({ cwd: repo, env }, "rev-parse", "HEAD");
}

/** A git work tree with one commit on `main`; returns its path. */
export async function fixtureRepo(): Promise<string> {
  const repo = await tempDir("askfolio-repo-");
  await git(repo, "init", "-q", "-b", "main");
  await writeFile(join(repo, "README.md"), "# demo\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "init");
  return repo;
}

/** Adds a commit to `repo` on the current branch; returns its hash. */
export async function commit(repo: string, message: string): Promise<string> {
  await writeFile(join(repo, `${message.replace(/\W/g, "-")}.txt`), `${message}\n`);
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** `file://` URL of a local path, as git accepts it on every platform. */
export function fileUrl(path: string): string {
  return pathToFileURL(path).href;
}

export type CliRun = { code: number; stdout: string; stderr: string };

/** Runs the CLI in-process, with the injected `services` if any; `now` is a fixed time or a clock. */
export async function cli(
  argv: readonly string[],
  options: {
    cwd: string;
    env?: Record<string, string>;
    now?: Date | (() => Date);
    services?: RunServices;
  },
): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const { now } = options;
  const context: CliContext = {
    env: options.env ?? (await testEnv()),
    cwd: options.cwd,
    stdout: {
      write: (chunk: string) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk: string) => {
        stderr += chunk;
      },
    },
    now: typeof now === "function" ? now : () => now ?? new Date(),
  };
  const code = await run(argv, context, options.services);
  return { code, stdout, stderr };
}

/** An initialised workspace; returns its path. */
export async function workspace(): Promise<string> {
  const ws = await tempDir("askfolio-ws-");
  const result = await cli(
    ["init", "--owner-name", "Test Owner", "--owner-email", "owner@example.com"],
    {
      cwd: ws,
    },
  );
  if (result.code !== 0) throw new Error(`init failed: ${result.stderr}`);
  return ws;
}
