// The git layer (docs/04 §4.1): ref resolution in local work trees and in remote repositories
// (served through `file://` URLs), the branch/tag ambiguity rule, peeled tags, the shallow fetch
// into the cache, and commit counting.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CliError } from "../src/errors.js";
import { countCommits, isGitWorkTree, type ResolveTarget, resolveRef } from "../src/git.js";
import { Output } from "../src/output.js";
import { commit, fileUrl, fixtureRepo, git, tempDir, testEnv } from "./helpers.js";

const quiet = new Output({
  json: false,
  verbose: false,
  stdout: { write() {} },
  stderr: { write() {} },
});

async function options() {
  return { env: await testEnv(), output: quiet };
}

async function local(path: string): Promise<ResolveTarget> {
  return { kind: "local", path, display: path };
}

async function remote(path: string): Promise<ResolveTarget> {
  return {
    kind: "git",
    url: fileUrl(path),
    cache: join(await tempDir("askfolio-cache-"), "p.git"),
  };
}

async function failure(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CliError);
  return error as CliError;
}

/** A repository with a branch `main`, a branch `both`, an annotated tag `both`, a tag `v1`. */
async function richRepo() {
  const repo = await fixtureRepo();
  const first = await git(repo, "rev-parse", "HEAD");
  await git(repo, "tag", "-a", "v1", "-m", "v1");
  await git(repo, "branch", "both");
  const second = await commit(repo, "second");
  await git(repo, "tag", "-a", "both", "-m", "tag both");
  return { repo, first, second };
}

for (const kind of ["local", "remote"] as const) {
  describe(`resolveRef, ${kind} source`, () => {
    const target = (path: string) => (kind === "local" ? local(path) : remote(path));

    test("a branch resolves to its commit and refs/heads/<name>", async () => {
      const { repo, second } = await richRepo();
      const resolved = await resolveRef(await target(repo), "main", await options());
      expect(resolved.commit).toBe(second);
      expect(resolved.resolvedRef).toBe("refs/heads/main");
      expect(resolved.committedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      const date = await git(repo, "show", "-s", "--format=%ct", second);
      expect(Date.parse(resolved.committedAt) / 1000).toBe(Number(date));
    });

    test("an annotated tag is peeled to its commit", async () => {
      const { repo, first } = await richRepo();
      const resolved = await resolveRef(await target(repo), "v1", await options());
      expect(resolved).toMatchObject({ commit: first, resolvedRef: "refs/tags/v1" });
    });

    test("a name that is both a branch and a tag is ref_not_found; heads/ and tags/ resolve", async () => {
      const { repo, first, second } = await richRepo();
      const error = await failure(resolveRef(await target(repo), "both", await options()));
      expect(error.code).toBe("ref_not_found");
      expect(error.exitCode).toBe(4);
      expect(error.message).toContain("heads/both");
      expect(await resolveRef(await target(repo), "heads/both", await options())).toMatchObject({
        commit: first,
        resolvedRef: "refs/heads/both",
      });
      expect(await resolveRef(await target(repo), "tags/both", await options())).toMatchObject({
        commit: second,
        resolvedRef: "refs/tags/both",
      });
    });

    test("a full commit hash is used as it is", async () => {
      const { repo, first } = await richRepo();
      const resolved = await resolveRef(await target(repo), first.toUpperCase(), await options());
      expect(resolved).toMatchObject({ commit: first, resolvedRef: first });
    });

    test("an unknown ref is ref_not_found", async () => {
      const { repo } = await richRepo();
      const error = await failure(resolveRef(await target(repo), "nope", await options()));
      expect(error.code).toBe("ref_not_found");
      const hash = await failure(resolveRef(await target(repo), "f".repeat(40), await options()));
      expect(hash.code).toBe("ref_not_found");
    });
  });
}

describe("remote sources", () => {
  test("an unreachable repository is source_unreachable (exit 4)", async () => {
    const missing = join(await tempDir(), "missing.git");
    const error = await failure(resolveRef(await remote(missing), "main", await options()));
    expect(error.code).toBe("source_unreachable");
    expect(error.exitCode).toBe(4);
  });

  test("the pinned commit is fetched shallow into the bare cache", async () => {
    const { repo, second } = await richRepo();
    const target = await remote(repo);
    if (target.kind !== "git") throw new Error("unreachable");
    await resolveRef(target, "main", await options());
    expect(await git(target.cache, "rev-parse", "--is-bare-repository")).toBe("true");
    expect(await git(target.cache, "rev-parse", "refs/askfolio/pin")).toBe(second);
    expect(await git(target.cache, "rev-parse", "--is-shallow-repository")).toBe("true");
  });

  test("countCommits deepens the cache to count the commits between two pins", async () => {
    const { repo } = await richRepo();
    const target = await remote(repo);
    const from = await resolveRef(target, "main", await options());
    await commit(repo, "third");
    await commit(repo, "fourth");
    const to = await resolveRef(target, "main", await options());
    expect(await countCommits(target, from, to.commit, await options())).toBe(2);
  });
});

describe("local sources", () => {
  test("only the top level of a work tree is accepted", async () => {
    const repo = await fixtureRepo();
    expect(await isGitWorkTree(repo, await options())).toBe(true);
    const sub = join(repo, "sub");
    await mkdir(sub);
    expect(await isGitWorkTree(sub, await options())).toBe(false);
    expect(await isGitWorkTree(join(repo, ".git"), await options())).toBe(false);
    expect(await isGitWorkTree(await tempDir(), await options())).toBe(false);
    expect(await isGitWorkTree(join(repo, "missing"), await options())).toBe(false);
  });

  test("countCommits counts ancestors only", async () => {
    const repo = await fixtureRepo();
    const target = await local(repo);
    const from = await resolveRef(target, "main", await options());
    await commit(repo, "a");
    await commit(repo, "b");
    await commit(repo, "c");
    const to = await resolveRef(target, "main", await options());
    expect(await countCommits(target, from, to.commit, await options())).toBe(3);
    await git(repo, "checkout", "-q", "--orphan", "other");
    const orphan = await commit(repo, "orphan");
    expect(await countCommits(target, from, orphan, await options())).toBeNull();
  });

  test("uncommitted changes are ignored", async () => {
    const repo = await fixtureRepo();
    const head = await git(repo, "rev-parse", "HEAD");
    await writeFile(join(repo, "README.md"), "changed\n");
    expect((await resolveRef(await local(repo), "main", await options())).commit).toBe(head);
  });
});
