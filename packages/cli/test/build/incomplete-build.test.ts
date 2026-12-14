// A build that fails one project still replaces the directories of the projects that built
// (docs/07 §2.5). Such a build records no configuration as built once it has changed the snapshot,
// so `askfolio.yaml` put back to the file of the last complete build, byte for byte, does not make
// that snapshot pushable; and push compares each project of the snapshot with the file, its tier
// and its declaration (docs/07 §2.6). The incomplete builds fail demo-private by a ref its
// repository does not have. Everything runs on a local workspace under os.tmpdir(); no network,
// no model.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type LockFile, LockFileSchema } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { validCard } from "../cards/fixture.js";
import {
  type ConfigOptions,
  cardWorkspace,
  EXCLUDED_MARKER,
  IDS,
  type Id,
  passingCard,
  type Workspace,
  writeCard,
} from "../cards/workspace-fixture.js";
import { tempDir } from "../helpers.js";

const NO_SUCH_REF = "no-such-branch";
const INCOMPLETE =
  "lock.json records no complete build of the snapshot (the last build was incomplete): run askfolio build";

async function readLock(fx: Workspace): Promise<LockFile> {
  return LockFileSchema.parse(JSON.parse(await readFile(fx.state("lock.json"), "utf8")));
}

async function pushDryRun(fx: Workspace) {
  const target = join(await tempDir("askfolio-incomplete-target-"), "snapshot");
  return fx.run(["push", "--target", `local:${target}`, "--dry-run"]);
}

/** Prepares every project, writes its card and builds; the build must pass. */
async function buildAll(fx: Workspace): Promise<void> {
  const prepare = await fx.run(["card", "prepare", ...IDS]);
  expect(prepare.code, prepare.stdout + prepare.stderr).toBe(0);
  for (const id of IDS) await writeCard(fx, id, passingCard(id));
  const build = await fx.run(["build"]);
  expect(build.code, build.stdout + build.stderr).toBe(0);
}

/**
 * Builds the workspace completely in state A (the fixture's file), then builds state B, in which
 * `id` takes a new card under `change` and demo-private fails: the build is incomplete, `id` is
 * rebuilt from B. Then the file of state A is put back, byte for byte.
 */
async function restoredAfterIncompleteBuild(id: Id, change: ConfigOptions): Promise<Workspace> {
  const fx = await cardWorkspace();
  await buildAll(fx);
  const path = join(fx.ws, "askfolio.yaml");
  const stateA = await readFile(path);
  await fx.config({ ...change, privateRef: NO_SUCH_REF });
  const prepare = await fx.run(["card", "prepare", id]);
  expect(prepare.code, prepare.stdout + prepare.stderr).toBe(0);
  await writeCard(fx, id, change.summaryTier === "public" ? validCard() : passingCard(id));
  const build = await fx.run(["build"]);
  expect(build.code).not.toBe(0);
  expect(build.stdout).toMatch(new RegExp(`^${id} +files ✔`, "m"));
  expect(build.stderr).toContain("demo-private: ");
  await writeFile(path, stateA);
  return fx;
}

