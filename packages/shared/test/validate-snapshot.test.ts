import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
import {
  type ResolvedManifest,
  SUPPORTED_FORMAT_VERSIONS,
  snapshotVersionOf,
} from "../src/index.js";
import {
  FIXTURE_BUILT_AT,
  type FixtureProject,
  fixtureProjects,
  type SnapshotValidation,
  treeHash,
  validateSnapshot,
  writeFixtureSnapshot,
} from "../src/node/index.js";
import { readDoc, section } from "./docs.js";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) {
    await makeWritable(root).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (entry.isFile()) await chmod(path, 0o644);
  }
}

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-snapshot-"));
  roots.push(root);
  return root;
}

async function fixture(projects: FixtureProject[] = fixtureProjects({ withPrivate: true })) {
  const dir = join(await tempDir(), "snapshot");
  await writeFixtureSnapshot(dir, { projects });
  return dir;
}

function rulesOf(result: SnapshotValidation): number[] {
  return result.ok ? [] : [...new Set(result.violations.map((v) => v.rule))];
}

// biome-ignore lint/suspicious/noExplicitAny: the tests mutate arbitrary fields of parsed JSON.
type Loose = Record<string, any>;

async function editJson(path: string, edit: (value: Loose) => void): Promise<void> {
  const value = JSON.parse(await readFile(path, "utf8")) as Loose;
  edit(value);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Recomputes the dirHash of a project after a mutation, so only the rule under test fails. */
async function rehash(dir: string, id: string): Promise<void> {
  const dirHash = await treeHash(join(dir, "projects", id));
  await editJson(join(dir, "manifest.json"), (manifest) => {
    const project = manifest.projects.find((p: { id: string }) => p.id === id);
    project.dirHash = dirHash;
  });
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("writeFixtureSnapshot and validateSnapshot", () => {
  test.each([
    ["public, private and summary-only", fixtureProjects({ withPrivate: true })],
    ["public and summary-only", fixtureProjects()],
    ["public only", fixtureProjects().filter((p) => p.tier === "public")],
    ["summary-only only", fixtureProjects().filter((p) => p.tier === "summary-only")],
    ["no project", []],
  ])("a fixture with %s validates", async (_, projects) => {
    const dir = await fixture(projects);
    const result = await validateSnapshot(dir, {
      supportedFormatVersions: SUPPORTED_FORMAT_VERSIONS,
    });
    expect(result.ok ? [] : result.violations).toEqual([]);
    expect(result.ok && result.manifest.projects.map((p) => p.id)).toEqual(
      projects.map((p) => p.id),
    );
  });

  test("the layout of docs/02 §5.2: summary-only has no files/", async () => {
    const dir = await fixture();
    expect((await readdir(dir)).sort()).toEqual([
      "index.md",
      "manifest.json",
      "profile",
      "projects",
    ]);
    expect(await readdir(join(dir, "profile"))).toEqual(["PROFILE.md"]);
    expect((await readdir(join(dir, "projects"))).sort()).toEqual([
      "demo-private",
      "demo-public",
      "demo-summary",
    ]);
    expect((await readdir(join(dir, "projects/demo-public"))).sort()).toEqual([
      "CARD.md",
      "files",
      "meta.json",
    ]);
    expect((await readdir(join(dir, "projects/demo-summary"))).sort()).toEqual([
      "CARD.md",
      "meta.json",
    ]);
    const meta = JSON.parse(await readFile(join(dir, "projects/demo-summary/meta.json"), "utf8"));
    expect(meta.stats.fileCount).toBeGreaterThan(0); // measured on the filtered set, not shipped
  });

  test("returns the version of its builtAt; refuses a non-empty directory", async () => {
    const dir = join(await tempDir(), "s");
    const builtAt = "2026-11-02T08:30:15Z";
    const result = await writeFixtureSnapshot(dir, { projects: fixtureProjects(), builtAt });
    expect(result.version).toBe("20261102T083015Z");
    expect(result.version).toBe(snapshotVersionOf(result.manifest.builtAt));
    await expect(writeFixtureSnapshot(dir, { projects: fixtureProjects() })).rejects.toThrow(
      /not empty/,
    );
    const defaultDir = join(await tempDir(), "d");
    const defaults = await writeFixtureSnapshot(defaultDir, { projects: [] });
    expect(defaults.manifest.builtAt).toBe(FIXTURE_BUILT_AT);
  });

  test("index.md follows the line format of docs/04 §7", async () => {
    const dir = await fixture();
    const lines = (await readFile(join(dir, "index.md"), "utf8")).split("\n");
    expect(lines[0]).toBe("# Projects of Jane Doe");
    const projectLines = lines.filter((line) => line.startsWith("- "));
    expect(projectLines).toHaveLength(3);
    for (const line of projectLines) {
      expect(line).toMatch(
        /^- \*\*[^*]+\*\* \(`project:[a-z0-9-]+`, (public|private|summary-only)\)\. .+ Stack: .+\. Card: `projects\/[a-z0-9-]+\/CARD\.md`$/,
      );
    }
  });

  test("CARD.md follows the structure of docs/04 §6.4", async () => {
    const dir = await fixture();
    const headings = section(readDoc("04-snapshot-and-manifest.md"), "### 6.4")
      .match(/`[A-Z][a-z]+(?: [a-z]+)*`/g)
      ?.map((h) => h.slice(1, -1))
      .filter((h) => h !== "Modules");
    for (const id of ["demo-public", "demo-private", "demo-summary"]) {
      const card = await readFile(join(dir, "projects", id, "CARD.md"), "utf8");
      const h2 = card
        .split("\n")
        .filter((line) => line.startsWith("## "))
        .map((line) => line.slice(3));
      expect(h2).toEqual(headings);
      expect(card.split("\n")[2]).toMatch(
        /^> Card generated with the [a-z-]+ prompt `card-[a-z-]+@1` and reviewed by the owner\. Tier: [a-z-]+\.$/,
      );
      expect(card.includes("### Modules")).toBe(id === "demo-summary");
    }
  });
});

describe("each rule of docs/04 §3.3 rejects its mutation", () => {
  const cases: [number, string, (dir: string) => Promise<void>][] = [
    [1, "manifest.json missing", (dir) => rm(join(dir, "manifest.json"))],
    [1, "manifest.json unparsable", (dir) => writeFile(join(dir, "manifest.json"), "{")],
    [
      1,
      "unsupported formatVersion",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.formatVersion = 2)),
    ],
    [
      1,
      "manifest failing the schema",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.owner = {})),
    ],
    [2, "an extra top-level entry", (dir) => writeFile(join(dir, "notes.txt"), "x")],
    [2, "an extra top-level directory", (dir) => mkdir(join(dir, ".git"))],
    [2, "profile/ with another file", (dir) => writeFile(join(dir, "profile/photo.md"), "x")],
    [
      2,
      "a project directory with another entry (S58)",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/notes.md"), "x");
        await rehash(dir, "demo-public");
      },
    ],
    [
      3,
      "a wrong index.md hash",
      (dir) => writeFile(join(dir, "index.md"), "# Projects of someone else\n"),
    ],
    [3, "PROFILE.md missing", (dir) => rm(join(dir, "profile/PROFILE.md"))],
    [3, "index.md missing", (dir) => rm(join(dir, "index.md"))],
    [4, "an unlisted project directory", (dir) => mkdir(join(dir, "projects/ghost"))],
    [
      4,
      "a listed project without a directory",
      (dir) => rm(join(dir, "projects/demo-private"), { recursive: true }),
    ],
    [
      5,
      "an empty CARD.md",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/CARD.md"), "");
        await rehash(dir, "demo-public");
      },
    ],
    [
      5,
      "meta.json tier disagreeing with the manifest",
      async (dir) => {
        await editJson(join(dir, "projects/demo-private/meta.json"), (meta) => {
          meta.tier = "public";
        });
        await rehash(dir, "demo-private");
      },
    ],
    [
      5,
      "meta.json missing",
      async (dir) => {
        await rm(join(dir, "projects/demo-public/meta.json"));
        await rehash(dir, "demo-public");
      },
    ],
    [
      6,
      "files/ in a summary-only project",
      async (dir) => {
        await mkdir(join(dir, "projects/demo-summary/files"));
        await rehash(dir, "demo-summary");
      },
    ],
    [
      6,
      "files/ missing in a public project",
      async (dir) => {
        await rm(join(dir, "projects/demo-public/files"), { recursive: true });
        await rehash(dir, "demo-public");
      },
    ],
    [
      7,
      "a wrong dirHash",
      (dir) =>
        editJson(join(dir, "manifest.json"), (m) => (m.projects[0].dirHash = "0".repeat(64))),
    ],
    [
      7,
      "a file changed after the build",
      (dir) => writeFile(join(dir, "projects/demo-public/files/README.md"), "edited\n"),
    ],
    [
      9,
      "an oversize file",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.limits.maxFileBytes = 100)),
    ],
    [
      9,
      "too many files in a project",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.limits.maxProjectFiles = 2)),
    ],
    [
      9,
      "too many bytes in a project",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.limits.maxProjectBytes = 10)),
    ],
    [
      10,
      "a segment with a backslash",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/src\\evil.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "two paths differing only by case",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/readme.md"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "a segment with a control character",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/a\u0007.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "a path longer than 1024 bytes",
      async (dir) => {
        const deep = join(dir, "projects/demo-public/files", ...Array(5).fill("d".repeat(200)));
        await mkdir(deep, { recursive: true });
        await writeFile(join(deep, "x.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
  ];

  test.each(cases)("rule %i: %s", async (rule, _, mutate) => {
    const dir = await fixture();
    await mutate(dir);
    const result = await validateSnapshot(dir);
    expect(result.ok).toBe(false);
    expect(rulesOf(result)).toEqual([rule]);
  });

  test("rule 7 alone for a wrong dirHash, with the project path", async () => {
    const dir = await fixture();
    await editJson(join(dir, "manifest.json"), (m) => (m.projects[0].dirHash = "0".repeat(64)));
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 7,
        path: "projects/demo-public",
        message: "recomputed tree hash differs from manifest.json dirHash",
      },
    ]);
  });

  test("rule 1: a formatVersion outside the supported set", async () => {
    const dir = await fixture();
    const result = await validateSnapshot(dir, { supportedFormatVersions: [2] });
    expect(result.ok ? [] : result.violations).toEqual([
      { rule: 1, path: "manifest.json", message: "unsupported formatVersion 1; supported: 2" },
    ]);
  });

  test("rule 5: meta.json title, commit and cardPromptVersion are compared too", async () => {
    const dir = await fixture();
    await editJson(join(dir, "projects/demo-public/meta.json"), (meta) => {
      meta.title = "Renamed";
      meta.commit = "f".repeat(40);
      meta.cardPromptVersion = "card-public@2";
    });
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    const messages = result.ok ? [] : result.violations.map((v) => `${v.rule} ${v.message}`);
    expect(messages).toHaveLength(3);
    expect(messages.every((m) => m.startsWith("5 "))).toBe(true);
  });

  test("rule 8: a symbolic link (skipped where the OS forbids creating one)", async (context) => {
    const dir = await fixture();
    try {
      await symlink("../README.md", join(dir, "projects/demo-public/files/src/link.md"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations.filter((v) => v.rule === 8)).toEqual([
      { rule: 8, path: "projects/demo-public/files/src/link.md", message: "symbolic link" },
    ]);
  });

  test("rule 8: a symbolic link to a directory is not entered", async (context) => {
    const dir = await fixture();
    try {
      await symlink("/etc", join(dir, "projects/demo-public/files/etc"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    const result = await validateSnapshot(dir);
    const paths = result.ok ? [] : result.violations.map((v) => v.path);
    expect(paths).toEqual(["projects/demo-public/files/etc"]);
  });

  test("rule 8: a socket (POSIX only)", async (context) => {
    if (process.platform === "win32") {
      console.warn("socket test skipped: no Unix domain socket files on Windows");
      context.skip();
    }
    const dir = await fixture();
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(join(dir, "projects/demo-public/files/sock"), resolve),
    );
    try {
      const result = await validateSnapshot(dir);
      expect(result.ok ? [] : result.violations.filter((v) => v.rule === 8)).toEqual([
        {
          rule: 8,
          path: "projects/demo-public/files/sock",
          message: "not a regular file or a directory",
        },
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("rule 10: a segment that is not valid UTF-8 (where the OS allows it)", async (context) => {
    const dir = await fixture();
    const name = Buffer.concat([
      Buffer.from(join(dir, "projects/demo-public/files/")),
      Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x73]),
    ]);
    try {
      await writeFile(name, "x\n");
    } catch (error) {
      console.warn(`invalid UTF-8 name test skipped: ${(error as Error).message}`);
      context.skip();
    }
    if (
      (await readdir(join(dir, "projects/demo-public/files"))).some((n) => n.includes("�")) ===
      false
    ) {
      console.warn("invalid UTF-8 name test skipped: the file system rewrote the name");
      context.skip();
    }
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 10,
        path: "projects/demo-public/files/f�.ts",
        message: "path segment is not valid UTF-8",
      },
    ]);
  });

  test("rule 10: a control character is shown escaped in the path", async () => {
    const dir = await fixture();
    await writeFile(join(dir, "projects/demo-public/files/a\u0007.ts"), "x\n");
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 10,
        path: "projects/demo-public/files/a\\u0007.ts",
        message: "path segment contains a control character",
      },
    ]);
  });

  test("a missing root is a rule 1 violation", async () => {
    const result = await validateSnapshot(join(await tempDir(), "absent"));
    expect(rulesOf(result)).toEqual([1]);
  });

  test("violations are sorted by rule, then path", async () => {
    const dir = await fixture();
    await writeFile(join(dir, "zz.txt"), "x");
    await writeFile(join(dir, "aa.txt"), "x");
    await writeFile(join(dir, "index.md"), "changed\n");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations.map((v) => [v.rule, v.path])).toEqual([
      [2, "aa.txt"],
      [2, "zz.txt"],
      [3, "index.md"],
    ]);
  });
});

