// The git layer (docs/04-snapshot-and-manifest.md §4.1, docs/07-maintainer-cli.md §1.3, §2.2,
// §2.3). `git` is resolved through PATH and spawned with an argument array, never through a shell,
// with the owner's environment plus `GIT_TERMINAL_PROMPT=0`, so a missing credential fails instead
// of waiting for input. The CLI stores and passes no credential: the owner's credential helper or
// ssh agent applies as is.
//
// Ref resolution: a full commit hash is used as it is; a name is looked up as `refs/heads/<ref>`
// then `refs/tags/<ref>` (tags peeled to their commit); a name present as both is `ref_not_found`
// unless written `heads/<ref>` or `tags/<ref>`. Remote sources use `git ls-remote`, then a shallow
// fetch of the pinned commit into the bare cache `.askfolio/cache/<id>.git` to read its committer
// date; local sources use `git -C <path> rev-parse --verify <ref>^{commit}`.
import type { ChildProcessByStdio } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Readable } from "node:stream";
import type { EnvInput } from "@askfolio/shared";
import { COMMIT_HASH_PATTERN } from "@askfolio/shared";
import { CliError } from "./errors.js";
import type { Output } from "./output.js";

export type GitResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

export type GitOptions = { readonly env: EnvInput; readonly output: Output };

/**
 * Spawns `git <args>` with the owner's environment, `GIT_TERMINAL_PROMPT=0` and `extraEnv`; the
 * caller reads its output streams. Used directly for output streamed elsewhere (`git archive`).
 */
