// `askfolio build` end to end (docs/07 §2.5, docs/04 §6.6, §6.7, D6) on the workspace of the card
// tests (`cardWorkspace`): one project per tier, each a local git repository, run in-process
// through `run` with the external scanners off. Each card the build writes is taken from the
// `card.json` a local agent wrote after `card prepare`, checked against the build's own filtered
// set and rendered with its provenance line; refused when missing or stale. The build makes no
// model call and reads no `ASKFOLIO_LLM_*` variable: `fetch` is stubbed to fail the test if
// anything calls it. Everything lives under os.tmpdir().
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LockFile, ProjectMeta, ResolvedManifest } from "@askfolio/shared";
import { treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import { fencedBlocks, readDoc } from "@askfolio/shared/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cardDiff } from "../../src/build/card-diff.js";
import { indexLine, renderIndex } from "../../src/build/index-md.js";
import type { CardJson } from "../../src/cards/schema.js";
import { validCard, validSummaryOnlyCard } from "../cards/fixture.js";
import {
  COMMIT_DATES,
  cardWorkspace,
  IDS,
  type Id,
  PROFILE,
  passingCard,
  REPO_FILES,
  readJson,
  SUMMARY_MARKER,
  T1,
  type Workspace,
  writeCard,
} from "../cards/workspace-fixture.js";
import { type CliRun, cli, commitFiles, fileUrl, git, writeTree } from "../helpers.js";
import { FAKE } from "../scan/fixture.js";

const PROJECT = "demo-public" as const;
const PUBLIC_URL = "https://git.example.test/jane/demo.git";
const T2 = new Date("2026-10-22T11:00:00.000Z");
const T3 = new Date("2026-10-22T12:00:00.000Z");

/** Every `fetch` of a test: none is expected, since the build calls no model. */
let fetches: string[] = [];
beforeEach(() => {
  fetches = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    fetches.push(String(url));
    throw new Error("the build must not call fetch");
  });
});
afterEach(() => {
  expect(fetches).toEqual([]);
  vi.unstubAllGlobals();
});

/**
 * Runs the CLI at `now` (T1 by default), with `env` added to the fixture's environment (which has
 * no `ASKFOLIO_*`).
 */
function run(
  fx: Workspace,
  argv: string[],
  options: { env?: Record<string, string>; now?: Date } = {},
): Promise<CliRun> {
  return cli(argv, { cwd: fx.ws, env: { ...fx.env, ...options.env }, now: options.now ?? T1 });
}