describe("read-only snapshots (owner image: files 0444, directories 0555)", () => {
  async function makeReadOnly(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await makeReadOnly(path);
      else await chmod(path, 0o444);
    }
    await chmod(dir, 0o555);
  }

  async function state(dir: string): Promise<string[]> {
    const lines: string[] = [];
    const visit = async (path: string): Promise<void> => {
      const stats = await lstat(path);
      lines.push(`${path} ${stats.mode} ${stats.size} ${stats.mtimeMs} ${stats.ctimeMs}`);
      if (stats.isDirectory())
        for (const name of (await readdir(path)).sort()) await visit(join(path, name));
    };
    await visit(dir);
    return lines;
  }

  test("a read-only copy of a valid snapshot validates, and validation writes nothing", async () => {
    const source = await fixture();
    const copy = join(await tempDir(), "readonly");
    await cp(source, copy, { recursive: true });
    await makeReadOnly(copy);
    expect((await lstat(join(copy, "index.md"))).mode & 0o777).toBe(0o444);
    expect((await lstat(join(copy, "projects"))).mode & 0o777).toBe(0o555);
    const before = await state(copy);
    const result = await validateSnapshot(copy);
    expect(result.ok ? [] : result.violations).toEqual([]);
    expect(await state(copy)).toEqual(before);
  });
});

