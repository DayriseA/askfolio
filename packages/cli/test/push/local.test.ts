// `askfolio push --target local:<dir>` (docs/07-maintainer-cli.md §2.6): the validated copy, the
// refusal of a directory that holds no snapshot, `nothing to push` and `--force`, `--dry-run`, and no
// request to the service even when ASKFOLIO_PUBLIC_URL is set.
import { existsSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { treeHash, validateSnapshot } from "@askfolio/shared/node";
import { describe, expect, test, vi } from "vitest";
import { Output } from "../../src/output.js";
import {
  checkLocalTarget,
  pushLocal as copySnapshot,
  localTargetDir,
  PUSH_MARK,
  STAGING_PREFIX,
} from "../../src/push/target-local.js";
import { cli, tempDir, testEnv } from "../helpers.js";
import { errorCode, pushLocal, pushWorkspace } from "./fixture.js";

const quiet = new Output({
  json: false,
  verbose: false,
  stdout: { write: () => true },
  stderr: { write: () => true },
});

async function pushState(root: string): Promise<Record<string, Record<string, unknown>>> {
  return JSON.parse(await readFile(join(root, ".askfolio", "push-state.json"), "utf8"));
}

describe("push --target local:<dir>", () => {
  test("copies the snapshot, records the push, then reports nothing to push until --force", async () => {
    const ws = await pushWorkspace();
    const target = join(await tempDir(), "snapshot"); // created by the push
    const fetchSpy = vi.fn();
    const env = await testEnv({ ASKFOLIO_PUBLIC_URL: "https://askfolio.example.com" });

    const first = await cli(["push", "--target", `local:${target}`], {
      cwd: ws.root,
      env,
      services: { fetch: fetchSpy },
    });
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain(`Target local:${target}   snapshot ${ws.version}`);
    expect(first.stdout).toContain("  new        demo-public");
    expect(first.stdout).toContain(
      "restart the service to load it (docker compose restart askfolio)",
    );
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
    expect((await validateSnapshot(target)).ok).toBe(true);
    expect(existsSync(join(ws.paths.stateDir, "outgoing"))).toBe(false);

    const state = await pushState(ws.root);
    const entry = state[`local:${target}`];
    expect(entry).toMatchObject({ snapshotVersion: ws.version, baseImage: null });
    expect(entry).not.toHaveProperty("image");
    expect(entry?.projects).toEqual(
      Object.fromEntries(ws.manifest.projects.map((project) => [project.id, project.dirHash])),
    );

    const second = await cli(["push", "--target", `local:${target}`], { cwd: ws.root, env });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("  unchanged  demo-public");
    expect(second.stdout).toContain("nothing to push");
    expect(second.stdout).not.toContain("restart the service");

    // A stray file left in the target is gone after a forced push, which replaces everything.
    await mkdir(join(target, "projects", "old-project"));
    await writeFile(join(target, "projects", "old-project", "CARD.md"), "# old\n");
    const forced = await cli(["push", "--target", `local:${target}`, "--force"], {
      cwd: ws.root,
      env,
    });
    expect(forced.code).toBe(0);
    expect(forced.stdout).toContain("restart the service to load it");
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
    expect(existsSync(join(target, "projects", "old-project"))).toBe(false);
    expect((await pushState(ws.root))[`local:${target}`]?.pushId).not.toBe(entry?.pushId);
    expect(fetchSpy).not.toHaveBeenCalled();
    // No staging directory is left, inside or next to the target.
    expect((await readdir(join(target, ".."))).sort()).toEqual(["snapshot"]);
    expect((await readdir(target)).sort()).toEqual([
      "index.md",
      "manifest.json",
      "profile",
      "projects",
    ]);
  });

  test("a target emptied or deleted after the push is pushed again without --force", async () => {
    const ws = await pushWorkspace();
    const target = join(await tempDir(), "snapshot");
    expect((await pushLocal(ws.root, target)).code).toBe(0);
    for (const name of await readdir(target)) {
      await rm(join(target, name), { recursive: true, force: true });
    }
    const emptied = await cli(["push", "--target", `local:${target}`], { cwd: ws.root });
    expect(emptied.code).toBe(0);
    expect(emptied.stdout).toContain("no longer holds the pushed snapshot; pushing it again");
    expect(emptied.stdout).not.toContain("nothing to push");
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));

    await rm(target, { recursive: true, force: true }); // a fresh checkout: snapshot/ is gitignored
    const gone = await cli(["push", "--target", `local:${target}`], { cwd: ws.root });
    expect(gone.code).toBe(0);
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));

    // A manifest that differs from the pushed one (written by another workspace) is pushed over.
    await appendFile(join(target, "manifest.json"), " ");
    const other = await cli(["push", "--target", `local:${target}`], { cwd: ws.root });
    expect(other.stdout).not.toContain("nothing to push");
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));

    const intact = await cli(["push", "--target", `local:${target}`], { cwd: ws.root });
    expect(intact.stdout).toContain("nothing to push");
  });

  test("a directory holding an unrelated file is refused and left untouched", async () => {
    const ws = await pushWorkspace();
    const target = await tempDir();
    await writeFile(join(target, "notes.txt"), "keep me\n");
    const result = await pushLocal(ws.root, target);
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("target_not_snapshot");
    expect(await readdir(target)).toEqual(["notes.txt"]);
    expect(await readFile(join(target, "notes.txt"), "utf8")).toBe("keep me\n");
    expect(existsSync(join(ws.paths.stateDir, "push-state.json"))).toBe(false);
  });

  test("a target overlapping the workspace's .askfolio/ is refused", async () => {
    const ws = await pushWorkspace();
    for (const dir of [ws.paths.snapshotDir, join(ws.paths.stateDir, "x"), ws.root]) {
      const result = await pushLocal(ws.root, dir);
      expect(result.code).toBe(10);
      expect(errorCode(result.stdout)).toBe("target_not_snapshot");
    }
    expect((await validateSnapshot(ws.paths.snapshotDir)).ok).toBe(true);
  });

  test("a file as target is refused", async () => {
    const ws = await pushWorkspace();
    const file = join(await tempDir(), "file");
    await writeFile(file, "x");
    const result = await pushLocal(ws.root, file);
    expect(errorCode(result.stdout)).toBe("target_not_snapshot");
  });

  test("--dry-run prints the plan and the size and writes nothing", async () => {
    const ws = await pushWorkspace();
    const target = await tempDir();
    const result = await cli(["push", "--target", `local:${target}`, "--dry-run"], {
      cwd: ws.root,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/dry run: would copy \d+ files, [\d.]+ KiB into /);
    expect(await readdir(target)).toEqual([]);
    expect(existsSync(join(ws.paths.stateDir, "push-state.json"))).toBe(false);
    expect(existsSync(join(ws.paths.stateDir, "outgoing"))).toBe(false);
  });

  test("a relative local: path resolves against the current directory", async () => {
    const ws = await pushWorkspace();
    const result = await cli(["push", "--target", "local:out/snapshot"], { cwd: ws.root });
    expect(result.code).toBe(0);
    expect(await treeHash(join(ws.root, "out", "snapshot"))).toBe(
      await treeHash(ws.paths.snapshotDir),
    );
  });

  test("the plan reports changed and removed projects against the last push", async () => {
    const ws = await pushWorkspace();
    const target = await tempDir();
    expect((await pushLocal(ws.root, target)).code).toBe(0);
    const statePath = join(ws.root, ".askfolio", "push-state.json");
    const state = await pushState(ws.root);
    const key = `local:${target}`;
    const entry = state[key] as { projects: Record<string, string>; manifestSha256: string };
    entry.projects["demo-public"] = "a".repeat(64);
    entry.projects["old-blog"] = "b".repeat(64);
    await writeFile(statePath, JSON.stringify(state));
    const result = await cli(["push", "--target", key], { cwd: ws.root });
    expect(result.code).toBe(0);
    const dirHash = ws.manifest.projects.find((p) => p.id === "demo-public")?.dirHash ?? "";
    expect(result.stdout).toContain(
      `  changed    demo-public    (dirHash ${dirHash.slice(0, 4)}… ≠ aaaa…)`,
    );
    expect(result.stdout).toContain("  unchanged  demo-private");
    expect(result.stdout).toContain("  removed    old-blog");
    expect(result.stdout).toContain("nothing to push");
  });

  test("--base-image and --fly-config are refused for a local: target", async () => {
    const ws = await pushWorkspace();
    const result = await pushLocal(ws.root, await tempDir(), "--base-image", "askfolio:1");
    expect(result.code).toBe(2);
  });
});

