// A removed `scan.allow` entry takes effect at the next build (task 52, S102 (d), docs/04 §5.4):
// `lock.json` records the findings the scans of each project's files and card accepted, and a build
// that keeps those files or that card without scanning them applies the current allowlist to the
// record, for a project it selected or not, without fetching anything. Every test of the rule runs
// on a second build, after a first one that succeeded. Everything runs on a local workspace under
// os.tmpdir(); no network, no model.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type LockFile, LockFileSchema } from "@askfolio/shared";
import { treeHash } from "@askfolio/shared/node";
import { describe, expect, test } from "vitest";
import type { CardJson } from "../../src/cards/schema.js";
import type { ScannerRunner } from "../../src/scan/index.js";
import { fingerprintOf } from "../../src/scan/index.js";
import {
  commitFiles,
  gitAt,
  IDS,
  type Id,
  localWorkspace,
  passingCard,
  readJson,
  T1,
  type Workspace,
  writeCard,
} from "../cards/local/fixture.js";
import { cli, tempDir } from "../helpers.js";
import { trufflehogLine } from "../scan/fixture.js";

const ADDRESS = "someone@other-domain.dev";
const FP = fingerprintOf(ADDRESS);
const FILE = "docs/contact.md";
const CONTACT = `# Contact\n\nWrite to ${ADDRESS}.\n`;

const allowLine = (id: string, path: string, fingerprint = FP, rule = "builtin:email") =>
  `    - { target: ${id}, path: ${path}, rule: "${rule}", fingerprint: ${JSON.stringify(fingerprint)}, reason: Approved by the owner }`;

async function readLock(fx: Workspace): Promise<LockFile> {
  return LockFileSchema.parse(JSON.parse(await readFile(fx.state("lock.json"), "utf8")));
}

async function pushDryRun(fx: Workspace) {
  const target = join(await tempDir("askfolio-allow-target-"), "snapshot");
  return fx.run(["push", "--target", `local:${target}`, "--dry-run"]);
}

/** Prepares every project, writes its card and builds; the build must pass. */
async function buildAll(fx: Workspace, cards: Partial<Record<Id, CardJson>> = {}): Promise<void> {
  const prepare = await fx.run(["card", "prepare", ...IDS]);
  expect(prepare.code, prepare.stdout + prepare.stderr).toBe(0);
  for (const id of IDS) await writeCard(fx, id, cards[id] ?? passingCard(id));
  const build = await fx.run(["build"]);
  expect(build.code, build.stdout + build.stderr).toBe(0);
}

/**
 * Deletes the clone of `id` in the cache: a build that fetched or filtered the project again
 * would write it back.
 */
async function dropCache(fx: Workspace, id: Id): Promise<void> {
  await rm(fx.state("cache", `${id}.git`), { recursive: true, force: true });
}

/** A workspace whose `id` repository holds `FILE` with an address, accepted by an entry. */
async function withAcceptedFile(id: Id): Promise<Workspace> {
  const fx = await localWorkspace({ allow: [allowLine(id, FILE)] });
  await commitFiles(fx.repos[id], { [FILE]: CONTACT });
  return fx;
}

const TOKEN_FILE = "config/slack.txt";

/**
 * A workspace built once with `scan.tools.trufflehog: auto` and an injected trufflehog that reports
 * `raw` in `TOKEN_FILE` of demo-public whenever the scanned directory holds it, accepted by an
 * entry; `run` passes the runner, `tools` sets the scanner's mode in `askfolio.yaml`.
 */
async function trufflehogWorkspace(raw: string) {
  const runner: ScannerRunner = async (command, args) => {
    if (command !== "trufflehog") return null;
    const dir = args[1] ?? "";
    const found = existsSync(join(dir, ...TOKEN_FILE.split("/")));
    return {
      code: found ? 183 : 0,
      stdout: found ? `${trufflehogLine(join(dir, TOKEN_FILE), 1, "Slack", raw)}\n` : "",
    };
  };
  const entry = allowLine("demo-public", TOKEN_FILE, fingerprintOf(raw), "trufflehog:Slack");
  const fx = await localWorkspace({ allow: [entry] });
  await commitFiles(fx.repos["demo-public"], { [TOKEN_FILE]: "token: see the vault\n" });
  const tools = async (mode: "auto" | "off") => {
    const path = join(fx.ws, "askfolio.yaml");
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replace(/tools: \{[^}]*\}/, `tools: { gitleaks: off, trufflehog: ${mode} }`),
    );
  };
  const run = (argv: string[]) =>
    cli(argv, { cwd: fx.ws, env: fx.env, now: T1, services: { scannerRunner: runner } });
  await tools("auto");
  expect((await run(["card", "prepare", ...IDS])).code).toBe(0);
  for (const id of IDS) await writeCard(fx, id, passingCard(id));
  const first = await run(["build"]);
  expect(first.code, first.stdout + first.stderr).toBe(0);
  return { fx, run, tools };
}

