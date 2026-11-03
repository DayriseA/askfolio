// `askfolio build` end to end (task 11): a fixture workspace with a public project (an https URL
// mapped to a local repository by the owner's git configuration), a private and a summary-only
// project (local repositories), run in-process through `run` with the AI SDK mock model injected
// (no test reaches a provider) and the external scanners off. Everything lives under os.tmpdir().
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LockFile, ProjectMeta, ResolvedManifest } from "@askfolio/shared";
import { treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import { cardDiff } from "../../src/build/card-diff.js";
import { indexLine, renderIndex } from "../../src/build/index-md.js";
import type { CardJson } from "../../src/cards/schema.js";
import type { CliContext } from "../../src/environment.js";
import { run } from "../../src/main.js";
import { FIXTURE_FILES, validCard, validSummaryOnlyCard } from "../cards/fixture.js";
import { fencedBlocks, readDoc } from "../docs.js";
import { fileUrl, git, tempDir, testEnv } from "../helpers.js";
import { FAKE } from "../scan/fixture.js";

/** Content only the summary-only repository holds: it must never reach the snapshot (rule 8). */
const MARKER = ["SUMMARY", "ONLY", "MARKER", "7f3a"].join("_");
const PUBLIC_URL = "https://git.example.test/jane/demo.git";
const T1 = new Date("2026-10-22T10:00:00.000Z");
const T2 = new Date("2026-10-22T11:00:00.000Z");
const T3 = new Date("2026-10-22T12:00:00.000Z");

const PROFILE = [
  "# Jane Doe",
  "## Summary",
  "Backend engineer. Fixture profile of the build tests.",
  "## Experience",
  "- 2023-now, Example Company, Engineer.",
  "## Skills",
  "TypeScript, testing.",
  "## How I work",
  "Small changes, written decisions.",
  "## Practical",
  "Remote. Contact: the portfolio contact page.",
  "",
].join("\n");

/** The public repository adds languages so that the index stack is truncated to 3 + 3. */
const PUBLIC_FILES: Record<string, string> = {
  ...FIXTURE_FILES,
  "tools/report.py": Array.from({ length: 10 }, (_, i) => `value_${i} = ${i}\n`).join(""),
  "tools/serve.go": "package main\n\nfunc main() {\n}\n\nvar port = 80\n",
  "tools/task.rb": "puts 1\n",
};
const PRIVATE_FILES: Record<string, string> = {
  ...FIXTURE_FILES,
  "src/billing.ts": "export const rate = 2;\n",
};
const SUMMARY_FILES: Record<string, string> = {
  ...FIXTURE_FILES,
  "src/secret-sauce.ts": `export const marker = "${MARKER}";\n`,
};

const IDS = ["demo-public", "demo-private", "demo-summary"] as const;

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function repoWith(files: Record<string, string>): Promise<string> {
  const repo = await tempDir("askfolio-build-repo-");
  await git(repo, "init", "-q", "-b", "main");
  await writeTree(repo, files);
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "init");
  return repo;
}

async function commitFiles(repo: string, files: Record<string, string>): Promise<void> {
  await writeTree(repo, files);
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "change");
}

type Fixture = {
  readonly ws: string;
  readonly repos: { readonly public: string; readonly private: string; readonly summary: string };
  readonly env: Record<string, string>;
  /** Rewrites `askfolio.yaml`; `extra` is appended to the public project's entry. */
  config(options?: { publicFacts?: string[]; privateRef?: string }): Promise<void>;
};