describe("askfolio.yaml put back after an incomplete build that changed the snapshot", () => {
  test("a summary-only project built as public in between: push is refused and names askfolio build", async () => {
    const fx = await restoredAfterIncompleteBuild("demo-summary", { summaryTier: "public" });
    // The snapshot holds the files of the project the file declares summary-only.
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(true);
    const push = await pushDryRun(fx);
    expect(push.code, push.stdout + push.stderr).toBe(10);
    expect(push.stderr).toContain("build_stale");
    expect(push.stderr).toContain(INCOMPLETE);
    // A complete build under the file as it is, with a summary-only card, makes the snapshot
    // pushable again.
    const prepare = await fx.run(["card", "prepare", "demo-summary"]);
    expect(prepare.code, prepare.stdout + prepare.stderr).toBe(0);
    await writeCard(fx, "demo-summary", passingCard("demo-summary"));
    const build = await fx.run(["build"]);
    expect(build.code, build.stdout + build.stderr).toBe(0);
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(false);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("an exclude removed in between: push is refused and names askfolio build", async () => {
    const fx = await restoredAfterIncompleteBuild("demo-public", { publicExclude: [] });
    const plan = fx.state(
      "snapshot",
      "projects",
      "demo-public",
      "files",
      "private-notes",
      "plan.md",
    );
    expect(await readFile(plan, "utf8")).toContain(EXCLUDED_MARKER);
    const push = await pushDryRun(fx);
    expect(push.code, push.stdout + push.stderr).toBe(10);
    expect(push.stderr).toContain(INCOMPLETE);
  });

  test("the lock records the placeholder digest, which no file has, and passes the schema", async () => {
    const fx = await restoredAfterIncompleteBuild("demo-public", { publicExclude: [] });
    expect((await readLock(fx)).configSha256).toBe("0".repeat(64));
  });
});

describe("an incomplete build that changed nothing in the snapshot", () => {
  test("keeps the digest of the last complete build: the file put back is pushable", async () => {
    const fx = await cardWorkspace();
    await buildAll(fx);
    const path = join(fx.ws, "askfolio.yaml");
    const stateA = await readFile(path);
    const before = await readLock(fx);
    await fx.config({ privateRef: NO_SUCH_REF });
    const build = await fx.run(["build"]);
    expect(build.code).not.toBe(0);
    expect((await readLock(fx)).configSha256).toBe(before.configSha256);
    // The file as it is now was never built completely.
    const stale = await pushDryRun(fx);
    expect(stale.code).toBe(10);
    expect(stale.stderr).toContain(
      "askfolio.yaml changed after the last complete build: run askfolio build",
    );
    await writeFile(path, stateA);
    const push = await pushDryRun(fx);
    expect(push.code, push.stdout + push.stderr).toBe(0);
  });
});

/** Records the digest of `askfolio.yaml` as it is now in `lock.json`, as a complete build would. */
async function matchDigest(fx: Workspace): Promise<void> {
  const lock = await readLock(fx);
  const digest = createHash("sha256")
    .update(await readFile(join(fx.ws, "askfolio.yaml")))
    .digest("hex");
  await writeFile(
    fx.state("lock.json"),
    `${JSON.stringify({ ...lock, configSha256: digest }, null, 2)}\n`,
  );
}

describe("push compares the projects of the snapshot with askfolio.yaml", () => {
  test("a lock whose digest matches the file does not vouch for a project built under another tier", async () => {
    // A lock that still records the digest of state A over a snapshot built in between under
    // state B, as a CLI that kept that digest after an incomplete build wrote it.
    const fx = await restoredAfterIncompleteBuild("demo-summary", { summaryTier: "public" });
    await matchDigest(fx);
    const push = await pushDryRun(fx);
    expect(push.code, push.stdout + push.stderr).toBe(10);
    expect(push.stderr).toContain(
      "demo-summary: built as public, but askfolio.yaml declares it summary-only; run: askfolio build",
    );
    expect(push.stderr).not.toContain(INCOMPLETE);
  });

  test("a lock whose digest matches the file does not vouch for a project the file does not declare", async () => {
    // The snapshot holds demo-summary, which the file of the recorded digest does not declare, as
    // when a project added in between built in a build that failed another and kept that digest.
    const fx = await cardWorkspace();
    await buildAll(fx);
    const path = join(fx.ws, "askfolio.yaml");
    const text = await readFile(path, "utf8");
    const withoutSummary = text.replace(/ {2}- id: demo-summary\n(?: {4}.*\n)*/, "");
    expect(withoutSummary).not.toContain("demo-summary");
    await writeFile(path, withoutSummary);
    await matchDigest(fx);
    const push = await pushDryRun(fx);
    expect(push.code, push.stdout + push.stderr).toBe(10);
    expect(push.stderr).toContain("build_stale");
    expect(push.stderr).toContain(
      "demo-summary: built, but askfolio.yaml does not declare it; run: askfolio build",
    );
    expect(push.stderr).not.toContain(INCOMPLETE);
  });
});