describe("an entry removed for a file of a project (acceptance 1)", () => {
  test("fails the next build of that project, reused, without fetching it; the entry put back lets it pass", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    const lock = await readLock(fx);
    expect(lock.projects["demo-public"]?.scans?.files.allowed).toEqual([
      { path: FILE, line: 3, rule: "builtin:email", fingerprint: FP },
    ]);
    // A second build reuses everything and fetches nothing.
    await dropCache(fx, "demo-public");
    const second = await fx.run(["build"]);
    expect(second.code, second.stderr).toBe(0);
    expect(second.stdout).toMatch(/^demo-public +reused$/m);

    await fx.config({});
    const third = await fx.run(["build", "--project", "demo-public"]);
    expect(third.code).toBe(5);
    expect(third.stdout).toMatch(/^demo-public +✖ secrets_found$/m);
    // The message and the report of the project's own scan.
    expect(third.stdout).toContain("✖ secret scan failed for demo-public (1 finding)");
    // A recorded finding keeps no preview: the report shows the elision mark alone.
    expect(third.stdout).toContain(`${FILE}:3  builtin:email  ${FP}  …`);
    expect(third.stdout).toContain(
      `  - { target: demo-public, path: ${FILE}, rule: "builtin:email", fingerprint: ${FP}, reason: "<why>" }`,
    );
    expect(third.stderr).toContain(
      "demo-public: secret scan failed for demo-public: 1 finding; see .askfolio/reports/demo-public.secrets.json",
    );
    expect(third.stdout + third.stderr).not.toContain(ADDRESS);
    const report = await readJson<{ passed: boolean; findings: { path: string }[] }>(
      fx.state("reports", "demo-public.secrets.json"),
    );
    expect(report.passed).toBe(false);
    expect(report.findings.map((finding) => finding.path)).toEqual([FILE]);
    expect(existsSync(fx.state("cache", "demo-public.git"))).toBe(false);
    // The project keeps its lock entry, with its record.
    expect((await readLock(fx)).projects["demo-public"]).toEqual(lock.projects["demo-public"]);

    // Adding the entry back: the next build passes.
    await fx.config({ allow: [allowLine("demo-public", FILE)] });
    const fourth = await fx.run(["build"]);
    expect(fourth.code, fourth.stderr).toBe(0);
    expect(fourth.stdout).toMatch(/^demo-public +reused$/m);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("fails a build that did not select the project, naming it and what to run", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    await fx.config({});
    const build = await fx.run(["build", "--project", "demo-private"]);
    expect(build.code).toBe(5);
    expect(build.stdout).toMatch(/^demo-private +reused$/m);
    expect(build.stderr).toContain(
      "demo-public (not selected, kept from the previous build): secret scan failed for demo-public: 1 finding; see .askfolio/reports/demo-public.secrets.json; then run: askfolio build --project demo-public",
    );
    expect((await pushDryRun(fx)).code).toBe(10);
  });

  test("fails a build that did not select the project when its lock entry is no longer current (review 2)", async () => {
    for (const id of ["demo-public", "demo-summary"] as const) {
      const fx = await withAcceptedFile(id);
      await buildAll(fx);
      // A new title of demo-public makes its card key stale; the directory kept is unchanged.
      await fx.config({ publicTitle: "Renamed demo" });
      const build = await fx.run(["build", "--project", "demo-private"]);
      expect(build.code, id).toBe(5);
      expect(build.stderr).toContain(
        `secret scan failed for ${id}: 1 finding; see .askfolio/reports/${id}.secrets.json`,
      );
    }
  });

  test("holds for a summary-only project, whose files no directory keeps", async () => {
    const fx = await withAcceptedFile("demo-summary");
    await buildAll(fx);
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(false);
    await dropCache(fx, "demo-summary");
    await fx.config({});
    for (const argv of [["build"], ["build", "--project", "demo-public"]]) {
      const build = await fx.run(argv);
      expect(build.code).toBe(5);
      expect(build.stderr).toContain(
        "secret scan failed for demo-summary: 1 finding; see .askfolio/reports/demo-summary.secrets.json",
      );
    }
    expect(existsSync(fx.state("cache", "demo-summary.git"))).toBe(false);
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);
  });

  test("holds when the files are kept under a new card, and when a new commit keeps the card", async () => {
    // Files kept, card taken again (an override changed): the files' record is re-checked.
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    await fx.config({ publicFacts: ["Used by 4 teams"] });
    const prepare = await fx.run(["card", "prepare", "demo-public"]);
    expect(prepare.code).toBe(5);
    await fx.config({ publicFacts: ["Used by 4 teams"], allow: [allowLine("demo-public", FILE)] });
    expect((await fx.run(["card", "prepare", "demo-public"])).code).toBe(0);
    await writeCard(fx, "demo-public", passingCard("demo-public"));
    await fx.config({ publicFacts: ["Used by 4 teams"] });
    const build = await fx.run(["build", "--project", "demo-public"]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain("secret scan failed for demo-public: 1 finding");
  });

  test("a fingerprint * entry removed takes effect the same way", async () => {
    const fx = await localWorkspace({ allow: [allowLine("demo-public", FILE, "*")] });
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT });
    await buildAll(fx);
    // The specific entry still accepts it; no entry does not.
    await fx.config({ allow: [allowLine("demo-public", FILE)] });
    expect((await fx.run(["build"])).code).toBe(0);
    await fx.config({});
    const build = await fx.run(["build"]);
    expect(build.code).toBe(5);
    expect(build.stdout).toContain("✖ secret scan failed for demo-public (1 finding)");
  });

  test("an entry at a path the notes share with a repository file serves the files scan: removed, it fails the next build", async () => {
    // The notes do not hold the address: only the repository file needs the entry (task 49,
    // review fixes, item 4).
    const fx = await localWorkspace({ allow: [allowLine("demo-public", FILE)], publicNotes: FILE });
    await mkdir(join(fx.ws, "docs"));
    await writeFile(join(fx.ws, "docs", "contact.md"), "# Demo\n\nBuilt during a course.\n");
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT });
    await buildAll(fx);
    await fx.config({ publicNotes: FILE });
    const build = await fx.run(["build"]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain(
      "demo-public: secret scan failed for demo-public: 1 finding; see .askfolio/reports/demo-public.secrets.json",
    );
    expect(build.stderr).not.toContain("owner notes");
  });

  test("a finding of an external scanner: its entry removed fails the next build, the scanner turned off too, until a scan replaces the record", async () => {
    const RAW = "xoxb-not-a-real-token-but-reported";
    const tf = await trufflehogWorkspace(RAW);
    const { fx, run, tools } = tf;
    expect((await readLock(fx)).projects["demo-public"]?.scans?.files.scanners.trufflehog).toBe(
      "ran",
    );
    await fx.config({});
    await tools("auto");
    const second = await run(["build"]);
    expect(second.code).toBe(5);
    expect(second.stdout).toContain(`${TOKEN_FILE}:1  trufflehog:Slack  ${fingerprintOf(RAW)}  …`);
    expect(second.stdout + second.stderr).not.toContain(RAW);
    // Turning the scanner off does not withdraw the block: the record still holds the finding.
    await tools("off");
    const third = await run(["build"]);
    expect(third.code).toBe(5);
    expect(third.stdout).toContain(`${TOKEN_FILE}:1  trufflehog:Slack`);
    expect((await pushDryRun(fx)).code).toBe(10);
    // A scan of the files replaces the record: --force runs the files stage without the scanner.
    const forced = await run(["build", "--force"]);
    expect(forced.code, forced.stdout + forced.stderr).toBe(0);
    expect((await readLock(fx)).projects["demo-public"]?.scans?.files.allowed).toEqual([]);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("a match of four characters: nothing of it in lock.json, nor in what a re-check prints", async () => {
    const RAW = "Zq9x";
    const { fx, run, tools } = await trufflehogWorkspace(RAW);
    const lock = await readFile(fx.state("lock.json"), "utf8");
    expect(lock).toContain(fingerprintOf(RAW));
    expect(lock).not.toContain(RAW);
    await fx.config({});
    await tools("auto");
    const build = await run(["build"]);
    expect(build.code).toBe(5);
    expect(build.stdout + build.stderr).not.toContain(RAW);
    expect(await readFile(fx.state("reports", "demo-public.secrets.json"), "utf8")).not.toContain(
      RAW,
    );
    expect(await readFile(fx.state("lock.json"), "utf8")).not.toContain(RAW);
  });
});

