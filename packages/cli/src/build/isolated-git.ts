// The git configuration the files stage reads content under (docs/04-snapshot-and-manifest.md
// §4.2 stage 1). `git archive` runs the conversions configured for a path, filter drivers
// (`filter.<x>.smudge`, git-crypt, LFS) included: the owner's configuration must never reach it,
// or an unlocked encrypted repository would be archived decrypted. So every command that reads
// content (`archive`, `ls-tree`, `cat-file`) runs:
//
// - in the bare cache `.askfolio/cache/<id>.git`, whose configuration the CLI writes and checks
//   against an allowlist (a cache holding anything else, or `objects/info/alternates`, is
//   rebuilt), with no `info/attributes`;
// - with an environment that drops every `GIT_*` variable of the owner, disables the system
//   configuration and attributes (`GIT_CONFIG_NOSYSTEM`, `GIT_ATTR_NOSYSTEM`), and points the
//   global configuration at an empty file and empty directories under `.askfolio/cache/.isolated/`:
//   `GIT_CONFIG_GLOBAL` (git 2.32 and later), and `HOME` and `XDG_CONFIG_HOME`, which also cover
//   git 2.30 and 2.31;
// - with `GIT_LFS_SKIP_SMUDGE=1`.
//
// No filter driver is then defined, so a `filter=` attribute of the tree is ignored. Only the
// fetch into the cache uses the owner's configuration (credential helper, ssh, `url.insteadOf`):
// a fetch transfers objects and converts no content.
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EnvInput } from "@askfolio/shared";
import { CliError } from "../errors.js";
import { type GitOptions, gitReason, runGit } from "../git.js";

/** Configuration keys a cache may hold (written by `git init --bare` and the CLI). */
const CACHE_KEYS =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|ignorecase|precomposeunicode|symlinks|logallrefupdates)|remote\.origin\.(?:url|fetch)|extensions\.[a-z0-9]+)$/;

export type IsolatedGit = {
  /** Git options for content reads: the controlled environment. */
  readonly options: GitOptions;
  /** An empty attributes file, passed as `core.attributesFile`. */
  readonly attributesFile: string;
};

/** Prepares `.askfolio/cache/.isolated/` (recreated empty) and the environment that uses it. */
export async function isolatedGit(cacheDir: string, owner: GitOptions): Promise<IsolatedGit> {
  const dir = join(cacheDir, ".isolated");
  await rm(dir, { recursive: true, force: true });
  const home = join(dir, "home");
  const xdg = join(dir, "xdg");
  await mkdir(home, { recursive: true });
  await mkdir(xdg, { recursive: true });
  const config = join(dir, "gitconfig");
  const attributesFile = join(dir, "attributes");
  await writeFile(config, "");
  await writeFile(attributesFile, "");
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(owner.env as EnvInput)) {
    const upper = name.toUpperCase();
    if (upper.startsWith("GIT_") || upper === "HOME" || upper === "XDG_CONFIG_HOME") continue;
    env[name] = value;
  }
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: xdg,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
  });
  return { options: { env, output: owner.output }, attributesFile };
}

/** The configuration keys of a cache, read from its own file only (no includes). */
async function cacheKeys(cache: string, git: IsolatedGit): Promise<string[] | null> {
  const result = await runGit(
    ["config", "--file", join(cache, "config"), "--name-only", "--list"],
    git.options,
  );
  if (result.code !== 0) return null;
  return result.stdout.split(/\r?\n/).filter((key) => key !== "");
}

function unexpected(keys: readonly string[] | null): string[] | null {
  if (keys === null) return ["(unreadable configuration)"];
  const extra = keys.filter((key) => !CACHE_KEYS.test(key.toLowerCase()));
  return extra.length === 0 ? null : extra;
}

/**
 * Before the fetch: a cache whose configuration holds keys outside the allowlist (created with
 * an owner template, edited by hand) is deleted; a missing cache is created under the controlled
 * environment. A cache with `objects/info/alternates` (objects borrowed from another repository)
 * is rebuilt too. `info/attributes` is removed.
 */
export async function prepareCleanCache(cache: string, git: IsolatedGit): Promise<void> {
  const exists = await runGit(["-C", cache, "rev-parse", "--is-bare-repository"], git.options);
  if (exists.code === 0) {
    const extra = unexpected(await cacheKeys(cache, git));
    const reasons = [
      extra === null ? null : `unexpected configuration ${extra.join(", ")}`,
      exists.stdout.trim() === "true" ? null : "not a bare repository",
      hasAlternates(cache) ? "it borrows objects (objects/info/alternates)" : null,
    ].filter((reason) => reason !== null);
    if (reasons.length > 0) {
      git.options.output.debug(`rebuilding ${cache}: ${reasons.join("; ")}`);
      await rm(cache, { recursive: true, force: true });
    }
  } else {
    await rm(cache, { recursive: true, force: true });
  }
  const init = await runGit(["init", "--bare", "--quiet", cache], git.options);
  if (init.code !== 0) throw new Error(`git init --bare failed: ${gitReason(init)}`);
  await rm(join(cache, "info", "attributes"), { force: true });
}

/** `true` when the cache borrows objects from another repository. */
function hasAlternates(cache: string): boolean {
  return existsSync(join(cache, "objects", "info", "alternates"));
}

/**
 * After the fetch, before any content read: the cache holds only the allowed configuration and
 * no `objects/info/alternates`.
 */
export async function checkCleanCache(cache: string, git: IsolatedGit): Promise<void> {
  await rm(join(cache, "info", "attributes"), { force: true });
  const keys = unexpected(await cacheKeys(cache, git));
  const extra = hasAlternates(cache) ? [...(keys ?? []), "objects/info/alternates"] : keys;
  if (extra !== null) {
    throw new CliError(
      "internal_error",
      `${cache} holds configuration the files stage does not allow (${extra.join(", ")}); delete it and run the build again`,
    );
  }
}
