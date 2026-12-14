// The preconditions of `askfolio push` (docs/07-maintainer-cli.md §2.6), whatever the target:
// exit 10 and 8 before anything is written. The runs use a `local:` target.
import { appendFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { tempDir } from "../helpers.js";
import { errorCode, pushLocal, pushWorkspace, readLock, writeLock } from "./fixture.js";

describe("preconditions", () => {
  test("no built snapshot → exit 10 build_stale", async () => {
    const ws = await pushWorkspace();
    await rm(ws.paths.lockFile);
    const result = await pushLocal(ws.root, await tempDir());
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("build_stale");
  });

  test("askfolio.yaml edited after the build → exit 10 build_stale", async () => {
    const ws = await pushWorkspace();
    await appendFile(ws.paths.config, "# edited\n");
    const result = await pushLocal(ws.root, await tempDir());
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("build_stale");
    expect(result.stdout).toContain("askfolio.yaml changed");
  });

  test("a pin moved after the build → exit 10 build_stale", async () => {
    const ws = await pushWorkspace();
    const lock = await readLock(ws.paths);
    const entry = lock.projects["demo-public"];
    if (entry === undefined) throw new Error("fixture without demo-public");
    lock.projects["demo-public"] = { ...entry, commit: "f".repeat(40) };
    await writeLock(ws.paths, lock);
    const result = await pushLocal(ws.root, await tempDir());
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("build_stale");
    expect(result.stdout).toContain("demo-public: pinned to ffffffffffff but built from");
    // Its card describes another commit: the hint names the commands that write it first.
    expect(result.stdout).toContain(
      "run: askfolio build if its prepared card is current (askfolio card check demo-public); otherwise askfolio card prepare demo-public, write and check its card.json, then askfolio build",
    );
  });

  test("a card pending → exit 10 card_pending", async () => {
    const ws = await pushWorkspace();
    const lock = await readLock(ws.paths);
    const entry = lock.projects["demo-private"];
    if (entry === undefined) throw new Error("fixture without demo-private");
    lock.projects["demo-private"] = { ...entry, cardPending: true };
    await writeLock(ws.paths, lock);
    const result = await pushLocal(ws.root, await tempDir());
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("card_pending");
    expect(result.stdout).toContain(
      "demo-private: card pending (last build used --no-cards); run: askfolio build if its prepared card is current (askfolio card check demo-private); otherwise askfolio card prepare demo-private, write and check its card.json, then askfolio build",
    );
  });

  test("a hand-edited project file → exit 10, naming the project", async () => {
    const ws = await pushWorkspace();
    await appendFile(join(ws.paths.snapshotDir, "projects", "demo-public", "CARD.md"), "edited\n");
    const result = await pushLocal(ws.root, await tempDir());
    expect(result.code).toBe(10);
    expect(errorCode(result.stdout)).toBe("build_stale");
    expect(result.stdout).toContain("projects/demo-public differs from the last build");
  });

  test("a snapshot made invalid → exit 8 snapshot_invalid", async () => {
    const ws = await pushWorkspace();
    await writeFile(join(ws.paths.snapshotDir, "extra.txt"), "not part of a snapshot\n");
    const target = await tempDir();
    const result = await pushLocal(ws.root, target);
    expect(result.code).toBe(8);
    expect(errorCode(result.stdout)).toBe("snapshot_invalid");
    expect(await readdir(target)).toEqual([]);
  });
});