describe("an entry removed for CARD.md (acceptance 1)", () => {
  const cardWithAddress = (): CardJson => {
    const card = passingCard("demo-public");
    return {
      ...card,
      architecture: `${card.architecture}\n\nQuestions about the design go to ${ADDRESS}.`,
    } as CardJson;
  };
  const cardEntry = allowLine("demo-public", "CARD.md");

  test("fails the next build of that project, reused, and of a build that did not select it", async () => {
    const fx = await localWorkspace({ allow: [cardEntry] });
    await buildAll(fx, { "demo-public": cardWithAddress() });
    expect((await readLock(fx)).projects["demo-public"]?.scans?.card?.allowed).toHaveLength(1);
    await fx.config({});
    const selected = await fx.run(["build", "--project", "demo-public"]);
    expect(selected.code).toBe(5);
    expect(selected.stdout).toContain("✖ secret scan failed for demo-public (1 finding)");
    expect(selected.stdout).toContain(
      `  - { target: demo-public, path: CARD.md, rule: "builtin:email", fingerprint: ${FP}, reason: "<why>" }`,
    );
    expect(selected.stderr).toContain(
      "demo-public: secret scan failed for demo-public (CARD.md): 1 finding; see .askfolio/reports/demo-public.card.secrets.json",
    );
    const other = await fx.run(["build", "--project", "demo-private"]);
    expect(other.code).toBe(5);
    expect(other.stderr).toContain(
      "demo-public (not selected, kept from the previous build): secret scan failed for demo-public (CARD.md): 1 finding; see .askfolio/reports/demo-public.card.secrets.json; then run: askfolio build --project demo-public",
    );
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "demo-public: scan.allow no longer accepts 1 finding of its CARD.md that its last build accepted; run: askfolio build, which reports them (.askfolio/reports/demo-public.card.secrets.json)",
    );

    await fx.config({ allow: [cardEntry] });
    expect((await fx.run(["build", "--project", "demo-private"])).code).toBe(0);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("a project not selected whose lock entry is no longer current is re-checked too (review 2)", async () => {
    const fx = await localWorkspace({ allow: [cardEntry] });
    await buildAll(fx, { "demo-public": cardWithAddress() });
    // A new title makes the card key stale: the directory kept is still the one recorded.
    await fx.config({ publicTitle: "Renamed demo" });
    const build = await fx.run(["build", "--project", "demo-private"]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain(
      "demo-public (not selected, kept from the previous build): secret scan failed for demo-public (CARD.md): 1 finding; see .askfolio/reports/demo-public.card.secrets.json; then run: askfolio build --project demo-public",
    );
    expect(build.stdout).not.toContain("Run: askfolio push");
  });

  test("holds when a new commit keeps the card: the files are scanned, the card's record re-checked", async () => {
    const fx = await localWorkspace({ allow: [cardEntry], publicExclude: ["private-notes/**"] });
    await buildAll(fx, { "demo-public": cardWithAddress() });
    // A changed exclude list that drops no file: the files stage runs, the card stays.
    await fx.config({ publicExclude: ["private-notes/**", "nothing/**"] });
    const build = await fx.run(["build", "--project", "demo-public"]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain("secret scan failed for demo-public (CARD.md): 1 finding");
  });
});

describe("adding an entry keeps working", () => {
  test("a project whose build failed for a finding passes the next build once the entry is there", async () => {
    const fx = await localWorkspace();
    await buildAll(fx);
    // A new commit with an address, prepared and written while the entry is there.
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT });
    expect((await fx.run(["project", "update", "demo-public"])).code).toBe(0);
    await fx.config({ allow: [allowLine("demo-public", FILE)] });
    expect((await fx.run(["card", "prepare", "demo-public"])).code).toBe(0);
    await writeCard(fx, "demo-public", passingCard("demo-public"));
    // Without the entry, the build's scan of the new files fails the project.
    await fx.config({});
    const failed = await fx.run(["build"]);
    expect(failed.code).toBe(5);
    expect(failed.stdout).toMatch(/^demo-public +✖ secrets_found$/m);
    expect(failed.stderr).toContain("secret scan failed for demo-public: 1 finding");
    // The entry added: the next build scans the files again and passes.
    await fx.config({ allow: [allowLine("demo-public", FILE)] });
    const passed = await fx.run(["build"]);
    expect(passed.code, passed.stdout + passed.stderr).toBe(0);
    expect(passed.stdout).toMatch(/^demo-public +files ✔/m);
    expect((await pushDryRun(fx)).code).toBe(0);
  });
});

describe("an unchanged allowlist costs nothing (acceptance 2)", () => {
  test("a build of an unchanged workspace fetches no repository and scans no file again", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    for (const id of IDS) {
      await dropCache(fx, id);
      await rm(fx.state("reports", `${id}.secrets.json`));
      await rm(fx.state("reports", `${id}.card.secrets.json`), { force: true });
    }
    const build = await fx.run(["build"]);
    expect(build.code, build.stderr).toBe(0);
    for (const id of IDS) {
      expect(build.stdout).toMatch(new RegExp(`^${id} +reused$`, "m"));
      expect(existsSync(fx.state("cache", `${id}.git`))).toBe(false);
      expect(existsSync(fx.state("reports", `${id}.secrets.json`))).toBe(false);
      expect(existsSync(fx.state("reports", `${id}.card.secrets.json`))).toBe(false);
    }
  });
});