async function fixture(): Promise<Fixture> {
  const ws = await tempDir("askfolio-build-ws-");
  const repos = {
    public: await repoWith(PUBLIC_FILES),
    private: await repoWith(PRIVATE_FILES),
    summary: await repoWith(SUMMARY_FILES),
  };
  await writeTree(ws, { "profile/PROFILE.md": PROFILE });
  const env = await testEnv({
    // The owner's git configuration maps the public https URL to a local repository.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${fileUrl(repos.public)}.insteadOf`,
    GIT_CONFIG_VALUE_0: PUBLIC_URL,
    ASKFOLIO_LLM_BASE_URL: "https://llm.example.test/v1",
    ASKFOLIO_LLM_API_KEY: "test-key-not-a-secret",
    ASKFOLIO_LLM_MODEL: "mock-card-model",
  });
  const config = async (options: { publicFacts?: string[]; privateRef?: string } = {}) => {
    const facts = options.publicFacts ?? ["Used by 3 teams"];
    await writeFile(
      join(ws, "askfolio.yaml"),
      [
        "version: 1",
        "owner:",
        "  name: Jane Doe",
        '  emails: ["jane@janedoe.dev"]',
        "scan:",
        "  tools: { gitleaks: off, trufflehog: off }",
        "projects:",
        "  - id: demo-public",
        "    title: Public demo",
        `    source: ${PUBLIC_URL}`,
        "    tier: public",
        "    card:",
        `      facts: ${JSON.stringify(facts)}`,
        '      links: [{ label: Live demo, url: "https://demo.example.dev" }]',
        "  - id: demo-private",
        "    title: Private demo",
        `    source: ${JSON.stringify(repos.private)}`,
        ...(options.privateRef === undefined ? [] : [`    ref: ${options.privateRef}`]),
        "    tier: private",
        "  - id: demo-summary",
        "    title: Summary demo",
        `    source: ${JSON.stringify(repos.summary)}`,
        "    tier: summary-only",
        "",
      ].join("\n"),
    );
  };
  await config();
  return { ws, repos, env, config };
}

/** Cards the mock model returns, by project id; a function may vary the answer per call. */
type Answers = Record<string, () => string>;

/** `validCard` with a metric whose number the README holds, whatever the computed facts. */
function card(): CardJson {
  return {
    ...validCard(),
    metricsAndFacts: [{ label: "Throughput", value: "120 requests per second" }],
  };
}

const PUBLIC_CARD: CardJson = {
  ...card(),
  stack: {
    languages: ["TypeScript"],
    frameworks: ["Hono", "Vite", "Vitest", "Zod"],
    infrastructure: [],
    tools: [],
  },
};

function defaultAnswers(): Answers {
  return {
    "demo-public": () => JSON.stringify(PUBLIC_CARD),
    "demo-private": () => JSON.stringify({ ...card(), oneLiner: "A private notes service." }),
    "demo-summary": () =>
      JSON.stringify({
        ...validSummaryOnlyCard(),
        metricsAndFacts: card().metricsAndFacts,
        oneLiner: "A summary-only notes tool",
      }),
  };
}

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 50, text: 50, reasoning: 0 },
};

type CallOptions = MockLanguageModelV4["doGenerateCalls"][number];

function projectOf(options: CallOptions): string {
  const text = JSON.stringify(options.prompt);
  const id = IDS.find((candidate) => text.includes(candidate));
  if (id === undefined) throw new Error("mock model: no project id in the prompt");
  return id;
}

