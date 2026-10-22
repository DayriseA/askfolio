// Test helpers: temporary directories under os.tmpdir(), fixture git repositories built with the
// real `git` (init, commits, branches, tags), and an in-process CLI run with captured streams.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Runs `git` synchronously in `cwd`, with a fixed identity; returns trimmed stdout. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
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
      ...args,
    ],
    { cwd, env: await testEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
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

/** Runs the CLI in-process, with the injected `services` if any. */
export async function cli(
  argv: string[],
  options: { cwd: string; env?: Record<string, string>; now?: Date; services?: RunServices },
): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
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
    now: () => options.now ?? new Date(),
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