describe("push refuses what the current allowlist refuses (acceptance 3)", () => {
  test("after a failed build, push names the project and what to run", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    await fx.config({});
    expect((await fx.run(["build"])).code).toBe(5);
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "demo-public: scan.allow no longer accepts 1 finding of its files that its last build accepted; run: askfolio build, which reports them (.askfolio/reports/demo-public.secrets.json)",
    );
    expect(push.stderr).toContain(
      "askfolio.yaml changed after the last complete build: run askfolio build",
    );
  });

  test("a project accepted only by an entry the file no longer holds is refused, though askfolio.yaml is the one last built completely", async () => {
    // Build 1 is complete with entry A (demo-public). A new commit of demo-private needs entry B;
    // build 2 has B but not A: demo-private builds, demo-public fails, so the configuration of
    // build 1 stays recorded. Going back to that configuration (A, no B) matches the recorded hash,
    // but demo-private's directory needs B.
    const entryA = allowLine("demo-public", FILE);
    const entryB = allowLine("demo-private", "docs/private-contact.md");
    const fx = await localWorkspace({ allow: [entryA] });
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT });
    await buildAll(fx);
    await commitFiles(fx.repos["demo-private"], { "docs/private-contact.md": CONTACT });
    expect((await fx.run(["project", "update", "demo-private"])).code).toBe(0);
    await fx.config({ allow: [entryB] });
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    const build = await fx.run(["build"]);
    expect(build.code).toBe(5);
    expect(build.stdout).toMatch(/^demo-private +files ✔/m);
    await fx.config({ allow: [entryA] });
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "demo-private: scan.allow no longer accepts 1 finding of its files that its last build accepted; run: askfolio build",
    );
    expect(push.stderr).not.toContain("askfolio.yaml changed");
  });
});