/** The mock card model; `calls()` lists the project id of every request. */
function cardModel(answers: Answers = defaultAnswers()) {
  const model = new MockLanguageModelV4({
    provider: "askfolio.chat",
    modelId: "mock-card-model",
    doGenerate: async (options) => {
      const answer = answers[projectOf(options)];
      if (answer === undefined) throw new Error("mock model: no answer for the project");
      return {
        content: [{ type: "text", text: answer() }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: USAGE,
        warnings: [],
      };
    },
  });
  return { model, calls: () => model.doGenerateCalls.map(projectOf) };
}

type BuildRun = { code: number; stdout: string; stderr: string };

async function cliRun(
  fx: Fixture,
  argv: string[],
  model: MockLanguageModelV4,
  now: Date = T1,
): Promise<BuildRun> {
  let stdout = "";
  let stderr = "";
  const context: CliContext = {
    env: fx.env,
    cwd: fx.ws,
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    now: () => now,
  };
  const code = await run(argv, context, { createModel: () => model, sleep: async () => {} });
  return { code, stdout, stderr };
}

const snapshotDir = (fx: Fixture) => join(fx.ws, ".askfolio", "snapshot");
const projectPath = (fx: Fixture, id: string, ...rest: string[]) =>
  join(snapshotDir(fx), "projects", id, ...rest);
const readJson = async <T>(path: string): Promise<T> =>
  JSON.parse(await readFile(path, "utf8")) as T;
const lockOf = (fx: Fixture) => readJson<LockFile>(join(fx.ws, ".askfolio", "lock.json"));
const manifestOf = (fx: Fixture) =>
  readJson<ResolvedManifest>(join(snapshotDir(fx), "manifest.json"));
const metaOf = (fx: Fixture, id: string) => readJson<ProjectMeta>(projectPath(fx, id, "meta.json"));

async function expectValid(fx: Fixture): Promise<void> {
  const validation = await validateSnapshot(snapshotDir(fx), { supportedFormatVersions: [1] });
  expect(validation.ok ? [] : validation.violations).toEqual([]);
}

/** Rule 8: the summary-only content is nowhere under `.askfolio/snapshot` or `.askfolio/work`. */
async function expectNoSummaryContent(fx: Fixture): Promise<void> {
  expect(existsSync(projectPath(fx, "demo-summary", "files"))).toBe(false);
  for (const dir of ["snapshot", "work"]) {
    const root = join(fx.ws, ".askfolio", dir);
    if (!existsSync(root)) continue;
    for (const entry of await walk(root)) {
      if (entry.kind !== "file") continue;
      expect((await readFile(entry.absolute)).includes(MARKER), entry.relative.toString()).toBe(
        false,
      );
    }
  }
  const work = join(fx.ws, ".askfolio", "work");
  expect(existsSync(work) ? await readdir(work) : []).toEqual([]);
}

async function firstBuild(fx: Fixture): Promise<BuildRun> {
  const { model } = cardModel();
  const result = await cliRun(fx, ["build"], model);
  expect(result.code, result.stderr).toBe(0);
  return result;
}

describe("askfolio build (docs/07 §2.5)", () => {
  test("criterion 1: a first build produces a valid snapshot; summary-only files never enter it", async () => {
    const fx = await fixture();
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model);
    expect(result.code, result.stderr).toBe(0);
    expect(calls().sort()).toEqual([...IDS].sort());
    await expectValid(fx);

    // Pins are resolved by the build and said so.
    expect(result.stdout).toMatch(/^· demo-public: main → [0-9a-f]{10} \(pinned\)$/m);
    expect(result.stdout).toMatch(
      /^demo-public {4}files ✔ \d+ files, [\d.]+ (?:B|KiB|MiB) {3}card ✔ regenerated \(card-public@2\)$/m,
    );
    expect(result.stdout).toMatch(
      /^demo-summary {3}files ✔ \(dropped, summary-only\) {3}card ✔ regenerated \(card-summary-only@2\)$/m,
    );
    expect(result.stdout).toContain("--- projects/demo-public/CARD.md (none)");
    expect(result.stdout).toContain("+++ projects/demo-public/CARD.md (new)");
    expect(result.stdout).toContain(
      "3 cards changed. Review them, then run: askfolio push --target <target>",
    );

    // Rule 8 (AGENTS.md): no files/ for summary-only, its content nowhere, work/ empty.
    await expectNoSummaryContent(fx);
    expect((await readdir(projectPath(fx, "demo-summary"))).sort()).toEqual([
      "CARD.md",
      "meta.json",
    ]);
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "billing.ts"))).toBe(true);
    expect(existsSync(projectPath(fx, "demo-public", "files", "tools", "report.py"))).toBe(true);

    // meta.json: the URL for public only, no local path anywhere.
    expect((await metaOf(fx, "demo-public")).source).toEqual({ kind: "git", url: PUBLIC_URL });
    expect((await metaOf(fx, "demo-private")).source).toEqual({ kind: "local", url: null });
    expect((await metaOf(fx, "demo-summary")).source).toEqual({ kind: "local", url: null });
    for (const id of ["demo-private", "demo-summary"]) {
      const text = await readFile(projectPath(fx, id, "meta.json"), "utf8");
      expect(text).not.toContain(JSON.stringify(fx.repos.private).slice(1, -1));
      expect(text).not.toContain(JSON.stringify(fx.repos.summary).slice(1, -1));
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
      expect(entry?.cardModel).toBe("mock-card-model");
      expect(entry?.cardSource).toBe("api");
      expect(entry?.builtAt).toBe("2026-10-22T10:00:00Z");
    }

    // Provenance (docs/04 §6.4, §3.1, docs/07 §2.5): every card written through the API.
    for (const project of manifest.projects) {
      const meta = await metaOf(fx, project.id);
      expect([meta.cardSource, meta.cardModel]).toEqual(["api", "mock-card-model"]);
      const card = await readFile(projectPath(fx, project.id, "CARD.md"), "utf8");
      expect(card.split("\n")[2]).toBe(
        `> Card generated by the model \`mock-card-model\` following the public prompt \`${project.cardPromptVersion}\`. Tier: ${project.tier}.`,
      );
      const record = JSON.parse(
        await readFile(join(fx.ws, ".askfolio", "reports", `${project.id}.card.json`), "utf8"),
      );
      expect(record).toMatchObject({
        cardKey: lock.projects[project.id]?.cardKey,
        cardModel: "mock-card-model",
        cardSource: "api",
      });
    }
    expect(await readFile(join(snapshotDir(fx), "profile", "PROFILE.md"), "utf8")).toBe(PROFILE);
  });

  test("criterion 2: a second build makes no LLM call and reuses every project", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const before = {
      manifest: await manifestOf(fx),
      lock: await readFile(join(fx.ws, ".askfolio", "lock.json"), "utf8"),
      index: await readFile(join(snapshotDir(fx), "index.md"), "utf8"),
    };
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual([]);
    for (const id of IDS) expect(result.stdout).toMatch(new RegExp(`^${id} +reused$`, "m"));
    expect(result.stdout).toContain("0 cards changed. Run: askfolio push --target <target>");
    const after = await manifestOf(fx);
    expect(after.builtAt).toBe("2026-10-22T11:00:00Z");
    expect({ ...after, builtAt: null }).toEqual({ ...before.manifest, builtAt: null });
    expect(await readFile(join(fx.ws, ".askfolio", "lock.json"), "utf8")).toBe(before.lock);
    expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).toBe(before.index);
    await expectValid(fx);
  });

  test("criterion 3: a card.facts change regenerates one card; a commit bump reruns both stages", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const lock1 = await lockOf(fx);
    const card1 = await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8");

    await fx.config({ publicFacts: ["Used by 4 teams"] });
    const facts = cardModel();
    const changed = await cliRun(fx, ["--json", "build"], facts.model, T2);
    expect(changed.code, changed.stderr).toBe(0);
    expect(facts.calls()).toEqual(["demo-public"]);
    const document = JSON.parse(changed.stdout) as {
      projects: { id: string; status: string; filesRebuilt: boolean; cardRebuilt: boolean }[];
      cardsChanged: string[];
    };
    const reused = { status: "reused", filesRebuilt: false, cardRebuilt: false, cardSource: "api" };
    expect(document.projects).toEqual([
      {
        id: "demo-public",
        status: "built",
        filesRebuilt: false,
        cardRebuilt: true,
        cardSource: "api",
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
      "@@ ## Metrics and facts @@",
      "-- Used by 3 teams",
      "+- Used by 4 teams",
    ]);
    await expectValid(fx);

    // A new commit, pinned by project update: both stages of that project only.
    await commitFiles(fx.repos.private, { "src/extra.ts": "export const extra = 1;\n" });
    expect((await cliRun(fx, ["project", "update", "demo-private"], cardModel().model)).code).toBe(
      0,
    );
    const bump = cardModel();
    const bumped = await cliRun(fx, ["--json", "build"], bump.model, T3);
    expect(bumped.code, bumped.stderr).toBe(0);
    expect(bump.calls()).toEqual(["demo-private"]);
    expect((JSON.parse(bumped.stdout) as typeof document).projects).toEqual([
      { id: "demo-public", ...reused },
      {
        id: "demo-private",
        status: "built",
        filesRebuilt: true,
        cardRebuilt: true,
        cardSource: "api",
      },
      { id: "demo-summary", ...reused },
    ]);
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "extra.ts"))).toBe(true);
    await expectValid(fx);
  });

  test("a summary-only card change filters the files again in work/ only", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const lock1 = await lockOf(fx);
    const yaml = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    await writeFile(
      join(fx.ws, "askfolio.yaml"),
      yaml.replace("    title: Summary demo\n", "    title: Summary demo, renamed\n"),
    );
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual(["demo-summary"]);
    expect(result.stdout).toMatch(/^demo-summary +files ✔ \(dropped, summary-only\) +card ✔/m);
    expect((await lockOf(fx)).projects["demo-summary"]?.filesHash).toBe(
      lock1.projects["demo-summary"]?.filesHash,
    );
    await expectNoSummaryContent(fx);
    await expectValid(fx);
  });

  test("criterion 4: --no-cards makes no LLM call and marks the projects needing a card", async () => {
    const fx = await fixture();
    const first = cardModel();
    const pending = await cliRun(fx, ["build", "--no-cards"], first.model);
    expect(pending.code, pending.stderr).toBe(0);
    expect(first.calls()).toEqual([]);
    const lock = await lockOf(fx);
    for (const id of IDS) {
      expect(lock.projects[id]?.cardPending).toBe(true);
      expect(lock.projects[id]?.cardSource).toBe("none");
      expect([(await metaOf(fx, id)).cardSource, (await metaOf(fx, id)).cardModel]).toEqual([
        "none",
        "unbuilt",
      ]);
    }
    expect(lock.configSha256).not.toBe("0".repeat(64));
    expect(await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8")).toBe(
      "# Public demo\n\n> Card pending: run askfolio build to generate it. Tier: public.\n",
    );
    expect(await readFile(join(snapshotDir(fx), "index.md"), "utf8")).toContain(
      "(`project:demo-public`, public). Card pending. Stack:",
    );
    await expectValid(fx);
    await expectNoSummaryContent(fx);

    const second = cardModel();
    const built = await cliRun(fx, ["build"], second.model, T2);
    expect(built.code, built.stderr).toBe(0);
    expect(second.calls().sort()).toEqual([...IDS].sort());
    for (const id of IDS) {
      expect((await lockOf(fx)).projects[id]?.cardPending).toBe(false);
      expect((await lockOf(fx)).projects[id]?.cardSource).toBe("api");
    }

    // A card input changes: --no-cards keeps the previous card and marks the project pending.
    await fx.config({ publicFacts: ["Used by 5 teams"] });
    const card = await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8");
    const third = cardModel();
    const kept = await cliRun(fx, ["build", "--no-cards"], third.model, T3);
    expect(kept.code, kept.stderr).toBe(0);
    expect(third.calls()).toEqual([]);
    expect(kept.stdout).toMatch(/^demo-public +reused {3}card · pending \(--no-cards\)$/m);
    expect((await lockOf(fx)).projects["demo-public"]?.cardPending).toBe(true);
    expect((await lockOf(fx)).projects["demo-public"]?.cardSource).toBe("api");
    expect((await lockOf(fx)).projects["demo-private"]?.cardPending).toBe(false);
    expect(await readFile(projectPath(fx, "demo-public", "CARD.md"), "utf8")).toBe(card);
    await expectValid(fx);
  });

  test("criterion 5: a CARD.md edited by hand fails that project with the exact message", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const lock1 = await lockOf(fx);
    const cardPath = projectPath(fx, "demo-public", "CARD.md");
    const edited = `${await readFile(cardPath, "utf8")}Edited by hand.\n`;
    await writeFile(cardPath, edited);
    await commitFiles(fx.repos.private, { "src/extra.ts": "export const extra = 1;\n" });
    expect((await cliRun(fx, ["project", "update", "demo-private"], cardModel().model)).code).toBe(
      0,
    );

    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain(
      "demo-public: projects/demo-public was modified by hand; run askfolio build --project demo-public --force",
    );
    expect(result.stderr).toContain("✖ snapshot_invalid");
    expect(result.stdout).toMatch(/^demo-public +✖ snapshot_invalid$/m);
    expect(result.stdout).toMatch(/^demo-private +files ✔ .*card ✔ regenerated/m);
    expect(calls()).toEqual(["demo-private"]);
    expect(await readFile(cardPath, "utf8")).toBe(edited);
    expect((await lockOf(fx)).projects["demo-public"]).toEqual(lock1.projects["demo-public"]);

    const forced = cardModel();
    const fixed = await cliRun(
      fx,
      ["build", "--project", "demo-public", "--force"],
      forced.model,
      T3,
    );
    expect(fixed.code, fixed.stderr).toBe(0);
    expect(forced.calls()).toEqual(["demo-public"]);
    expect(await readFile(cardPath, "utf8")).not.toBe(edited);
    await expectValid(fx);
  });

  test("criterion 6: a secret fails its project with exit 5, the others still build", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const before = {
      lock: await lockOf(fx),
      dir: await snapshotFiles(projectPath(fx, "demo-private")),
    };
    await commitFiles(fx.repos.private, {
      "src/config.ts": `export const key = "${FAKE["aws-access-key-id"]}";\n`,
    });
    expect((await cliRun(fx, ["project", "update", "demo-private"], cardModel().model)).code).toBe(
      0,
    );
    const pinnedLock = await lockOf(fx);
    // The public project's card fails too (exit 6): the secret has priority.
    await fx.config({ publicFacts: ["Used by 6 teams"] });
    const answers = defaultAnswers();
    answers["demo-public"] = () => "not json";
    const { model, calls } = cardModel(answers);
    const result = await cliRun(fx, ["--json", "build"], model, T2);
    expect(result.code).toBe(5);
    expect(calls()).toEqual(["demo-public", "demo-public"]);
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
    const fx = await fixture();
    const answers = defaultAnswers();
    answers["demo-summary"] = () => "{}";
    const { model } = cardModel(answers);
    const result = await cliRun(fx, ["build"], model);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain("demo-summary: card for demo-summary failed");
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

  test("criterion 7: index.md lines match docs/04 §7 (golden)", async () => {
    const fx = await fixture();
    await firstBuild(fx);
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

  test("criterion 8: project remove regenerates index.md and manifest.json without LLM call", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["project", "remove", "demo-private"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual([]);
    expect(result.stdout).toContain("regenerated .askfolio/snapshot/index.md and manifest.json");
    const index = await readFile(join(snapshotDir(fx), "index.md"), "utf8");
    expect(index).not.toContain("demo-private");
    expect(index.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(2);
    const manifest = await manifestOf(fx);
    expect(manifest.builtAt).toBe("2026-10-22T11:00:00Z");
    expect(manifest.projects.map((project) => project.id)).toEqual(["demo-public", "demo-summary"]);
    await expectValid(fx);
  });

  test("criterion 9: --json writes the document of §2.5", async () => {
    const fx = await fixture();
    const { model } = cardModel();
    const result = await cliRun(fx, ["--json", "build"], model);
    expect(result.code, result.stderr).toBe(0);
    const document = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(Object.keys(document)).toEqual([
      "cards",
      "projects",
      "cardsChanged",
      "notes",
      "snapshot",
    ]);
    expect(document.cards).toBe("api");
    expect(document.snapshot).toBe(".askfolio/snapshot");
    expect(document.cardsChanged).toEqual([...IDS]);
    expect(document.notes).toEqual(
      IDS.map((id) =>
        expect.stringMatching(new RegExp(`^· ${id}: main → [0-9a-f]{10} \\(pinned\\)$`)),
      ),
    );
    expect(document.projects).toEqual(
      IDS.map((id) => ({
        id,
        status: "built",
        filesRebuilt: true,
        cardRebuilt: true,
        cardSource: "api",
      })),
    );
  });

  test("a ref changed in askfolio.yaml re-pins the project and says so", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    await git(fx.repos.private, "switch", "-q", "-c", "next");
    await commitFiles(fx.repos.private, { "src/next.ts": "export const next = 1;\n" });
    await fx.config({ privateRef: "next" });
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build", "--project", "demo-private"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^· demo-private: ref changed in askfolio\.yaml \(main → next\); next → [0-9a-f]{10} \(pinned\)$/m,
    );
    expect(calls()).toEqual(["demo-private"]);
    expect(result.stdout).not.toMatch(/^demo-public/m);
    const lock = await lockOf(fx);
    expect(lock.projects["demo-private"]?.ref).toBe("next");
    expect(existsSync(projectPath(fx, "demo-private", "files", "src", "next.ts"))).toBe(true);
    await expectValid(fx);
  });

  test("--no-cards replaces a previous card whose provenance line disagrees with meta.json", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    // A card written before task 30: the old line, its directory intact for lock.json.
    const path = projectPath(fx, "demo-private", "CARD.md");
    const lines = (await readFile(path, "utf8")).split("\n");
    lines[2] =
      "> Card generated with the public prompt `card-private@2` and reviewed by the owner. Tier: private.";
    await writeFile(path, lines.join("\n"));
    const lockPath = join(fx.ws, ".askfolio", "lock.json");
    const lock = await lockOf(fx);
    const entry = lock.projects["demo-private"];
    if (entry === undefined) throw new Error("no lock entry for demo-private");
    entry.dirHash = await treeHash(projectPath(fx, "demo-private"));
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);

    // The files change, so the card stage is due; --no-cards cannot keep that card.
    await git(fx.repos.private, "switch", "-q", "-c", "next");
    await commitFiles(fx.repos.private, { "src/next.ts": "export const next = 1;\n" });
    await fx.config({ privateRef: "next" });
    const { model, calls } = cardModel();
    const result = await cliRun(
      fx,
      ["build", "--no-cards", "--project", "demo-private"],
      model,
      T2,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(
      "# Private demo\n\n> Card pending: run askfolio build to generate it. Tier: private.\n",
    );
    const after = (await lockOf(fx)).projects["demo-private"];
    expect([after?.cardPending, after?.cardSource, after?.cardModel]).toEqual([
      true,
      "none",
      "unbuilt",
    ]);
    await expectValid(fx);
  });

  describe("a project directory written before task 30 (no cardSource, the review line)", () => {
    const OLD_LINE = (tier: string) =>
      `> Card generated with the public prompt \`card-${tier}@2\` and reviewed by the owner. Tier: ${tier}.`;

    /** Turns every project of a first build into a pre-task-30 directory, intact for lock.json. */
    async function makePreTask30(fx: Fixture): Promise<void> {
      const lockPath = join(fx.ws, ".askfolio", "lock.json");
      const lock = JSON.parse(await readFile(lockPath, "utf8"));
      for (const id of IDS) {
        const metaPath = projectPath(fx, id, "meta.json");
        const meta = JSON.parse(await readFile(metaPath, "utf8"));
        delete meta.cardSource;
        await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
        const cardPath = projectPath(fx, id, "CARD.md");
        const lines = (await readFile(cardPath, "utf8")).split("\n");
        lines[2] = OLD_LINE(meta.tier);
        await writeFile(cardPath, lines.join("\n"));
        lock.projects[id].dirHash = await treeHash(projectPath(fx, id));
        delete lock.projects[id].cardSource;
      }
      await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }

    test("build --no-cards gives each untouched project the placeholder; the snapshot validates", async () => {
      const fx = await fixture();
      await firstBuild(fx);
      const files = await readFile(projectPath(fx, "demo-public", "files", "README.md"), "utf8");
      await makePreTask30(fx);
      const { model, calls } = cardModel();
      const result = await cliRun(fx, ["build", "--no-cards"], model, T2);
      expect(result.code, result.stderr).toBe(0);
      expect(calls()).toEqual([]);
      expect(result.stdout).toMatch(
        /^demo-public +files · unchanged {3}card · pending \(--no-cards\)$/m,
      );
      const lock = await lockOf(fx);
      for (const id of IDS) {
        const card = await readFile(projectPath(fx, id, "CARD.md"), "utf8");
        expect(card.split("\n")[2]).toMatch(/^> Card pending: run askfolio build to generate it\./);
        expect((await metaOf(fx, id)).cardSource).toBe("none");
        expect(lock.projects[id]?.cardPending).toBe(true);
      }
      // The files were reused, not rebuilt.
      expect(await readFile(projectPath(fx, "demo-public", "files", "README.md"), "utf8")).toBe(
        files,
      );
      await expectValid(fx);
      await expectNoSummaryContent(fx);
    });

    test("a default build writes each card again through the API; the snapshot validates", async () => {
      const fx = await fixture();
      await firstBuild(fx);
      await makePreTask30(fx);
      const { model, calls } = cardModel();
      const result = await cliRun(fx, ["build"], model, T2);
      expect(result.code, result.stderr).toBe(0);
      expect(calls().sort()).toEqual([...IDS].sort());
      expect(result.stdout).toMatch(/^demo-public +files · unchanged {3}card ✔ regenerated/m);
      for (const id of IDS) {
        expect((await metaOf(fx, id)).cardSource).toBe("api");
        expect((await lockOf(fx)).projects[id]?.cardSource).toBe("api");
      }
      await expectValid(fx);
      await expectNoSummaryContent(fx);
    });
  });

  test("an unknown --project id exits 3", async () => {
    const fx = await fixture();
    const result = await cliRun(fx, ["build", "--project", "nope"], cardModel().model);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('unknown project id "nope"');
  });
});