describe("local copy", () => {
  test("every move stays inside the target, so a mount point (EXDEV across devices) works", async () => {
    const ws = await pushWorkspace();
    const target = join(await tempDir(), "mounted");
    await mkdir(target);
    const moves: string[] = [];
    const { rename } = await import("node:fs/promises");
    // Simulates a mount point: a move from outside `target` would cross devices.
    const sameDevice = async (from: string, to: string) => {
      moves.push(from);
      if (!from.startsWith(join(target, sep)) || !to.startsWith(join(target, sep))) {
        throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
      }
      await rename(from, to);
    };
    await copySnapshot(target, ws.paths, await treeHash(ws.paths.snapshotDir), quiet, sameDevice);
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
    expect(basename(moves.at(-1) ?? "")).toBe("manifest.json");
    expect(moves.every((from) => from.startsWith(join(target, STAGING_PREFIX)))).toBe(true);
  });

  test("a move failing after the old entries are removed leaves a target the next push replaces", async () => {
    const ws = await pushWorkspace();
    const target = join(await tempDir(), "snapshot");
    expect((await pushLocal(ws.root, target)).code).toBe(0);
    const { rename } = await import("node:fs/promises");
    let calls = 0;
    const failing = async (from: string, to: string) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error("EXDEV: simulated"), { code: "EXDEV" });
      await rename(from, to);
    };
    await expect(
      copySnapshot(target, ws.paths, await treeHash(ws.paths.snapshotDir), quiet, failing),
    ).rejects.toThrow(/simulated/);
    // The previous manifest.json is still there (it moves last), and no staging directory is left.
    expect(existsSync(join(target, "manifest.json"))).toBe(true);
    expect((await readdir(target)).some((name) => name.startsWith(STAGING_PREFIX))).toBe(false);

    // A crash could also leave a staging directory: tolerated, then removed by the next push.
    await mkdir(join(target, `${STAGING_PREFIX}deadbeef`, "projects"), { recursive: true });
    await expect(checkLocalTarget(target, ws.paths)).resolves.toBeUndefined();
    const again = await cli(["push", "--target", `local:${target}`, "--force"], {
      cwd: ws.root,
    });
    expect(again.code).toBe(0);
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
    expect((await readdir(target)).sort()).toEqual([
      "index.md",
      "manifest.json",
      "profile",
      "projects",
    ]);
  });

  test("a first push interrupted between two moves leaves a target the next push replaces", async () => {
    const ws = await pushWorkspace();
    const target = join(await tempDir(), "snapshot");
    const { rename } = await import("node:fs/promises");
    let calls = 0;
    const failing = async (from: string, to: string) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error("EIO: simulated"), { code: "EIO" });
      await rename(from, to);
    };
    await expect(
      copySnapshot(target, ws.paths, await treeHash(ws.paths.snapshotDir), quiet, failing),
    ).rejects.toThrow(/simulated/);
    // One entry moved in, no manifest.json yet: the mark of the push that was writing is there.
    expect(existsSync(join(target, "manifest.json"))).toBe(false);
    expect((await readdir(target)).filter((name) => name !== PUSH_MARK)).toHaveLength(1);
    expect(existsSync(join(target, PUSH_MARK))).toBe(true);

    const again = await pushLocal(ws.root, target);
    expect(again.code).toBe(0);
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
    expect((await readdir(target)).sort()).toEqual([
      "index.md",
      "manifest.json",
      "profile",
      "projects",
    ]);
  });

  test("a directory without manifest.json or the mark of a push is still refused", async () => {
    const ws = await pushWorkspace();
    const target = await tempDir();
    await mkdir(join(target, "projects"));
    await writeFile(join(target, "index.md"), "# Not a snapshot\n");
    await expect(checkLocalTarget(target, ws.paths)).rejects.toThrow(/holds no manifest.json/);
  });

  test("a directory holding only a leftover staging directory counts as empty", async () => {
    const ws = await pushWorkspace();
    const target = await tempDir();
    await mkdir(join(target, `${STAGING_PREFIX}0123abcd`));
    expect((await pushLocal(ws.root, target)).code).toBe(0);
    expect(await treeHash(target)).toBe(await treeHash(ws.paths.snapshotDir));
  });
});

describe("local target paths", () => {
  test("a Git Bash drive path means that drive on Windows only", () => {
    expect(localTargetDir("/c/Users/jane/snapshot", "C:\\work", "win32", quiet)).toBe(
      "C:\\Users\\jane\\snapshot",
    );
    expect(localTargetDir("/d", "C:\\work", "win32", quiet)).toBe("D:\\");
    expect(localTargetDir("/cache/x", "/work", "linux", quiet)).toBe("/cache/x");
  });
});