describe("a workspace built by a CLI before task 52 (lock entries without scans)", () => {
  async function stripScans(fx: Workspace): Promise<void> {
    const lock = await readLock(fx);
    for (const entry of Object.values(lock.projects)) delete entry.scans;
    delete lock.profileScan;
    await writeFile(fx.state("lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  }

  test("push asks for a build; the build records the scans without rebuilding a directory or fetching a kept project", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    const before = await readLock(fx);
    await stripScans(fx);
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "demo-public: lock.json does not record the scans of its last build (made by an earlier version of the CLI); run: askfolio build",
    );
    expect(push.stderr).toContain(
      "profile: lock.json does not record the scan of the profile the snapshot holds (made by an earlier version of the CLI); run: askfolio build",
    );
    await dropCache(fx, "demo-public");
    await dropCache(fx, "demo-private");
    const build = await fx.run(["build"]);
    expect(build.code, build.stderr).toBe(0);
    const after = await readLock(fx);
    for (const id of IDS) {
      expect(build.stdout).toMatch(new RegExp(`^${id} +reused$`, "m"));
      expect(after.projects[id]?.dirHash).toBe(before.projects[id]?.dirHash);
      expect(after.projects[id]?.scans).toEqual(before.projects[id]?.scans);
    }
    expect(after.configSha256).toBe(before.configSha256);
    expect(after.profileScan).toEqual(before.profileScan);
    // public and private are scanned from the snapshot; only summary-only is filtered again.
    expect(existsSync(fx.state("cache", "demo-public.git"))).toBe(false);
    expect(existsSync(fx.state("cache", "demo-private.git"))).toBe(false);
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("a summary-only project whose cache is gone: one fetch, in a build of another project too; a failed fetch fails that project only (review 5)", async () => {
    const fx = await withAcceptedFile("demo-summary");
    await buildAll(fx);
    await stripScans(fx);
    for (const id of IDS) await dropCache(fx, id);
    const build = await fx.run(["build", "--project", "demo-public"]);
    expect(build.code, build.stdout + build.stderr).toBe(0);
    // The one fetch: the summary-only project's pinned commit, into its cache.
    expect(existsSync(fx.state("cache", "demo-summary.git"))).toBe(true);
    expect(existsSync(fx.state("cache", "demo-public.git"))).toBe(false);
    expect(existsSync(fx.state("cache", "demo-private.git"))).toBe(false);
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);
    expect((await readLock(fx)).projects["demo-summary"]?.scans?.files.allowed).toHaveLength(1);

    // The pinned commit no longer reachable from the source: that project fails, alone.
    const other = await withAcceptedFile("demo-summary");
    await buildAll(other);
    await stripScans(other);
    await dropCache(other, "demo-summary");
    const repo = other.repos["demo-summary"];
    await gitAt(repo, "checkout", "-q", "--orphan", "rewritten");
    await gitAt(repo, "commit", "-q", "-m", "rewritten");
    await gitAt(repo, "branch", "-D", "main");
    await gitAt(repo, "branch", "-m", "main");
    await gitAt(repo, "reflog", "expire", "--expire=now", "--all");
    await gitAt(repo, "gc", "-q", "--prune=now");
    const failed = await other.run(["build"]);
    expect(failed.code).not.toBe(0);
    expect(failed.stdout).toMatch(/^demo-summary +✖ ref_not_found$/m);
    expect(failed.stdout).toMatch(/^demo-public +reused$/m);
    expect(failed.stdout).toMatch(/^demo-private +reused$/m);
    const lock = await readLock(other);
    expect(lock.projects["demo-public"]?.scans).toBeDefined();
    expect(lock.projects["demo-summary"]?.scans).toBeUndefined();
  });

  test("a missing record is never read as no finding: with the entry removed, the build fails", async () => {
    for (const argv of [["build"], ["build", "--project", "demo-private"]]) {
      const fx = await withAcceptedFile("demo-summary");
      await buildAll(fx);
      await stripScans(fx);
      await fx.config({});
      const build = await fx.run(argv);
      expect(build.code).toBe(5);
      expect(build.stderr).toContain("secret scan failed for demo-summary: 1 finding");
    }
  });
  /** Replaces, in the `demo-summary` block of `askfolio.yaml`, `from` by `to`. */
  async function editSummary(fx: Workspace, from: string, to: string): Promise<void> {
    const path = join(fx.ws, "askfolio.yaml");
    const text = await readFile(path, "utf8");
    const at = text.indexOf("  - id: demo-summary");
    expect(text.slice(at)).toContain(from);
    await writeFile(path, text.slice(0, at) + text.slice(at).replace(from, to));
  }

  test("a tier changed by project update: the files are those of the tier the directory was built with, never an empty record (second review 1)", async () => {
    const fx = await withAcceptedFile("demo-summary");
    await buildAll(fx);
    const built = await readLock(fx);
    await stripScans(fx);
    // The tier of the pin becomes public at the same commit; the directory kept is the
    // summary-only one, without files/.
    await fx.config({});
    await editSummary(fx, "tier: summary-only", "tier: public");
    expect((await fx.run(["project", "update", "demo-summary"])).code).toBe(0);
    const pinned = (await readLock(fx)).projects["demo-summary"];
    expect(pinned?.tier).toBe("public");
    expect(pinned?.dirHash).toBe(built.projects["demo-summary"]?.dirHash);
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(false);

    const other = await fx.run(["build", "--project", "demo-public"]);
    expect(other.code, other.stdout + other.stderr).toBe(5);
    expect(other.stderr).toContain(
      "demo-summary (not selected, kept from the previous build): secret scan failed for demo-summary: 1 finding; see .askfolio/reports/demo-summary.secrets.json",
    );
    expect((await readLock(fx)).projects["demo-summary"]?.scans).toBeUndefined();
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);

    // Back to summary-only at the same commit: no record was left for an ordinary build to reuse.
    await fx.config({});
    expect((await fx.run(["project", "update", "demo-summary"])).code).toBe(0);
    const build = await fx.run(["build"]);
    expect(build.code).toBe(5);
    expect(build.stdout).toMatch(/^demo-summary +✖ secrets_found$/m);
    expect((await readLock(fx)).projects["demo-summary"]?.scans).toBeUndefined();
    expect((await pushDryRun(fx)).code).toBe(10);
  });

  test("a directory built as public whose files/ is missing fails the project: no empty record (second review 1)", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    await stripScans(fx);
    // files/ deleted and the lock made to describe what is left, so that the tree hash matches.
    const dir = fx.state("snapshot", "projects", "demo-public");
    await rm(join(dir, "files"), { recursive: true });
    const lock = await readLock(fx);
    const entry = lock.projects["demo-public"];
    if (entry === undefined) throw new Error("no lock entry");
    entry.dirHash = await treeHash(dir);
    await writeFile(fx.state("lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
    await fx.config({});
    for (const argv of [["build", "--project", "demo-private"], ["build"]]) {
      const build = await fx.run(argv);
      expect(build.code, argv.join(" ")).not.toBe(0);
      expect(build.stderr).toContain(
        "projects/demo-public was modified by hand; run askfolio build --project demo-public --force",
      );
      expect((await readLock(fx)).projects["demo-public"]?.scans).toBeUndefined();
    }
  });

  test("a summary-only project whose filters changed: its files record waits for its build, its CARD.md is scanned by a build of another project (second review 2)", async () => {
    const card = passingCard("demo-summary");
    const withAddress = {
      ...card,
      architecture: `${card.architecture}\n\nQuestions about the design go to ${ADDRESS}.`,
    } as CardJson;
    const cardEntry = allowLine("demo-summary", "CARD.md");
    const fx = await localWorkspace({ allow: [cardEntry] });
    await buildAll(fx, { "demo-summary": withAddress });
    await stripScans(fx);
    const filters = async (allow: readonly string[]) => {
      await fx.config({ allow });
      await editSummary(
        fx,
        'exclude: ["private-notes/**"]',
        'exclude: ["private-notes/**", "nothing/**"]',
      );
    };

    // The entry still there: the card passes, the files of the kept directory cannot be had again
    // under the new filters, so the project stays without a record and push refuses it.
    await filters([cardEntry]);
    const kept = await fx.run(["build", "--project", "demo-public"]);
    expect(kept.code, kept.stdout + kept.stderr).toBe(0);
    expect((await readLock(fx)).projects["demo-summary"]?.scans).toBeUndefined();
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);
    expect((await pushDryRun(fx)).code).toBe(10);

    // The entry removed: the build of another project reports the card's finding.
    await filters([]);
    const build = await fx.run(["build", "--project", "demo-public"]);
    expect(build.code, build.stdout + build.stderr).toBe(5);
    expect(build.stderr).toContain(
      "demo-summary (not selected, kept from the previous build): secret scan failed for demo-summary (CARD.md): 1 finding; see .askfolio/reports/demo-summary.card.secrets.json; then run: askfolio build --project demo-summary",
    );
    expect(build.stdout).not.toContain("Run: askfolio push");
    expect(build.stdout + build.stderr).not.toContain(ADDRESS);
    expect((await readLock(fx)).projects["demo-summary"]?.scans).toBeUndefined();
  });
});

describe("lock.json does not depend on the order of the scanners' findings (second review 4)", () => {
  test("two forced builds whose scanner returns its findings in two orders write the same lock.json", async () => {
    const RAWS = ["xoxb-first-not-a-real-token", "xoxb-second-not-a-real-token"] as const;
    const FILES = ["config/a.txt", "config/b.txt"] as const;
    let reversed = false;
    const runner: ScannerRunner = async (command, args) => {
      if (command !== "trufflehog") return null;
      const dir = args[1] ?? "";
      if (!existsSync(join(dir, ...FILES[0].split("/")))) return { code: 0, stdout: "" };
      const lines = FILES.map((file, i) =>
        trufflehogLine(join(dir, file), 1, "Slack", RAWS[i] ?? ""),
      );
      if (reversed) lines.reverse();
      return { code: 183, stdout: `${lines.join("\n")}\n` };
    };
    const fx = await localWorkspace({
      allow: FILES.map((file, i) =>
        allowLine("demo-public", file, fingerprintOf(RAWS[i] ?? ""), "trufflehog:Slack"),
      ),
    });
    await commitFiles(fx.repos["demo-public"], {
      [FILES[0]]: "token: see the vault\n",
      [FILES[1]]: "token: see the vault\n",
    });
    const path = join(fx.ws, "askfolio.yaml");
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace(
        /tools: \{[^}]*\}/,
        "tools: { gitleaks: off, trufflehog: auto }",
      ),
    );
    const run = (argv: string[]) =>
      cli(argv, { cwd: fx.ws, env: fx.env, now: T1, services: { scannerRunner: runner } });
    expect((await run(["card", "prepare", ...IDS])).code).toBe(0);
    for (const id of IDS) await writeCard(fx, id, passingCard(id));
    const first = await run(["build"]);
    expect(first.code, first.stdout + first.stderr).toBe(0);
    const before = await readFile(fx.state("lock.json"), "utf8");
    expect((await readLock(fx)).projects["demo-public"]?.scans?.files.allowed).toEqual(
      FILES.map((file, i) => ({
        path: file,
        line: 1,
        rule: "trufflehog:Slack",
        fingerprint: fingerprintOf(RAWS[i] ?? ""),
      })),
    );
    reversed = true;
    const forced = await run(["build", "--force"]);
    expect(forced.code, forced.stdout + forced.stderr).toBe(0);
    expect(forced.stdout).toMatch(/^demo-public +files ✔/m);
    expect(await readFile(fx.state("lock.json"), "utf8")).toBe(before);
  });
});