describe("askfolio build: reuse paths and recovery (review)", () => {
  test("a filesKey change that keeps the files keeps every card (card · unchanged)", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const yaml = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    await writeFile(
      join(fx.ws, "askfolio.yaml"),
      yaml.replace("scan:\n", 'defaults:\n  exclude: ["**/*.matches-nothing"]\nscan:\n'),
    );
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual([]);
    expect(result.stdout).toMatch(/^demo-public +files ✔ \d+ files, .* {3}card · unchanged$/m);
    expect(result.stdout).toMatch(
      /^demo-summary +files ✔ \(dropped, summary-only\) {3}card · unchanged$/m,
    );
    expect(result.stdout).toContain("0 cards changed.");
    await expectNoSummaryContent(fx);
    await expectValid(fx);
  });

  test("a deleted card record makes that card be generated again", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    await rm(join(fx.ws, ".askfolio", "reports", "demo-public.card.json"));
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(calls()).toEqual(["demo-public"]);
    expect(existsSync(join(fx.ws, ".askfolio", "reports", "demo-public.card.json"))).toBe(true);
    await expectValid(fx);
  });

  test("a directory left at its backup path by an interrupted build is restored", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    await rename(
      projectPath(fx, "demo-public"),
      join(fx.ws, ".askfolio", "work", "demo-public.previous"),
    );
    const { model, calls } = cardModel();
    const result = await cliRun(fx, ["build"], model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("restoring projects/demo-public/ after an interrupted build");
    expect(calls()).toEqual([]);
    expect(result.stdout).toMatch(/^demo-public +reused$/m);
    expect(existsSync(join(fx.ws, ".askfolio", "work", "demo-public.previous"))).toBe(false);
    await expectValid(fx);
  });

  test("a project directory not declared in askfolio.yaml is announced, then deleted", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    await writeTree(projectPath(fx, "stray"), { "CARD.md": "# Stray\n" });
    const result = await cliRun(fx, ["build"], cardModel().model, T2);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      "warning: deleting projects/stray/ of the snapshot: stray is not in askfolio.yaml",
    );
    expect(result.stdout).toContain("removed projects/stray/ (not in askfolio.yaml)");
    expect(existsSync(projectPath(fx, "stray"))).toBe(false);
    await expectValid(fx);
  });

  test("what a crashed build left in work/ is deleted at the start, backups aside", async () => {
    const fx = await fixture();
    await firstBuild(fx);
    const work = join(fx.ws, ".askfolio", "work");
    // A summary-only build interrupted after its files stage, and a stray index draft.
    await writeTree(join(work, "demo-summary"), {
      "files/src/secret-sauce.ts": SUMMARY_FILES["src/secret-sauce.ts"] ?? "",
    });
    await writeTree(work, { "index.md": "# draft\n" });
    const result = await cliRun(fx, ["build", "--project", "demo-public"], cardModel().model, T2);
    expect(result.code, result.stderr).toBe(0);
    await expectNoSummaryContent(fx);
    await expectValid(fx);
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