/** The owner's git configuration that maps `PUBLIC_URL` to the public project's repository. */
function publicUrlEnv(fx: Workspace): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${fileUrl(fx.repos[PROJECT])}.insteadOf`,
    GIT_CONFIG_VALUE_0: PUBLIC_URL,
  };
}

type BuildDocument = {
  cards: string;
  projects: {
    id: string;
    status: string;
    filesRebuilt: boolean;
    cardRebuilt: boolean;
    cardSource: string | null;
    error?: { code: string; message: string };
  }[];
  cardsChanged: string[];
  notes: string[];
  snapshot: string;
  error?: { code: string; message: string };
};

async function buildJson(
  fx: Workspace,
  argv: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; document: BuildDocument; stderr: string }> {
  const result = await run(fx, ["--json", "build", ...argv], { env });
  return {
    code: result.code,
    document: JSON.parse(result.stdout) as BuildDocument,
    stderr: result.stderr,
  };
}

/**
 * What a local agent does for `ids`: `card prepare`, then each `card.json`, `cards[id]` (an
 * object, or a text as is) or else a passing card. Returns the output of `card prepare`, which
 * records the pins it resolves.
 */
async function writeCards(
  fx: Workspace,
  ids: readonly Id[] = IDS,
  cards: Partial<Record<Id, CardJson | string>> = {},
  env: Record<string, string> = {},
): Promise<CliRun> {
  const prepared = await run(fx, ["card", "prepare", ...ids], { env });
  expect(prepared.code, prepared.stderr).toBe(0);
  for (const id of ids) await writeCard(fx, id, cards[id] ?? passingCard(id));
  return prepared;
}

/** A workspace whose three cards were written by a local agent and built at T1. */
async function builtWorkspace(): Promise<Workspace> {
  const fx = await cardWorkspace();
  await writeCards(fx);
  const result = await run(fx, ["build"]);
  expect(result.code, result.stderr).toBe(0);
  return fx;
}

/** Files of languages the fixture's repositories do not hold, a few lines each. */
const MORE_LANGUAGES: Record<string, string> = {
  "tools/report.py": Array.from({ length: 10 }, (_, i) => `value_${i} = ${i}\n`).join(""),
  "tools/serve.go": "package main\n\nfunc main() {\n}\n\nvar port = 80\n",
  "tools/task.rb": "puts 1\n",
};

/**
 * The cards of the index.md golden: their one-liners and frameworks are the text of its lines.
 * One metric only, whose number the README holds, whatever the computed facts.
 */
function indexCards(): Partial<Record<Id, CardJson>> {
  const metricsAndFacts = [{ label: "Throughput", value: "120 requests per second" }];
  return {
    "demo-public": {
      ...validCard(),
      metricsAndFacts,
      stack: {
        languages: ["TypeScript"],
        frameworks: ["Hono", "Vite", "Vitest", "Zod"],
        infrastructure: [],
        tools: [],
      },
    },
    "demo-private": { ...validCard(), metricsAndFacts, oneLiner: "A private notes service." },
    "demo-summary": {
      ...validSummaryOnlyCard(),
      metricsAndFacts,
      oneLiner: "A summary-only notes tool",
    },
  };
}

/** The projects whose card a build took from its prepared directory, from its output lines. */
function taken(stdout: string): string[] {
  return [...stdout.matchAll(/^(\S+) .*card ✔ local \(/gm)].map((match) => match[1] ?? "");
}

const snapshotDir = (fx: Workspace) => fx.state("snapshot");
const projectPath = (fx: Workspace, id: string, ...rest: string[]) =>
  join(snapshotDir(fx), "projects", id, ...rest);
const lockOf = (fx: Workspace) => readJson<LockFile>(fx.state("lock.json"));
const manifestOf = (fx: Workspace) =>
  readJson<ResolvedManifest>(join(snapshotDir(fx), "manifest.json"));
const metaOf = (fx: Workspace, id: string) =>
  readJson<ProjectMeta>(projectPath(fx, id, "meta.json"));
const cardText = (fx: Workspace, id: Id) => readFile(projectPath(fx, id, "CARD.md"), "utf8");

async function expectValid(fx: Workspace): Promise<void> {
  const validation = await validateSnapshot(snapshotDir(fx));
  expect(validation.ok ? [] : validation.violations).toEqual([]);
}

/** Rule 8: the summary-only content is nowhere under `.askfolio/snapshot` or `.askfolio/work`. */
async function expectNoSummaryContent(fx: Workspace): Promise<void> {
  expect(existsSync(projectPath(fx, "demo-summary", "files"))).toBe(false);
  for (const dir of ["snapshot", "work"]) {
    const root = fx.state(dir);
    if (!existsSync(root)) continue;
    for (const entry of await walk(root)) {
      if (entry.kind !== "file") continue;
      expect(
        (await readFile(entry.absolute)).includes(SUMMARY_MARKER),
        entry.relative.toString(),
      ).toBe(false);
    }
  }
  const work = fx.state("work");
  expect(existsSync(work) ? await readdir(work) : []).toEqual([]);
}

describe("askfolio build (docs/07 §2.5)", () => {
  test("a first build of each tier: a valid snapshot, each card taken from its card.json with its provenance line, no ASKFOLIO_* variable; summary-only files never enter it", async () => {
    const fx = await cardWorkspace({ publicSource: PUBLIC_URL });
    const env = publicUrlEnv(fx);
    expect(
      Object.keys({ ...fx.env, ...env }).filter((name) => name.startsWith("ASKFOLIO_")),
    ).toEqual([]);
    const prepared = await writeCards(fx, IDS, {}, env);
    // Pins are resolved by card prepare, as by the build, and said so.
    expect(prepared.stdout).toMatch(/^· demo-public: main → [0-9a-f]{10} \(pinned\)$/m);
    // card check renders the card the build will write.
    expect((await run(fx, ["card", "check", "--all"], { env })).code).toBe(0);
    const result = await run(fx, ["build"], { env });
    expect(result.code, result.stderr).toBe(0);
    expect(taken(result.stdout)).toEqual([...IDS]);
    await expectValid(fx);

    expect(result.stdout).toMatch(
      /^demo-public {4}files ✔ \d+ files, [\d.]+ (?:B|KiB|MiB) {3}card ✔ local \(card-public@5\)$/m,
    );
    expect(result.stdout).toMatch(
      /^demo-private {3}files ✔ .* {3}card ✔ local \(card-private@5\)$/m,
    );
    expect(result.stdout).toMatch(
      /^demo-summary {3}files ✔ \(dropped, summary-only\) {3}card ✔ local \(card-summary-only@5\)$/m,
    );
    expect(result.stdout).toContain("--- projects/demo-public/CARD.md (none)");
    expect(result.stdout).toContain("+++ projects/demo-public/CARD.md (new)");
    expect(result.stdout).toContain(
      "3 cards changed. Review them, then run: askfolio push --target <target>",
    );

    // Rule 8 (AGENTS.md): no files/ for summary-only, its content nowhere, work/ empty; the
    // prepared copy stays under cards/.
    await expectNoSummaryContent(fx);
    expect((await readdir(projectPath(fx, "demo-summary"))).sort()).toEqual([
      "CARD.md",
      "meta.json",
    ]);
    expect(existsSync(fx.prepared("demo-summary", "files", "src", "secret-sauce.ts"))).toBe(true);
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "billing.ts"))).toBe(true);
    expect(existsSync(projectPath(fx, "demo-public", "files", "src", "parser.ts"))).toBe(true);

    // meta.json: the URL for public only, no local path anywhere.
    expect((await metaOf(fx, "demo-public")).source).toEqual({ kind: "git", url: PUBLIC_URL });
    expect((await metaOf(fx, "demo-private")).source).toEqual({ kind: "local", url: null });
    expect((await metaOf(fx, "demo-summary")).source).toEqual({ kind: "local", url: null });
    for (const id of ["demo-private", "demo-summary"]) {
      const text = await readFile(projectPath(fx, id, "meta.json"), "utf8");
      expect(text).not.toContain(JSON.stringify(fx.repos["demo-private"]).slice(1, -1));
      expect(text).not.toContain(JSON.stringify(fx.repos["demo-summary"]).slice(1, -1));
    }

    // manifest.json and lock.json.
    const manifest = await manifestOf(fx);
    expect(manifest.builtAt).toBe("2026-10-22T10:00:00Z");
    expect(manifest.owner).toEqual({ name: "Jane Doe" });
    expect(manifest.projects.map((project) => [project.id, project.tier])).toEqual([
      ["demo-public", "public"],
      ["demo-private", "private"],
      ["demo-summary", "summary-only"],
    ]);
    const summary = manifest.projects[2];
    expect([summary?.fileCount, summary?.bytes]).toEqual([0, 0]);
    expect(manifest.projects[0]?.fileCount).toBe((await metaOf(fx, "demo-public")).stats.fileCount);
    const lock = await lockOf(fx);
    expect(lock.configSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.configSha256).not.toBe("0".repeat(64));
    expect(lock.profileSha256).toBe(manifest.profile.sha256);
    for (const project of manifest.projects) {
      const entry = lock.projects[project.id];
      expect(entry?.dirHash).toBe(project.dirHash);
      expect(entry?.commit).toBe(project.commit);
      expect(entry?.cardPending).toBe(false);
      expect(entry?.cardSource).toBe("local");
      expect(entry?.builtAt).toBe("2026-10-22T10:00:00Z");
    }

    // Provenance (docs/04 §6.4, §3.1, docs/07 §2.5): every card written by a local agent.
    for (const project of manifest.projects) {
      const meta = await metaOf(fx, project.id);
      expect(meta.cardSource).toBe("local");
      const card = await readFile(projectPath(fx, project.id, "CARD.md"), "utf8");
      expect(card.split("\n")[2]).toBe(
        `> Card written by a local agent following the public prompt \`${project.cardPromptVersion}\`. Tier: ${project.tier}.`,
      );
      const id = project.id as Id;
      expect(card).toBe(await readFile(fx.prepared(id, "CARD.preview.md"), "utf8"));
      const record = JSON.parse(
        await readFile(join(fx.ws, ".askfolio", "reports", `${project.id}.card.json`), "utf8"),
      );
      expect(record).toMatchObject({
        id,
        cardKey: lock.projects[project.id]?.cardKey,
        cardSource: "local",
        card: passingCard(id),
      });
    }
    expect(await readFile(join(snapshotDir(fx), "profile", "PROFILE.md"), "utf8")).toBe(PROFILE);
  });

  test("a later build reuses every project, whatever the ASKFOLIO_LLM_* variables hold: it reads none", async () => {
    const fx = await builtWorkspace();
    const before = {
      manifest: await manifestOf(fx),
      lock: await readFile(join(fx.ws, ".askfolio", "lock.json"), "utf8"),
      index: await readFile(join(snapshotDir(fx), "index.md"), "utf8"),
    };
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(taken(result.stdout)).toEqual([]);
    for (const id of IDS) expect(result.stdout).toMatch(new RegExp(`^${id} +reused$`, "m"));
    expect(result.stdout).toContain("0 cards changed. Run: askfolio push --target <target>");
    const after = await manifestOf(fx);
    expect(after.builtAt).toBe("2026-10-22T11:00:00Z");
    expect({ ...after, builtAt: null }).toEqual({ ...before.manifest, builtAt: null });
    expect(await readFile(join(fx.ws, ".askfolio", "lock.json"), "utf8")).toBe(before.lock);
    expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).toBe(before.index);
    await expectValid(fx);
    const envs: Record<string, string>[] = [
      {},
      { ASKFOLIO_LLM_API_KEY: "invalid" },
      { ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "soon" },
    ];
    for (const env of envs) {
      const { code, document } = await buildJson(fx, [], env);
      expect(code, JSON.stringify(document)).toBe(0);
      expect(document.projects.map((project) => [project.status, project.cardSource])).toEqual(
        IDS.map(() => ["reused", "local"]),
      );
      expect(document.notes).toEqual([]);
      expect(await readFile(join(fx.ws, ".askfolio", "lock.json"), "utf8")).toBe(before.lock);
    }
  });

  test("a card.facts change takes one new card; a commit bump reruns both stages", async () => {
    const fx = await builtWorkspace();
    const lock1 = await lockOf(fx);
    const card1 = await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8");

    await fx.config({ publicFacts: ["Used by 4 teams"] });
    await writeCards(fx, ["demo-public"]);
    const changed = await run(fx, ["--json", "build"], { now: T2 });
    expect(changed.code, changed.stderr).toBe(0);
    const document = JSON.parse(changed.stdout) as {
      projects: { id: string; status: string; filesRebuilt: boolean; cardRebuilt: boolean }[];
      cardsChanged: string[];
    };
    const reused = {
      status: "reused",
      filesRebuilt: false,
      cardRebuilt: false,
      cardSource: "local",
    };
    expect(document.projects).toEqual([
      {
        id: "demo-public",
        status: "built",
        filesRebuilt: false,
        cardRebuilt: true,
        cardSource: "local",
      },
      { id: "demo-private", ...reused },
      { id: "demo-summary", ...reused },
    ]);
    expect(document.cardsChanged).toEqual(["demo-public"]);
    const lock2 = await lockOf(fx);
    expect(lock2.projects["demo-public"]?.filesHash).toBe(lock1.projects["demo-public"]?.filesHash);
    expect(lock2.projects["demo-public"]?.cardKey).not.toBe(lock1.projects["demo-public"]?.cardKey);
    expect(lock2.projects["demo-private"]).toEqual(lock1.projects["demo-private"]);
    const card2 = await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8");
    expect(card2).toContain("- Used by 4 teams");
    expect(cardDiff("projects/demo-public/CARD.md", card1, card2)).toEqual([
      "--- projects/demo-public/CARD.md (previous)",
      "+++ projects/demo-public/CARD.md (new)",
      "@@ ## Role and context, as stated by the owner @@",
      "-- Used by 3 teams",
      "+- Used by 4 teams",
    ]);
    await expectValid(fx);

    // A new commit, pinned by project update: both stages of that project only.
    await commitFiles(fx.repos["demo-private"], { "src/extra.ts": "export const extra = 1;\n" });
    expect((await run(fx, ["project", "update", "demo-private"])).code).toBe(0);
    await writeCards(fx, ["demo-private"]);
    const bumped = await run(fx, ["--json", "build"], { now: T3 });
    expect(bumped.code, bumped.stderr).toBe(0);
    expect((JSON.parse(bumped.stdout) as typeof document).projects).toEqual([
      { id: "demo-public", ...reused },
      {
        id: "demo-private",
        status: "built",
        filesRebuilt: true,
        cardRebuilt: true,
        cardSource: "local",
      },
      { id: "demo-summary", ...reused },
    ]);
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "extra.ts"))).toBe(true);
    await expectValid(fx);
  });

  test("a summary-only card change filters the files again in work/ only", async () => {
    const fx = await builtWorkspace();
    const lock1 = await lockOf(fx);
    const yaml = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    await writeFile(
      join(fx.ws, "askfolio.yaml"),
      yaml.replace("    title: Summary demo\n", "    title: Summary demo, renamed\n"),
    );
    await writeCards(fx, ["demo-summary"]);
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(taken(result.stdout)).toEqual(["demo-summary"]);
    expect(result.stdout).toMatch(/^demo-summary +files ✔ \(dropped, summary-only\) +card ✔/m);
    expect((await lockOf(fx)).projects["demo-summary"]?.filesHash).toBe(
      lock1.projects["demo-summary"]?.filesHash,
    );
    await expectNoSummaryContent(fx);
    await expectValid(fx);
  });

  test("--no-cards takes no card and marks the projects needing a card", async () => {
    const fx = await cardWorkspace();
    const pending = await run(fx, ["build", "--no-cards"]);
    expect(pending.code, pending.stderr).toBe(0);
    expect(taken(pending.stdout)).toEqual([]);
    const lock = await lockOf(fx);
    for (const id of IDS) {
      expect(lock.projects[id]?.cardPending).toBe(true);
      expect(lock.projects[id]?.cardSource).toBe("none");
      expect((await metaOf(fx, id)).cardSource).toBe("none");
    }
    expect(lock.configSha256).not.toBe("0".repeat(64));
    expect(await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8")).toBe(
      "# Public demo\n\n> Card pending: write this project's card, then run askfolio build. Tier: public.\n",
    );
    expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).toContain(
      "(`project:demo-public`, public). Card pending. Stack:",
    );
    await expectValid(fx);
    await expectNoSummaryContent(fx);

    await writeCards(fx);
    const built = await run(fx, ["build"], { now: T2 });
    expect(built.code, built.stderr).toBe(0);
    expect(taken(built.stdout)).toEqual([...IDS]);
    for (const id of IDS) {
      expect((await lockOf(fx)).projects[id]?.cardPending).toBe(false);
      expect((await lockOf(fx)).projects[id]?.cardSource).toBe("local");
    }

    // A card input changes: --no-cards keeps the previous card and marks the project pending.
    await fx.config({ publicFacts: ["Used by 5 teams"] });
    const card = await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8");
    const kept = await run(fx, ["build", "--no-cards"], { now: T3 });
    expect(kept.code, kept.stderr).toBe(0);
    expect(taken(kept.stdout)).toEqual([]);
    expect(kept.stdout).toMatch(/^demo-public +reused {3}card · pending \(--no-cards\)$/m);
    expect((await lockOf(fx)).projects["demo-public"]?.cardPending).toBe(true);
    expect((await lockOf(fx)).projects["demo-public"]?.cardSource).toBe("local");
    expect((await lockOf(fx)).projects["demo-private"]?.cardPending).toBe(false);
    expect(await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8")).toBe(card);
    await expectValid(fx);
  });

  test("a CARD.md edited by hand fails that project with the exact message", async () => {
    const fx = await builtWorkspace();
    const lock1 = await lockOf(fx);
    const cardPath = projectPath(fx, "demo-public", "CARD.md");
    const edited = `${await readFile(cardPath, "utf8")}Edited by hand.\n`;
    await writeFile(cardPath, edited);
    await commitFiles(fx.repos["demo-private"], { "src/extra.ts": "export const extra = 1;\n" });
    expect((await run(fx, ["project", "update", "demo-private"])).code).toBe(0);
    await writeCards(fx, ["demo-private"]);

    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code).toBe(8);
    expect(result.stderr).toContain(
      "demo-public: projects/demo-public was modified by hand; run askfolio build --project demo-public --force",
    );
    expect(result.stderr).toContain("✖ snapshot_invalid");
    expect(result.stdout).toMatch(/^demo-public +✖ snapshot_invalid$/m);
    expect(result.stdout).toMatch(/^demo-private +files ✔ .*card ✔ local/m);
    expect(taken(result.stdout)).toEqual(["demo-private"]);
    expect(await readFile(cardPath, "utf8")).toBe(edited);
    expect((await lockOf(fx)).projects["demo-public"]).toEqual(lock1.projects["demo-public"]);

    // The prepared card of demo-public is still current: --force takes it again.
    const fixed = await run(fx, ["build", "--project", "demo-public", "--force"], { now: T3 });
    expect(fixed.code, fixed.stderr).toBe(0);
    expect(taken(fixed.stdout)).toEqual(["demo-public"]);
    expect(await readFile(cardPath, "utf8")).not.toBe(edited);
    await expectValid(fx);
  });

  test("a secret fails its project with exit 5, the others still build", async () => {
    const fx = await builtWorkspace();
    const before = {
      lock: await lockOf(fx),
      dir: await snapshotFiles(projectPath(fx, "demo-private")),
    };
    await commitFiles(fx.repos["demo-private"], {
      "src/config.ts": `export const key = "${FAKE["aws-access-key-id"]}";\n`,
    });
    expect((await run(fx, ["project", "update", "demo-private"])).code).toBe(0);
    // The public project's card fails too (exit 6): the secret has priority.
    await fx.config({ publicFacts: ["Used by 6 teams"] });
    await writeCards(fx, ["demo-public"], { "demo-public": "not json" });
    const pinnedLock = await lockOf(fx);
    const result = await run(fx, ["--json", "build"], { now: T2 });
    expect(result.code).toBe(5);
    const document = JSON.parse(result.stdout) as {
      projects: { id: string; status: string; error?: { code: string; message: string } }[];
      error: { code: string; message: string };
    };
    expect(document.error.code).toBe("secrets_found");
    expect(
      document.projects.map((project) => [project.id, project.status, project.error?.code]),
    ).toEqual([
      ["demo-public", "failed", "card_invalid"],
      ["demo-private", "failed", "secrets_found"],
      ["demo-summary", "reused", undefined],
    ]);
    expect(result.stdout).not.toContain(FAKE["aws-access-key-id"]);
    expect(result.stderr).not.toContain(FAKE["aws-access-key-id"]);
    expect(await snapshotFiles(projectPath(fx, "demo-private"))).toEqual(before.dir);
    const after = await lockOf(fx);
    expect(after.projects["demo-private"]).toEqual(pinnedLock.projects["demo-private"]);
    expect(after.projects["demo-private"]?.dirHash).toBe(
      before.lock.projects["demo-private"]?.dirHash,
    );
    // An incomplete build does not record the configuration: push reports build_stale.
    expect(after.configSha256).toBe(pinnedLock.configSha256);
    expect(after.configSha256).not.toBe(
      createHash("sha256")
        .update(await readFile(join(fx.ws, "askfolio.yaml")))
        .digest("hex"),
    );
    const report = await readJson<{ passed: boolean; findings: { path: string }[] }>(
      join(fx.ws, ".askfolio", "reports", "demo-private.secrets.json"),
    );
    expect(report.passed).toBe(false);
    expect(report.findings.map((finding) => finding.path)).toEqual(["src/config.ts"]);
    // The manifest still describes the previous directory: its commit is the one it was built from.
    const manifest = await manifestOf(fx);
    expect(manifest.projects[1]?.commit).toBe(before.lock.projects["demo-private"]?.commit);
    expect(manifest.projects[1]?.commit).not.toBe(after.projects["demo-private"]?.commit);
    await expectValid(fx);
  });

  test("a failed summary-only card leaves no file of the project anywhere", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx, IDS, { "demo-summary": "{}" });
    const result = await run(fx, ["build"]);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain("demo-summary: card.json failed");
    expect(existsSync(projectPath(fx, "demo-summary"))).toBe(false);
    await expectNoSummaryContent(fx);
    // The snapshot holds the projects that built; it is valid without the failed one.
    expect((await manifestOf(fx)).projects.map((project) => project.id)).toEqual([
      "demo-public",
      "demo-private",
    ]);
    await expectValid(fx);
    expect((await lockOf(fx)).configSha256).toBe("0".repeat(64));
  });

  test("index.md lines match docs/04 §7 (golden)", async () => {
    const fx = await cardWorkspace();
    // More languages than a line of index.md shows, so that its stack is truncated to 3 + 3.
    await commitFiles(fx.repos["demo-public"], MORE_LANGUAGES, COMMIT_DATES);
    await writeCards(fx, IDS, indexCards());
    const built = await run(fx, ["build"]);
    expect(built.code, built.stderr).toBe(0);
    expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).toBe(
      [
        "# Projects of Jane Doe",
        "",
        "- **Public demo** (`project:demo-public`, public). A small TypeScript tool that turns plain notes into HTML cards. Stack: Python, TypeScript, Go, Hono, Vite, Vitest. Card: `projects/demo-public/CARD.md`",
        "- **Private demo** (`project:demo-private`, private). A private notes service. Stack: TypeScript, Hono. Card: `projects/demo-private/CARD.md`",
        "- **Summary demo** (`project:demo-summary`, summary-only). A summary-only notes tool. Stack: TypeScript, Hono. Card: `projects/demo-summary/CARD.md`",
        "",
      ].join("\n"),
    );
    expect(
      (await metaOf(fx, "demo-public")).stack.languages.map((language) => language.name),
    ).toEqual(["Python", "TypeScript", "Go", "Ruby"]);
  });

  test("project remove regenerates index.md and manifest.json", async () => {
    const fx = await builtWorkspace();
    const result = await run(fx, ["project", "remove", "demo-private"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("regenerated .askfolio/snapshot/index.md and manifest.json");
    const index = await readFile(join(snapshotDir(fx), "index.md"), "utf8");
    expect(index).not.toContain("demo-private");
    expect(index.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(2);
    const manifest = await manifestOf(fx);
    expect(manifest.builtAt).toBe("2026-10-22T11:00:00Z");
    expect(manifest.projects.map((project) => project.id)).toEqual(["demo-public", "demo-summary"]);
    await expectValid(fx);
  });

  test("--json writes the document of §2.5", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx);
    const result = await run(fx, ["--json", "build"]);
    expect(result.code, result.stderr).toBe(0);
    const document = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(Object.keys(document)).toEqual([
      "cards",
      "projects",
      "cardsChanged",
      "notes",
      "snapshot",
    ]);
    expect(document.cards).toBe("local");
    expect(document.snapshot).toBe(".askfolio/snapshot");
    expect(document.cardsChanged).toEqual([...IDS]);
    // card prepare resolved the pins: the build has none to record.
    expect(document.notes).toEqual([]);
    expect(document.projects).toEqual(
      IDS.map((id) => ({
        id,
        status: "built",
        filesRebuilt: true,
        cardRebuilt: true,
        cardSource: "local",
      })),
    );
  });

  test("a ref changed in askfolio.yaml re-pins the project and says so", async () => {
    const fx = await builtWorkspace();
    await git(fx.repos["demo-private"], "switch", "-q", "-c", "next");
    await commitFiles(fx.repos["demo-private"], { "src/next.ts": "export const next = 1;\n" });
    await fx.config({ privateRef: "next" });
    // --no-cards: the prepared card describes the previous commit.
    const result = await run(fx, ["build", "--no-cards", "--project", "demo-private"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^· demo-private: ref changed in askfolio\.yaml \(main → next\); next → [0-9a-f]{10} \(pinned\)$/m,
    );
    expect(result.stdout).toMatch(/^demo-private +files ✔ .* {3}card · pending \(--no-cards\)$/m);
    expect(result.stdout).not.toMatch(/^demo-public/m);
    const lock = await lockOf(fx);
    expect(lock.projects["demo-private"]?.ref).toBe("next");
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "next.ts"))).toBe(true);
    await expectValid(fx);
  });

  /**
   * Writes a line 3 this CLI does not write in the `CARD.md` of demo-private, the directory kept
   * intact for lock.json; returns the path of that `CARD.md`.
   */
  async function otherProvenanceLine(fx: Workspace): Promise<string> {
    const path = projectPath(fx, "demo-private", "CARD.md");
    const lines = (await readFile(path, "utf8")).split("\n");
    lines[2] = "> A line that is not the provenance line of meta.json. Tier: private.";
    await writeFile(path, lines.join("\n"));
    const lock = await lockOf(fx);
    const entry = lock.projects["demo-private"];
    if (entry === undefined) throw new Error("no lock entry for demo-private");
    entry.dirHash = await treeHash(projectPath(fx, "demo-private"));
    await writeFile(join(fx.ws, ".askfolio", "lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
    return path;
  }

  test("--no-cards replaces a previous card whose provenance line disagrees with meta.json", async () => {
    const fx = await builtWorkspace();
    const path = await otherProvenanceLine(fx);
    // Nothing else changed: the directory is not reused as it is, and --no-cards cannot keep that
    // card, so the project gets the placeholder over its unchanged files.
    const result = await run(fx, ["build", "--no-cards", "--project", "demo-private"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^demo-private +files · unchanged {3}card · pending \(--no-cards\)$/m,
    );
    expect(taken(result.stdout)).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(
      "# Private demo\n\n> Card pending: write this project's card, then run askfolio build. Tier: private.\n",
    );
    const after = (await lockOf(fx)).projects["demo-private"];
    expect([after?.cardPending, after?.cardSource]).toEqual([true, "none"]);
    await expectValid(fx);
  });

  test("a project not selected whose card's provenance line disagrees with meta.json fails the build, naming the command", async () => {
    const fx = await builtWorkspace();
    await otherProvenanceLine(fx);
    const result = await run(fx, ["build", "--project", "demo-public"], { now: T2 });
    expect(result.code).toBe(8);
    expect(result.stderr.split("\n")).toContain(
      "demo-private (not selected, kept from the previous build): projects/demo-private/CARD.md does not hold the provenance line of this version of the CLI (written by another version, or damaged); run askfolio build --project demo-private once its prepared card is current (askfolio card check demo-private)",
    );
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a selected project whose meta.json cannot be read from the file system is modified by hand",
    async () => {
      const fx = await builtWorkspace();
      const metaPath = projectPath(fx, "demo-public", "meta.json");
      await chmod(metaPath, 0o000);
      for (const flags of [[], ["--no-cards"]]) {
        const result = await run(fx, ["build", "--project", "demo-public", ...flags], { now: T2 });
        expect(result.code).toBe(8);
        expect(result.stdout).toMatch(/^demo-public +✖ snapshot_invalid$/m);
        expect(result.stderr).toContain(
          "demo-public: projects/demo-public was modified by hand; run askfolio build --project demo-public --force",
        );
        expect(result.stderr).not.toContain("unexpected error");
        expect(result.stderr).not.toContain("EACCES");
      }
      // The remedy the message names.
      const fixed = await run(fx, ["build", "--project", "demo-public", "--force"], { now: T3 });
      expect(fixed.code, fixed.stderr).toBe(0);
      await expectValid(fx);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a directory that cannot be hashed is never replaced: the snapshot and lock.json stay as they were",
    async () => {
      const fx = await builtWorkspace();
      const files = projectPath(fx, "demo-private", "files");
      const sub = (await readdir(files, { withFileTypes: true })).find((e) => e.isDirectory());
      if (sub === undefined) throw new Error("the fixture has no directory under files/");
      const locked = join(files, sub.name);
      const metaBefore = await readFile(projectPath(fx, "demo-private", "meta.json"), "utf8");
      const lockBefore = (await lockOf(fx)).projects["demo-private"];
      // The files stage is due, so the build would replace the directory.
      await git(fx.repos["demo-private"], "switch", "-q", "-c", "next");
      await commitFiles(fx.repos["demo-private"], { "src/next.ts": "export const next = 1;\n" });
      await fx.config({ privateRef: "next" });
      await chmod(locked, 0o000);
      try {
        const result = await run(fx, ["build", "--no-cards", "--project", "demo-private"], {
          now: T2,
        });
        expect(result.code).not.toBe(0);
        expect(result.stdout).toMatch(/^demo-private +✖ /m);
      } finally {
        await chmod(locked, 0o755);
      }
      expect(await readFile(projectPath(fx, "demo-private", "meta.json"), "utf8")).toBe(metaBefore);
      expect((await lockOf(fx)).projects["demo-private"]).toEqual(lockBefore);
      expect(await readdir(join(fx.ws, ".askfolio", "work"))).not.toContain(
        "demo-private.previous",
      );
      // Once the directory can be read again, the same build goes through.
      const fixed = await run(fx, ["build", "--no-cards", "--project", "demo-private"], {
        now: T3,
      });
      expect(fixed.code, fixed.stderr).toBe(0);
      await expectValid(fx);
    },
  );

  describe("a project directory whose meta.json holds a key the schema does not know", () => {
    /** Adds an unknown key to the meta.json of every project of a first build, intact for lock.json. */
    async function addUnknownKey(fx: Workspace): Promise<void> {
      const lockPath = join(fx.ws, ".askfolio", "lock.json");
      const lock = JSON.parse(await readFile(lockPath, "utf8"));
      for (const id of IDS) {
        const metaPath = projectPath(fx, id, "meta.json");
        const meta = JSON.parse(await readFile(metaPath, "utf8"));
        meta.unknownKey = "x";
        await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
        lock.projects[id].dirHash = await treeHash(projectPath(fx, id));
      }
      await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }

    test("a targeted build names the cause in a project it did not select, and the command to run", async () => {
      const fx = await builtWorkspace();
      const lockPath = join(fx.ws, ".askfolio", "lock.json");
      const lock = JSON.parse(await readFile(lockPath, "utf8"));
      // demo-private: a key the schema does not know, the directory intact for lock.json.
      const metaPath = projectPath(fx, "demo-private", "meta.json");
      const meta = JSON.parse(await readFile(metaPath, "utf8"));
      meta.unknownKey = "x";
      await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
      lock.projects["demo-private"].dirHash = await treeHash(projectPath(fx, "demo-private"));
      await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      // demo-summary: meta.json deleted, so the directory differs from lock.json.
      await rm(projectPath(fx, "demo-summary", "meta.json"));

      const result = await run(fx, ["build", "--project", "demo-public"], { now: T2 });
      expect(result.code).toBe(8);
      const lines = result.stderr.split("\n");
      expect(lines).toContain(
        "demo-private (not selected, kept from the previous build): projects/demo-private/meta.json cannot be read by this version of the CLI (written by another version, or damaged); run askfolio build --project demo-private --force",
      );
      expect(lines).toContain(
        "demo-summary (not selected, kept from the previous build): projects/demo-summary was modified by hand; run askfolio build --project demo-summary --force",
      );
      // The index it rewrote leaves out demo-summary, whose meta.json is gone: an incomplete build
      // that changed the snapshot records the digest no file has.
      expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).not.toContain(
        "projects/demo-summary/",
      );
      expect((await lockOf(fx)).configSha256).toBe("0".repeat(64));

      const fixed = await run(
        fx,
        ["build", "--project", "demo-private", "--project", "demo-summary", "--force"],
        { now: T3 },
      );
      expect(fixed.code, fixed.stderr).toBe(0);
      await expectValid(fx);
    });

    test("a build refuses to reuse its files; --force rebuilds them and takes each prepared card", async () => {
      const fx = await builtWorkspace();
      await addUnknownKey(fx);
      const refused = await run(fx, ["build"], { now: T2 });
      expect(refused.code).toBe(8);
      expect(refused.stdout).toMatch(/^demo-public +✖ snapshot_invalid$/m);
      for (const id of ["demo-public", "demo-private"]) {
        expect(refused.stderr).toContain(
          `${id}: projects/${id}/meta.json cannot be read by this version of the CLI (written by another version, or damaged); run askfolio build --project ${id} --force`,
        );
      }
      expect(refused.stderr).not.toContain("modified by hand");
      const result = await run(fx, ["build", "--force"], { now: T3 });
      expect(result.code, result.stderr).toBe(0);
      expect(taken(result.stdout)).toEqual([...IDS]);
      for (const id of IDS) {
        expect((await metaOf(fx, id)).cardSource).toBe("local");
        expect((await lockOf(fx)).projects[id]?.cardSource).toBe("local");
      }
      await expectValid(fx);
      await expectNoSummaryContent(fx);
    });
  });

  test("a lock.json naming an unknown card writer, holding an unknown key or no cardSource is refused (D6)", async () => {
    const fx = await builtWorkspace();
    const lockPath = join(fx.ws, ".askfolio", "lock.json");
    const good = await readFile(lockPath, "utf8");
    for (const [change, field] of [
      [
        (entry: Record<string, unknown>) => Object.assign(entry, { cardSource: "owner" }),
        "cardSource",
      ],
      [(entry: Record<string, unknown>) => Object.assign(entry, { unknownKey: "x" }), ""],
      [(entry: Record<string, unknown>) => delete entry.cardSource, "cardSource"],
    ] as const) {
      const lock = JSON.parse(good);
      change(lock.projects["demo-public"]);
      await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      const result = await run(fx, ["--json", "build"], { now: T2 });
      expect(result.code).toBe(3);
      const error = JSON.parse(result.stdout).error as { code: string; message: string };
      expect(error.code).toBe("invalid_config");
      expect(error.message).toContain(
        `.askfolio/lock.json: projects.demo-public${field === "" ? "" : `.${field}`}`,
      );
      // Fixing the entry keeps the pins; deletion is the other remedy, not the only one.
      expect(error.message.split("\n").at(-1)).toBe(
        "fix the named field or entry of .askfolio/lock.json to keep the pins, or delete it to re-pin every project at the latest commit of its ref",
      );
    }
    await writeFile(lockPath, "{ not json");
    const broken = JSON.parse((await run(fx, ["--json", "build"], { now: T2 })).stdout).error;
    expect(broken).toEqual({
      code: "invalid_config",
      message:
        ".askfolio/lock.json is not valid JSON; repair it to keep the pins, or delete it to re-pin every project at the latest commit of its ref",
    });
    await writeFile(lockPath, good);
    expect((await run(fx, ["build"], { now: T3 })).code).toBe(0);
  });

  test("an unknown --project id exits 3", async () => {
    const fx = await cardWorkspace();
    const result = await run(fx, ["build", "--project", "nope"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('unknown project id "nope"');
  });
  test("a card.json fixed after a build replaces the recorded card without --force", async () => {
    const fx = await builtWorkspace();
    const before = await cardText(fx, PROJECT);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      highlights: [
        "Parses notes without any dependency.",
        "Renders one HTML paragraph per line.",
        "Handles 120 requests per second according to its README.",
      ],
    });
    const result = await run(fx, ["build"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^demo-public {4}files · unchanged {3}card ✔ local \(card-public@5\)$/m,
    );
    expect(result.stdout).toMatch(/^demo-private +reused$/m);
    expect(result.stdout).toMatch(/^demo-summary +reused$/m);
    expect(result.stdout).toContain("+- Renders one HTML paragraph per line.");
    expect(result.stdout).toContain("1 card changed.");
    expect(await cardText(fx, PROJECT)).not.toBe(before);
    const record = await readJson<{ card: CardJson }>(fx.state("reports", `${PROJECT}.card.json`));
    expect(record.card.highlights[1]).toBe("Renders one HTML paragraph per line.");
    // The same card again: nothing to take.
    const again = await run(fx, ["build"]);
    expect(again.stdout).toMatch(/^demo-public +reused$/m);
    await expectValid(fx);
  });
});

describe("askfolio build: reuse paths and recovery", () => {
  test("a filesKey change that keeps the files keeps every card (card · unchanged)", async () => {
    const fx = await builtWorkspace();
    const yaml = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    await writeFile(
      join(fx.ws, "askfolio.yaml"),
      yaml.replace("scan:\n", 'defaults:\n  exclude: ["**/*.matches-nothing"]\nscan:\n'),
    );
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(taken(result.stdout)).toEqual([]);
    expect(result.stdout).toMatch(/^demo-public +files ✔ \d+ files, .* {3}card · unchanged$/m);
    expect(result.stdout).toMatch(
      /^demo-summary +files ✔ \(dropped, summary-only\) {3}card · unchanged$/m,
    );
    expect(result.stdout).toContain("0 cards changed.");
    await expectNoSummaryContent(fx);
    await expectValid(fx);
  });

  test("a deleted card record makes the build take that card again", async () => {
    const fx = await builtWorkspace();
    await rm(join(fx.ws, ".askfolio", "reports", "demo-public.card.json"));
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(taken(result.stdout)).toEqual(["demo-public"]);
    expect(existsSync(join(fx.ws, ".askfolio", "reports", "demo-public.card.json"))).toBe(true);
    await expectValid(fx);
  });

  test("a directory left at its backup path by an interrupted build is restored", async () => {
    const fx = await builtWorkspace();
    await rename(
      projectPath(fx, "demo-public"),
      join(fx.ws, ".askfolio", "work", "demo-public.previous"),
    );
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("restoring projects/demo-public/ after an interrupted build");
    expect(taken(result.stdout)).toEqual([]);
    expect(result.stdout).toMatch(/^demo-public +reused$/m);
    expect(existsSync(join(fx.ws, ".askfolio", "work", "demo-public.previous"))).toBe(false);
    await expectValid(fx);
  });

  test("the backup of a project no longer in askfolio.yaml is deleted; a declared one's is restored", async () => {
    const fx = await builtWorkspace();
    const work = join(fx.ws, ".askfolio", "work");
    await rename(projectPath(fx, "demo-public"), join(work, "demo-public.previous"));
    await writeTree(join(work, "removed.previous"), { "CARD.md": "# Removed\n" });
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("restoring projects/demo-public/ after an interrupted build");
    expect(existsSync(projectPath(fx, "demo-public", "CARD.md"))).toBe(true);
    expect(await readdir(work)).toEqual([]);
    await expectValid(fx);
  });

  test("a project directory not declared in askfolio.yaml is announced, then deleted", async () => {
    const fx = await builtWorkspace();
    await writeTree(projectPath(fx, "stray"), { "CARD.md": "# Stray\n" });
    const result = await run(fx, ["build"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      "warning: deleting projects/stray/ of the snapshot: stray is not in askfolio.yaml",
    );
    expect(result.stdout).toContain("removed projects/stray/ (not in askfolio.yaml)");
    expect(existsSync(projectPath(fx, "stray"))).toBe(false);
    await expectValid(fx);
  });

  test("what a crashed build left in work/ is deleted at the start, backups aside", async () => {
    const fx = await builtWorkspace();
    const work = join(fx.ws, ".askfolio", "work");
    // A summary-only build interrupted after its files stage, and a stray index draft.
    await writeTree(join(work, "demo-summary"), {
      "files/src/secret-sauce.ts": REPO_FILES["demo-summary"]["src/secret-sauce.ts"],
    });
    await writeTree(work, { "index.md": "# draft\n" });
    const result = await run(fx, ["build", "--project", "demo-public"], { now: T2 });
    expect(result.code, result.stderr).toBe(0);
    await expectNoSummaryContent(fx);
    await expectValid(fx);
  });
});

describe("build: missing, stale and invalid cards (docs/04 §6.7)", () => {
  test("a project never prepared and a prepared one without card.json fail with card_missing; the others build", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx, ["demo-summary"]);
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(6);
    expect(document.error?.code).toBe("card_missing");
    expect(
      document.projects.map((project) => [project.id, project.status, project.cardSource]),
    ).toEqual([
      ["demo-public", "failed", null],
      ["demo-private", "failed", null],
      ["demo-summary", "built", "local"],
    ]);
    expect(document.projects[0]?.error).toEqual({
      code: "card_missing",
      message: "demo-public is not prepared; run: askfolio card prepare demo-public",
    });
    expect(document.projects[1]?.error).toEqual({
      code: "card_missing",
      message:
        "no card at .askfolio/cards/demo-private/card.json; write it following .askfolio/cards/demo-private/instructions.md, then run: askfolio card check demo-private",
    });

    expect(existsSync(projectPath(fx, "demo-public"))).toBe(false);
    expect(await readdir(fx.state("work"))).toEqual([]);
  });

  const STALE: readonly {
    readonly name: string;
    readonly change: (fx: Workspace) => Promise<void>;
    readonly detail: string | RegExp;
  }[] = [
    {
      name: "the commit (project update)",
      change: async (fx) => {
        await commitFiles(
          fx.repos[PROJECT],
          { "src/extra.ts": "export const extra = 1;\n" },
          COMMIT_DATES,
        );
        expect((await fx.run(["project", "update", PROJECT])).code).toBe(0);
      },
      detail: /^commit [0-9a-f]{10} → [0-9a-f]{10}$/,
    },
    {
      name: "the tier",
      change: (fx) => fx.config({ publicTier: "private" }),
      detail: "tier public → private",
    },
    {
      name: "the filters",
      change: (fx) => fx.config({ publicExclude: ["private-notes/**", "notes.txt"] }),
      detail: "filters or limits changed",
    },
    {
      name: "the limits",
      change: (fx) => fx.config({ maxFileBytes: 400_000 }),
      detail: "filters or limits changed",
    },
    {
      name: "the title",
      change: (fx) => fx.config({ publicTitle: "Another title" }),
      detail: "title changed",
    },
    {
      name: "the hints",
      change: (fx) => fx.config({ publicHints: ["TypeScript"] }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the card overrides",
      change: (fx) => fx.config({ publicFacts: ["Used by 4 teams"] }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the owner name",
      change: (fx) => fx.config({ ownerName: "Jane Q. Doe" }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the card prompt (a directory prepared under another prompt version)",
      change: async (fx) => {
        const path = fx.prepared(PROJECT, "prepare.json");
        const prepare = await readJson<Record<string, unknown>>(path);
        await writeFile(path, JSON.stringify({ ...prepare, cardPromptVersion: "card-public@1" }));
      },
      detail: "card prompt card-public@1 → card-public@5",
    },
    {
      name: "a modified file under files/",
      change: (fx) => writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n"),
      detail: "files/ was modified",
    },
  ];

  for (const { name, change, detail } of STALE) {
    test(`card_stale names ${name}, with the commands to run`, async () => {
      const fx = await cardWorkspace();
      await writeCards(fx, [PROJECT]);
      await change(fx);
      const lock = await readFile(fx.state("lock.json"), "utf8");
      const { code, document } = await buildJson(fx, ["--project", PROJECT]);
      expect(code).toBe(6);
      expect(document.error?.code).toBe("card_stale");
      const error = document.projects[0]?.error;
      expect(error?.code).toBe("card_stale");
      const match =
        /^the project changed since askfolio card prepare \((.*)\); run: askfolio card prepare demo-public, update card\.json \(the previous one is previous-card\.json\), then askfolio card check demo-public$/.exec(
          error?.message ?? "",
        );
      expect(match?.[1]).toMatch(detail);
      // Nothing of the project was written: no directory, its lock entry as it was.
      expect(existsSync(projectPath(fx, PROJECT))).toBe(false);
      const after = await lockOf(fx);
      expect(after.projects[PROJECT]).toEqual((JSON.parse(lock) as LockFile).projects[PROJECT]);
    });
  }

  test("the build re-pins first: a ref moved to another commit is stale, a ref moved to a tag of the same commit is not", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx, [PROJECT]);
    await git({ cwd: fx.repos[PROJECT], env: COMMIT_DATES }, "tag", "v1");
    await commitFiles(
      fx.repos[PROJECT],
      { "src/extra.ts": "export const extra = 1;\n" },
      COMMIT_DATES,
    );
    await git({ cwd: fx.repos[PROJECT], env: COMMIT_DATES }, "tag", "v2");
    await fx.config({ publicRef: "v2" });
    const moved = await buildJson(fx, ["--project", PROJECT]);
    expect(moved.code).toBe(6);
    expect(moved.document.projects[0]?.error?.message).toMatch(
      /^the project changed since askfolio card prepare \(commit [0-9a-f]{10} → [0-9a-f]{10}\); /,
    );
    expect(moved.document.notes).toEqual([
      expect.stringMatching(
        /ref changed in askfolio\.yaml \(main → v2\).*\(not recorded: the project failed\)$/,
      ),
    ]);
    // The prepared commit under another name: the card's inputs are those it was written for.
    await fx.config({ publicRef: "v1" });
    const same = await buildJson(fx, ["--project", PROJECT]);
    expect(same.code, JSON.stringify(same.document)).toBe(0);
    expect(same.document.projects[0]).toMatchObject({ status: "built", cardSource: "local" });
    expect((await lockOf(fx)).projects[PROJECT]?.ref).toBe("v1");
  });

  test("a title change after a build: card_stale, previous directory and lock entry kept; restored, reused", async () => {
    const fx = await builtWorkspace();
    const dirHash = await treeHash(projectPath(fx, PROJECT));
    const entry = (await lockOf(fx)).projects[PROJECT];
    await fx.config({ publicTitle: "Another title" });
    const result = await run(fx, ["build"]);
    expect(result.code).toBe(6);
    expect(result.stdout).toMatch(/^demo-public {4}✖ card_stale$/m);
    expect(result.stderr).toContain(
      "demo-public: the project changed since askfolio card prepare (title changed); run: askfolio card prepare demo-public",
    );
    expect(await treeHash(projectPath(fx, PROJECT))).toBe(dirHash);
    expect((await lockOf(fx)).projects[PROJECT]).toEqual(entry);

    await fx.config();
    const restored = await run(fx, ["build"]);
    expect(restored.code, restored.stderr).toBe(0);
    expect(restored.stdout).toMatch(/^demo-public +reused$/m);
    expect(await treeHash(projectPath(fx, PROJECT))).toBe(dirHash);
  });

  test("a stale prepared card of a project whose card is current is a note; the card is kept", async () => {
    const fx = await builtWorkspace();
    await writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n");
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(0);
    expect(document.projects.map((project) => project.status)).toEqual([
      "reused",
      "reused",
      "reused",
    ]);
    expect(document.notes).toEqual([
      "· demo-public: prepared card is stale (files/ was modified); the current card is kept",
    ]);
    const human = await run(fx, ["build"]);
    expect(human.stdout).toMatch(
      /^demo-public +reused\n· demo-public: prepared card is stale \(files\/ was modified\); the current card is kept$/m,
    );
    // --no-cards does not look at prepared cards.
    expect((await buildJson(fx, ["--no-cards"])).document.notes).toEqual([]);
  });

  test("--force needs a current prepared card for every selected project", async () => {
    const fx = await builtWorkspace();
    await rm(fx.prepared("demo-private"), { recursive: true, force: true });
    const { code, document } = await buildJson(fx, ["--force"]);
    expect(code).toBe(6);
    expect(
      document.projects.map((project) => [project.status, project.error?.code ?? null]),
    ).toEqual([
      ["built", null],
      ["failed", "card_missing"],
      ["built", null],
    ]);
    // The failed project keeps its previous directory and its local card.
    expect(document.projects[1]?.cardSource).toBe("local");
  });

  test("a number added to input.json by the agent fails card check and the build alike", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx, [PROJECT]);
    const inputPath = fx.prepared(PROJECT, "input.json");
    const input = await readJson<Record<string, unknown>>(inputPath);
    await writeFile(inputPath, `${JSON.stringify({ ...input, note: "4242" }, null, 2)}\n`);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      metricsAndFacts: [{ label: "Widgets", value: "4242 widgets" }],
    });
    const check = await fx.run(["--json", "card", "check", PROJECT]);
    expect(check.code).toBe(6);
    const entry = (
      JSON.parse(check.stdout) as { cards: { errors: { step: string; field: string }[] }[] }
    ).cards[0];
    expect(entry?.errors.map((error) => [error.step, error.field])).toEqual([
      ["number", "metricsAndFacts[0].value"],
    ]);
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(6);
    expect(document.projects[0]?.error?.message).toMatch(
      /^card\.json failed 1 check \(number metricsAndFacts\[0\]\.value\); /,
    );
  });

  test("a card.json that fails a check is card_invalid, naming steps and fields, never the text", async () => {
    const fx = await cardWorkspace();
    await writeCards(fx, [PROJECT]);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      links: [{ label: "Docs", url: "https://unknown.example.org/docs?token=abc123" }],
      evidence: [{ claim: "Somewhere.", paths: ["src/nowhere.ts"] }],
    });
    const { code, document, stderr } = await buildJson(fx, []);
    expect(code).toBe(6);
    const error = document.projects[0]?.error;
    expect(error).toEqual({
      code: "card_invalid",
      message:
        "card.json failed 2 checks (url links[0].url, evidence evidence[0].paths[0]); fix .askfolio/cards/demo-public/card.json, then run: askfolio card check demo-public",
    });
    expect(`${JSON.stringify(document)}${stderr}`).not.toContain("unknown.example.org");
    await writeCard(fx, PROJECT, "{ not json");
    const broken = await buildJson(fx, ["--project", PROJECT]);
    expect(broken.document.projects[0]?.error?.message).toMatch(
      /^card\.json is not valid JSON.*; fix \.askfolio\/cards\/demo-public\/card\.json, then run: askfolio card check demo-public$/,
    );
  });
});

