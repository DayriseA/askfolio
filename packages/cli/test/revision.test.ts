// The CLI revision (docs/07 §2.6 step 1, task 37): `scripts/embed-revision.mjs` records it at
// build time, `REVISION` first, else git, else `unknown`; `readRevision` reads it back, and a
// missing or unreadable file is `unknown`, which `push` treats as a missing revision. Git counts
// only when the top of its work tree is the workspace root. The build's first step, which deletes
// the previous `dist/`, is checked here too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { readRevision, UNKNOWN_REVISION } from "../src/version.js";
import { git, tempDir, testEnv } from "./helpers.js";

const SCRIPT = fileURLToPath(new URL("../scripts/embed-revision.mjs", import.meta.url));

/** Runs the script into `<dir>/revision.json` with exactly `env`. */
async function embed(env: Record<string, string>) {
  const dir = await tempDir();
  const file = join(dir, "out", "revision.json");
  const result = spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8", env });
  return { ...result, file, url: pathToFileURL(file) };
}

describe("the CLI revision", () => {
  test("REVISION, when set, is recorded as is and read back", async () => {
    const run = await embed({ REVISION: " 0123456789abcdef0123456789abcdef01234567 " });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("");
    expect(JSON.parse(await readFile(run.file, "utf8"))).toEqual({
      revision: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(readRevision(run.url)).toBe("0123456789abcdef0123456789abcdef01234567");
  });

  test("without git and without REVISION the revision is unknown, with a warning", async () => {
    const empty = await tempDir();
    await mkdir(join(empty, "bin"));
    const run = await embed({ PATH: join(empty, "bin") });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain("the CLI revision is unknown");
    expect(readRevision(run.url)).toBe(UNKNOWN_REVISION);
  });

  test("git counts only when its work tree is the workspace root; changes add -dirty", async () => {
    // A copy of the script at <root>/packages/cli/scripts/, with <root> inside <outer>.
    const outer = await tempDir("askfolio-outer-");
    const root = join(outer, "root");
    const scripts = join(root, "packages", "cli", "scripts");
    await mkdir(scripts, { recursive: true });
    const copy = join(scripts, "embed-revision.mjs");
    await writeFile(copy, await readFile(SCRIPT));
    const env = await testEnv();
    const run = async () => {
      const file = join(outer, "revision.json");
      const result = spawnSync(process.execPath, [copy, file], { encoding: "utf8", env });
      expect(result.status, result.stderr).toBe(0);
      return { revision: readRevision(pathToFileURL(file)), stderr: result.stderr };
    };

    // An enclosing repository's commit is not recorded.
    await git(outer, "init", "-q", "-b", "main");
    await writeFile(join(outer, "README.md"), "outer\n");
    await git(outer, "add", "README.md");
    await git(outer, "commit", "-q", "-m", "outer");
    const enclosed = await run();
    expect(enclosed.revision).toBe(UNKNOWN_REVISION);
    expect(enclosed.stderr).toContain("its work tree is not");

    // The workspace root's own repository: its HEAD, then HEAD-dirty with an untracked file.
    await git(root, "init", "-q", "-b", "main");
    await git(root, "add", ".");
    await git(root, "commit", "-q", "-m", "root");
    const head = await git(root, "rev-parse", "HEAD");
    expect(await run()).toEqual({ revision: head, stderr: "" });
    await writeFile(join(root, "scratch.txt"), "uncommitted\n");
    const dirty = await run();
    expect(dirty.revision).toBe(`${head}-dirty`);
    expect(dirty.stderr).toContain("uncommitted changes");
  });

  test("a missing, unparsable or empty file reads as unknown", async () => {
    const dir = await tempDir();
    expect(readRevision(pathToFileURL(join(dir, "absent.json")))).toBe(UNKNOWN_REVISION);
    for (const content of ["not json", "{}", '{"revision":""}', '{"revision":3}']) {
      const file = join(dir, "revision.json");
      await writeFile(file, content);
      expect(readRevision(pathToFileURL(file)), content).toBe(UNKNOWN_REVISION);
    }
  });
});

describe("the clean step of the build (docs/07 §2.11)", () => {
  test("scripts/clean-dist.mjs deletes the dist/ next to its scripts/ directory, and only it", async () => {
    // A copy of the script at <root>/scripts/, with a stale output of a removed source file.
    const root = await tempDir("askfolio-clean-");
    await mkdir(join(root, "scripts"));
    await mkdir(join(root, "dist", "cards"), { recursive: true });
    await mkdir(join(root, "src"));
    const copy = join(root, "scripts", "clean-dist.mjs");
    const source = fileURLToPath(new URL("../scripts/clean-dist.mjs", import.meta.url));
    await writeFile(copy, await readFile(source));
    await writeFile(join(root, "dist", "cards", "removed.js"), "export {};\n");
    await writeFile(join(root, "src", "kept.ts"), "export {};\n");
    for (const round of [1, 2]) {
      // The second run, with dist/ already gone, succeeds too.
      const result = spawnSync(process.execPath, [copy], { encoding: "utf8" });
      expect(result.status, `${round}: ${result.stderr}`).toBe(0);
    }
    expect(existsSync(join(root, "dist"))).toBe(false);
    expect(existsSync(join(root, "src", "kept.ts"))).toBe(true);
  });

  // The clean step deletes the entry point with its mode and the compiler writes 0644: a linked
  // `askfolio` would fail with "Permission denied". Windows has no executable bit to check.
  test.skipIf(process.platform === "win32")(
    "scripts/mark-executable.mjs makes the dist/bin.js next to its scripts/ directory executable",
    async () => {
      const root = await tempDir("askfolio-exec-");
      await mkdir(join(root, "scripts"));
      await mkdir(join(root, "dist"));
      const copy = join(root, "scripts", "mark-executable.mjs");
      const source = fileURLToPath(new URL("../scripts/mark-executable.mjs", import.meta.url));
      await writeFile(copy, await readFile(source));
      const bin = join(root, "dist", "bin.js");
      await writeFile(bin, "#!/usr/bin/env node\n");
      await chmod(bin, 0o644);
      expect((await stat(bin)).mode & 0o111).toBe(0);
      const result = spawnSync(process.execPath, [copy], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      expect((await stat(bin)).mode & 0o777).toBe(0o755);
    },
  );
});