describe("scripts/dev/make-fixture-snapshot.mjs", () => {
  const repo = new URL("../../../", import.meta.url);
  const script = new URL("scripts/dev/make-fixture-snapshot.mjs", repo).pathname;
  const built = new URL("../dist/node/index.js", import.meta.url).pathname;
  const sources = new URL("../src/node/", import.meta.url);

  /** The script imports the built package: skip, with the reason, when dist is missing or stale. */
  function staleReason(): string | null {
    if (!existsSync(built)) return "dist/node/index.js missing (run pnpm build)";
    const builtAt = statSync(built).mtimeMs;
    for (const name of [
      "fixture.ts",
      "tree-hash.ts",
      "validate-snapshot.ts",
      "walk.ts",
      "index.ts",
    ]) {
      if (statSync(new URL(name, sources)).mtimeMs > builtAt)
        return `dist is older than src/node/${name} (run pnpm build)`;
    }
    for (const name of ["snapshot.ts", "versions.ts"]) {
      if (statSync(new URL(`../src/${name}`, import.meta.url)).mtimeMs > builtAt)
        return `dist is older than src/${name} (run pnpm build)`;
    }
    return null;
  }

  test("writes a snapshot that validates and prints its version", async (context) => {
    const reason = staleReason();
    if (reason !== null) {
      console.warn(`script test skipped: ${reason}`);
      context.skip();
    }
    const dir = await tempDir();
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [script, dir, "--with-private", "--read-only"],
      {
        cwd: new URL(".", repo).pathname,
      },
    );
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

  test("--built-at sets the version; a bad time or a non-empty directory exits 1", async (context) => {
    const reason = staleReason();
    if (reason !== null) {
      console.warn(`script test skipped: ${reason}`);
      context.skip();
    }
    const run = promisify(execFile);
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

test("the index hash in the manifest is the SHA-256 of index.md", async () => {
  const dir = await fixture();
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  expect(manifest.index.sha256).toBe(sha256(await readFile(join(dir, "index.md"), "utf8")));
});