describe("index.md and the card diff", () => {
  test("the example of docs/04 §7 is rendered byte for byte", () => {
    const example = fencedBlocks(readDoc("04-snapshot-and-manifest.md"), "markdown").find((block) =>
      block.startsWith("# Projects of "),
    );
    expect(
      renderIndex("Jane Doe", [
        {
          id: "askfolio",
          title: "Askfolio",
          tier: "public",
          oneLiner: "Self-hostable AI agent for portfolio websites.",
          languages: ["TypeScript"],
          frameworks: ["Node.js", "Convex"],
        },
        {
          id: "billing-engine",
          title: "SaaS billing engine",
          tier: "private",
          oneLiner: "Usage-based billing service",
          languages: ["Go"],
          frameworks: ["PostgreSQL"],
        },
      ]),
    ).toBe(example);
  });

  test("a line without description or stack", () => {
    expect(
      indexLine({
        id: "x",
        title: "  Two\n words ",
        tier: "private",
        oneLiner: null,
        languages: [],
        frameworks: [],
      }),
    ).toBe(
      "- **Two words** (`project:x`, private). Card pending. Stack: Not documented. Card: `projects/x/CARD.md`",
    );
    expect(renderIndex("Jane Doe", [])).toBe("# Projects of Jane Doe\n");
  });

  test("an unchanged card has no diff; a new card is shown in full", () => {
    expect(cardDiff("projects/a/CARD.md", "# A\n", "# A\n")).toEqual([]);
    expect(cardDiff("projects/a/CARD.md", null, "# A\n\nText\n")).toEqual([
      "--- projects/a/CARD.md (none)",
      "+++ projects/a/CARD.md (new)",
      "+# A",
      "+",
      "+Text",
    ]);
    expect(
      cardDiff("p", "# A\n## S\n- a\n- b\n## T\n- c\n", "# B\n## S\n- a\n## T\n- c\n- d\n"),
    ).toEqual([
      "--- p (previous)",
      "+++ p (new)",
      "@@ (start) @@",
      "-# A",
      "+# B",
      "@@ ## S @@",
      "-- b",
      "@@ ## T @@",
      "+- d",
    ]);
  });
});

/** Every file of a directory with its content, for before/after comparisons. */
async function snapshotFiles(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await walk(dir)) {
    if (entry.kind === "file") {
      files[entry.relative.toString("utf8")] = await readFile(entry.absolute, "utf8");
    }
  }
  return files;
}