describe("the profile: push needs the record of the profile the snapshot holds (review 1)", () => {
  const profileEntry = allowLine("profile", "profile/PROFILE.md");

  test("a profile a later failed build copied under another entry is refused once askfolio.yaml is back", async () => {
    // Build 1 is complete with entry A (a file of demo-public) and a clean profile.
    const entryA = allowLine("demo-public", FILE);
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    expect((await readLock(fx)).profileScan?.allowed).toEqual([]);
    // The profile gains an address; entry B accepts it, A is gone: demo-public fails, the profile
    // passes and is copied, and the configuration of build 1 stays recorded.
    const profile = join(fx.ws, "profile", "PROFILE.md");
    await writeFile(profile, `${await readFile(profile, "utf8")}Contact: ${ADDRESS}\n`);
    await fx.config({ allow: [profileEntry] });
    const build = await fx.run(["build"]);
    expect(build.code).toBe(5);
    expect(await readFile(fx.state("snapshot", "profile", "PROFILE.md"), "utf8")).toContain(
      ADDRESS,
    );
    expect((await readLock(fx)).profileScan?.allowed).toHaveLength(1);
    expect(JSON.stringify((await readLock(fx)).profileScan)).not.toContain(ADDRESS);
    // Back to the configuration of build 1: its hash matches, every project passes under A, but
    // the profile the snapshot holds needs B.
    await fx.config({ allow: [entryA] });
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "profile: scan.allow no longer accepts 1 finding of profile/PROFILE.md that its last build accepted; run: askfolio build, which reports them (.askfolio/reports/profile.secrets.json)",
    );
    expect(push.stderr).not.toContain("askfolio.yaml changed");
    // The build that follows fails on the profile itself, scanned in every build.
    const again = await fx.run(["build"]);
    expect(again.code).toBe(5);
    expect(again.stderr).toContain("profile: secret scan failed for profile: 1 finding");
  });

  test("a lock whose profile hash is not the snapshot's is refused", async () => {
    const fx = await localWorkspace();
    await buildAll(fx);
    const lock = await readLock(fx);
    await writeFile(
      fx.state("lock.json"),
      `${JSON.stringify({ ...lock, profileSha256: "0".repeat(64) }, null, 2)}\n`,
    );
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "profile/PROFILE.md differs from the last build (modified by hand?); run: askfolio build",
    );
  });
});

describe("an askfolio.yaml this CLI cannot read (review 6)", () => {
  test("an alias to an undefined anchor: push refuses with build_stale, build with exit 3", async () => {
    const fx = await localWorkspace();
    await buildAll(fx);
    const path = join(fx.ws, "askfolio.yaml");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("title: Private demo", "title: *undefined-anchor"));
    const push = await pushDryRun(fx);
    expect(push.code, push.stderr).toBe(10);
    expect(push.stderr).toContain(
      "askfolio.yaml changed after the last complete build: run askfolio build",
    );
    expect(push.stderr).toContain("build_stale");
    const build = await fx.run(["build"]);
    expect(build.code, build.stderr).toBe(3);
  });
});
