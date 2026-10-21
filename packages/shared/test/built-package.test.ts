// Tests of what the build emits: the built root entry (task 04 criterion 8) and the fixture
// script, which imports the built `@askfolio/shared/node` (criterion 9). `dist/` is built on
// demand first, so these tests run, and never skip, on a fresh checkout.
import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type ResolvedManifest, snapshotVersionOf } from "../src/index.js";
import { validateSnapshot } from "../src/node/index.js";
import { ensureDistBuilt, importGraph } from "./dist.js";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const script = join(repo, "scripts/dev/make-fixture-snapshot.mjs");

const roots: string[] = [];

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (entry.isFile()) await chmod(path, 0o644);
  }
}

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-built-"));
  roots.push(root);
  return root;
}

beforeAll(() => ensureDistBuilt(), 120_000);

afterAll(async () => {
  for (const root of roots) {
    await makeWritable(root).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("the built root entry imports no node: module (dist/index.js and its imports)", () => {
  const graph = importGraph(new URL("../dist/index.js", import.meta.url));
  expect(graph.size).toBeGreaterThan(10);
  for (const [module, specifiers] of graph) {
    expect(module).not.toMatch(/\/dist\/node\//);
    for (const specifier of specifiers) {
      expect(specifier === "zod" || specifier.startsWith("./"), `${module}: ${specifier}`).toBe(
        true,
      );
    }
  }
});

describe("scripts/dev/make-fixture-snapshot.mjs", () => {
  test("writes a snapshot that validates and prints its version", async () => {
    const dir = await tempDir();
    const { stdout } = await run(process.execPath, [script, dir, "--with-private", "--read-only"], {
      cwd: repo,
    });
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([]);
    const manifest = (result as { manifest: ResolvedManifest }).manifest;
    expect(stdout).toBe(`${snapshotVersionOf(manifest.builtAt)}\n`);
    expect(manifest.projects.map((p) => p.id)).toEqual([
      "demo-public",
      "demo-private",
      "demo-summary",
    ]);
    expect((await lstat(join(dir, "index.md"))).mode & 0o777).toBe(0o444);
    expect((await lstat(join(dir, "projects"))).mode & 0o777).toBe(0o555);
  });

  test("--built-at sets the version; a bad time or a non-empty directory exits 1", async () => {
    const dir = await tempDir();
    const { stdout } = await run(process.execPath, [
      script,
      dir,
      "--built-at",
      "2026-12-24T18:00:00Z",
    ]);
    expect(stdout).toBe("20261224T180000Z\n");
    await expect(run(process.execPath, [script, dir])).rejects.toMatchObject({ code: 1 });
    await expect(
      run(process.execPath, [script, await tempDir(), "--built-at", "tomorrow"]),
    ).rejects.toMatchObject({ code: 1 });
  });
});