export function spawnGit(
  args: readonly string[],
  options: GitOptions,
  extraEnv: Readonly<Record<string, string>> = {},
): ChildProcessByStdio<null, Readable, Readable> {
  options.output.debug(`git ${args.join(" ")}`);
  return spawn("git", args, {
    env: { ...options.env, ...extraEnv, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

/** The error of a failed spawn: a missing `git` is `source_unreachable`. */
export function spawnError(error: NodeJS.ErrnoException): Error {
  return error.code === "ENOENT"
    ? new CliError("source_unreachable", "git not found on PATH; install git 2.30 or later")
    : error;
}

/** Runs `git <args>` and collects its output. A missing `git` is `source_unreachable`. */
export function runGit(args: readonly string[], options: GitOptions): Promise<GitResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawnGit(args, options);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => reject(spawnError(error)));
    child.on("close", (code) => {
      const result = {
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
      options.output.debug(
        `git ${args[0] === "-C" ? args[2] : args[0]}: exit ${result.code} in ${Date.now() - started} ms`,
      );
      resolve(result);
    });
  });
}

/** The last non-empty line of git's stderr, for error messages. */
export function gitReason(result: GitResult): string {
  const lines = result.stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.at(-1) ?? `git exited with code ${result.code}`;
}

/**
 * `true` when `path` is the top level of a git work tree (not a bare repository, not a
 * subdirectory of a work tree, not a `.git` directory).
 */
export async function isGitWorkTree(path: string, options: GitOptions): Promise<boolean> {
  if (!existsSync(path)) return false;
  const result = await runGit(
    ["-C", path, "rev-parse", "--is-inside-work-tree", "--show-prefix"],
    options,
  );
  if (result.code !== 0) return false;
  const [inside, prefix] = result.stdout.split(/\r?\n/);
  return inside === "true" && prefix === "";
}

/** Where a ref is resolved. `display` is the source as the owner wrote it, for messages. */
export type ResolveTarget =
  | { readonly kind: "git"; readonly url: string; readonly cache: string }
  | { readonly kind: "local"; readonly path: string; readonly display: string };

export type ResolvedRef = {
  /** Full commit hash, lowercase. */
  readonly commit: string;
  /** Committer date, UTC ISO 8601 with a `Z` suffix. */
  readonly committedAt: string;
  /** `refs/heads/<name>`, `refs/tags/<name>`, another full ref name, or the commit hash. */
  readonly resolvedRef: string;
};

type RefName =
  | { readonly kind: "hash"; readonly hash: string }
  | {
      readonly kind: "names";
      readonly candidates: readonly string[];
      /** `false` when the owner wrote `heads/…`, `tags/…` or `refs/…`. */
      readonly bare: boolean;
    };

function refName(ref: string): RefName {
  const lower = ref.toLowerCase();
  if (COMMIT_HASH_PATTERN.test(lower)) return { kind: "hash", hash: lower };
  if (ref.startsWith("refs/")) return { kind: "names", candidates: [ref], bare: false };
  if (ref.startsWith("heads/")) {
    return { kind: "names", candidates: [`refs/${ref}`], bare: false };
  }
  if (ref.startsWith("tags/")) return { kind: "names", candidates: [`refs/${ref}`], bare: false };
  return { kind: "names", candidates: [`refs/heads/${ref}`, `refs/tags/${ref}`], bare: true };
}

const quoted = (value: string) => JSON.stringify(value);

function describe(target: ResolveTarget): string {
  return target.kind === "git" ? target.url : `local source ${quoted(target.display)}`;
}

function notFound(ref: string, target: ResolveTarget): CliError {
  return new CliError("ref_not_found", `ref ${quoted(ref)} not found in ${describe(target)}`);
}

function ambiguous(ref: string, target: ResolveTarget): CliError {
  return new CliError(
    "ref_not_found",
    `ref ${quoted(ref)} names both a branch and a tag in ${describe(target)}; set ref to heads/${ref} or tags/${ref}`,
  );
}

function committedAtOf(stdout: string): string {
  const seconds = Number.parseInt(stdout.trim(), 10);
  if (!Number.isFinite(seconds)) throw new Error(`unexpected committer date: ${stdout.trim()}`);
  return new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Resolves `ref` in `target` to a commit (docs/04 §4.1). */
export async function resolveRef(
  target: ResolveTarget,
  ref: string,
  options: GitOptions,
): Promise<ResolvedRef> {
  return target.kind === "git"
    ? resolveRemote(target, ref, options)
    : resolveLocal(target, ref, options);
}

async function resolveLocal(
  target: Extract<ResolveTarget, { kind: "local" }>,
  ref: string,
  options: GitOptions,
): Promise<ResolvedRef> {
  const verify = async (rev: string): Promise<string | null> => {
    const result = await runGit(
      ["-C", target.path, "rev-parse", "--verify", "--quiet", `${rev}^{commit}`],
      options,
    );
    return result.code === 0 ? result.stdout.trim().toLowerCase() : null;
  };
  const committedAt = async (commit: string): Promise<string> => {
    const result = await runGit(["-C", target.path, "show", "-s", "--format=%ct", commit], options);
    if (result.code !== 0) {
      throw new CliError("source_unreachable", `${describe(target)}: ${gitReason(result)}`);
    }
    return committedAtOf(result.stdout);
  };

  const name = refName(ref);
  if (name.kind === "hash") {
    const commit = await verify(name.hash);
    if (commit === null) throw notFound(ref, target);
    return { commit, committedAt: await committedAt(commit), resolvedRef: commit };
  }
  const found: { ref: string; commit: string }[] = [];
  for (const candidate of name.candidates) {
    const commit = await verify(candidate);
    if (commit !== null) found.push({ ref: candidate, commit });
  }
  if (found.length > 1) throw ambiguous(ref, target);
  const [match] = found;
  if (match !== undefined) {
    return {
      commit: match.commit,
      committedAt: await committedAt(match.commit),
      resolvedRef: match.ref,
    };
  }
  // A local repository may also be pinned to any other revision git resolves (`origin/main`).
  if (name.bare && !ref.startsWith("-")) {
    const commit = await verify(ref);
    if (commit !== null) {
      const full = await runGit(
        ["-C", target.path, "rev-parse", "--symbolic-full-name", ref],
        options,
      );
      const resolvedRef = full.code === 0 && full.stdout.trim() !== "" ? full.stdout.trim() : ref;
      return { commit, committedAt: await committedAt(commit), resolvedRef };
    }
  }
  throw notFound(ref, target);
}

/** The refs a remote advertises: ref name → object hash (`<tag>^{}` entries hold peeled tags). */
async function listRemote(
  target: Extract<ResolveTarget, { kind: "git" }>,
  options: GitOptions,
): Promise<Map<string, string>> {
  const result = await runGit(["ls-remote", target.url], options);
  if (result.code !== 0) {
    throw new CliError("source_unreachable", `cannot reach ${target.url}: ${gitReason(result)}`);
  }
  const refs = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const [hash, name] = line.split("\t");
    if (hash !== undefined && name !== undefined) refs.set(name, hash.toLowerCase());
  }
  return refs;
}

/** Creates the bare cache repository if needed and points its `origin` at the source URL. */
async function prepareCache(
  target: Extract<ResolveTarget, { kind: "git" }>,
  options: GitOptions,
): Promise<void> {
  if (!existsSync(target.cache)) {
    await mkdir(dirname(target.cache), { recursive: true });
    const init = await runGit(["init", "--bare", "--quiet", target.cache], options);
    if (init.code !== 0) throw new Error(`git init --bare failed: ${gitReason(init)}`);
  }
  const config = await runGit(
    ["-C", target.cache, "config", "remote.origin.url", target.url],
    options,
  );
  if (config.code !== 0) throw new Error(`git config failed: ${gitReason(config)}`);
}

/**
 * `git fetch --no-tags --depth 1 origin <commit>` into the bare cache (created if needed), then
 * `refs/askfolio/pin` pointed at the commit, so a later `git gc` in the cache does not prune it.
 */
async function fetchIntoCache(
  target: Extract<ResolveTarget, { kind: "git" }>,
  commit: string,
  options: GitOptions,
): Promise<GitResult> {
  await prepareCache(target, options);
  const fetch = await runGit(
    ["-C", target.cache, "fetch", "--quiet", "--no-tags", "--depth", "1", "origin", commit],
    options,
  );
  if (fetch.code === 0) {
    await runGit(["-C", target.cache, "update-ref", "refs/askfolio/pin", commit], options);
  }
  return fetch;
}

/** `true` when `repo` (a work tree or a bare repository) holds the commit `commit`. */
export async function hasCommit(
  repo: string,
  commit: string,
  options: GitOptions,
): Promise<boolean> {
  const result = await runGit(["-C", repo, "cat-file", "-e", `${commit}^{commit}`], options);
  return result.code === 0;
}

/**
 * Makes the pinned `commit` of a remote source available in its bare cache (docs/04 §4.1): a
 * shallow fetch, skipped when the cache already holds the commit. Fails with `source_unreachable`.
 */
export async function fetchPinnedCommit(
  target: Extract<ResolveTarget, { kind: "git" }>,
  commit: string,
  options: GitOptions,
): Promise<void> {
  if (existsSync(target.cache) && (await hasCommit(target.cache, commit, options))) {
    options.output.debug(`${commit} already in ${target.cache}`);
    await runGit(["-C", target.cache, "update-ref", "refs/askfolio/pin", commit], options);
    return;
  }
  const fetch = await fetchIntoCache(target, commit, options);
  if (fetch.code !== 0) {
    throw new CliError(
      "source_unreachable",
      `cannot fetch ${commit} from ${target.url}: ${gitReason(fetch)}`,
    );
  }
}

async function resolveRemote(
  target: Extract<ResolveTarget, { kind: "git" }>,
  ref: string,
  options: GitOptions,
): Promise<ResolvedRef> {
  const refs = await listRemote(target, options);
  const name = refName(ref);
  let commit: string;
  let resolvedRef: string;
  if (name.kind === "hash") {
    commit = name.hash;
    resolvedRef = name.hash;
  } else {
    const found: { ref: string; commit: string }[] = [];
    for (const candidate of name.candidates) {
      const hash = refs.get(`${candidate}^{}`) ?? refs.get(candidate);
      if (hash !== undefined) found.push({ ref: candidate, commit: hash });
    }
    if (found.length > 1) throw ambiguous(ref, target);
    const [match] = found;
    if (match === undefined) throw notFound(ref, target);
    commit = match.commit;
    resolvedRef = match.ref;
  }

  const fetch = await fetchIntoCache(target, commit, options);
  if (fetch.code !== 0) {
    if (name.kind === "hash") throw notFound(ref, target);
    throw new CliError(
      "source_unreachable",
      `cannot fetch ${commit} from ${target.url}: ${gitReason(fetch)}`,
    );
  }
  const show = await runGit(["-C", target.cache, "show", "-s", "--format=%ct", commit], options);
  if (show.code !== 0) {
    throw new CliError(
      "source_unreachable",
      `cannot read ${commit} from ${target.url}: ${gitReason(show)}`,
    );
  }
  return { commit, committedAt: committedAtOf(show.stdout), resolvedRef };
}

/**
 * Number of commits from `from` (excluded) to `to`, when `from` is an ancestor of `to`; `null`
 * when it is not (rewritten history) or the history is not available. For a remote source the
 * cache is deepened back to the committer date of `from` first.
 */
export async function countCommits(
  target: ResolveTarget,
  from: { commit: string; committedAt: string },
  to: string,
  options: GitOptions,
): Promise<number | null> {
  const repo = target.kind === "git" ? target.cache : target.path;
  if (target.kind === "git") {
    const present = await runGit(
      ["-C", repo, "cat-file", "-e", `${from.commit}^{commit}`],
      options,
    );
    if (present.code !== 0) return null;
    const deepen = await runGit(
      [
        "-C",
        repo,
        "fetch",
        "--quiet",
        "--no-tags",
        `--shallow-since=${from.committedAt}`,
        "origin",
        to,
      ],
      options,
    );
    if (deepen.code !== 0) {
      options.output.debug(`commit count unavailable: ${gitReason(deepen)}`);
      return null;
    }
  }
  const ancestor = await runGit(
    ["-C", repo, "merge-base", "--is-ancestor", from.commit, to],
    options,
  );
  if (ancestor.code !== 0) return null;
  const count = await runGit(["-C", repo, "rev-list", "--count", `${from.commit}..${to}`], options);
  if (count.code !== 0) return null;
  const value = Number.parseInt(count.stdout.trim(), 10);
  return Number.isInteger(value) ? value : null;
}
