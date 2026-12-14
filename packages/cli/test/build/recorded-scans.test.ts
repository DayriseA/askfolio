// A removed `scan.allow` entry takes effect at the next build (docs/04 §5.4):
// `lock.json` records the findings the scans of each project's files and card accepted, and a build
// that keeps those files or that card without scanning them applies the current allowlist to the
// record, for a project it selected or not, without fetching anything. Every test of the rule runs
// on a second build, after a first one that succeeded. Everything runs on a local workspace under
// os.tmpdir(); no network, no model.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type LockFile, LockFileSchema } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import type { CardJson } from "../../src/cards/schema.js";
import type { ScannerRunner } from "../../src/scan/index.js";
import { fingerprintOf } from "../../src/scan/index.js";
import {
  COMMIT_DATES,
  cardWorkspace,
  IDS,
  type Id,
  passingCard,
  readJson,
  T1,
  type Workspace,
  writeCard,
} from "../cards/workspace-fixture.js";
import { cli, commitFiles, tempDir } from "../helpers.js";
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
  const fx = await cardWorkspace({ allow: [allowLine(id, FILE)] });
  await commitFiles(fx.repos[id], { [FILE]: CONTACT }, COMMIT_DATES);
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
  const fx = await cardWorkspace({ allow: [entry] });
  await commitFiles(
    fx.repos["demo-public"],
    { [TOKEN_FILE]: "token: see the vault\n" },
    COMMIT_DATES,
  );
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

describe("an entry removed for a file of a project", () => {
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

  test("fails a build that did not select the project when its lock entry is no longer current", async () => {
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

  test("holds when the files are kept under a new card", async () => {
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
    const fx = await cardWorkspace({ allow: [allowLine("demo-public", FILE, "*")] });
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT }, COMMIT_DATES);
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
    // The notes do not hold the address: only the repository file needs the entry.
    const fx = await cardWorkspace({ allow: [allowLine("demo-public", FILE)], publicNotes: FILE });
    await mkdir(join(fx.ws, "docs"));
    await writeFile(join(fx.ws, "docs", "contact.md"), "# Demo\n\nBuilt during a course.\n");
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT }, COMMIT_DATES);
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

describe("an entry removed for CARD.md", () => {
  const cardWithAddress = (): CardJson => {
    const card = passingCard("demo-public");
    return {
      ...card,
      architecture: `${card.architecture}\n\nQuestions about the design go to ${ADDRESS}.`,
    } as CardJson;
  };
  const cardEntry = allowLine("demo-public", "CARD.md");

  test("fails the next build of that project, reused, and of a build that did not select it", async () => {
    const fx = await cardWorkspace({ allow: [cardEntry] });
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

  test("a project not selected whose lock entry is no longer current is re-checked too", async () => {
    const fx = await cardWorkspace({ allow: [cardEntry] });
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
    const fx = await cardWorkspace({ allow: [cardEntry], publicExclude: ["private-notes/**"] });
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
    const fx = await cardWorkspace();
    await buildAll(fx);
    // A new commit with an address, prepared and written while the entry is there.
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT }, COMMIT_DATES);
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

describe("an unchanged allowlist costs nothing", () => {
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

describe("push refuses what the current allowlist refuses", () => {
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

  test("a project accepted only by an entry the file no longer holds is named, askfolio.yaml put back to the one last built completely", async () => {
    // Build 1 is complete with entry A (demo-public). A new commit of demo-private needs entry B;
    // build 2 has B but not A: demo-private builds, demo-public fails, so no configuration is
    // recorded as built. Going back to the configuration of build 1 (A, no B), demo-private's
    // directory needs B.
    const entryA = allowLine("demo-public", FILE);
    const entryB = allowLine("demo-private", "docs/private-contact.md");
    const fx = await cardWorkspace({ allow: [entryA] });
    await commitFiles(fx.repos["demo-public"], { [FILE]: CONTACT }, COMMIT_DATES);
    await buildAll(fx);
    await commitFiles(
      fx.repos["demo-private"],
      { "docs/private-contact.md": CONTACT },
      COMMIT_DATES,
    );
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
    expect(push.stderr).toContain(
      "lock.json records no complete build of the snapshot (the last build was incomplete): run askfolio build",
    );
    expect(push.stderr).not.toContain("askfolio.yaml changed");
  });
});

describe("a built lock entry without the record of its scans", () => {
  /** Deletes the recorded scans of `ids` and, with `profile`, of the profile from `lock.json`. */
  async function stripScans(fx: Workspace, ids: readonly Id[], profile = false): Promise<void> {
    const lock = await readLock(fx);
    for (const id of ids) delete lock.projects[id]?.scans;
    if (profile) delete lock.profileScan;
    await writeFile(fx.state("lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  }

  test("push refuses it and names the forced build of the project", async () => {
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    await stripScans(fx, ["demo-public"], true);
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "demo-public: lock.json does not record the scans of its last build; run: askfolio build --project demo-public --force",
    );
    expect(push.stderr).toContain(
      "profile: lock.json does not record the scan of the profile the snapshot holds; run: askfolio build",
    );
  });

  test("the build fails its project, selected or not, without fetching or filtering it, until a forced build", async () => {
    const fx = await withAcceptedFile("demo-summary");
    await buildAll(fx);
    const before = await readLock(fx);
    await stripScans(fx, ["demo-summary"]);
    await dropCache(fx, "demo-summary");
    const message =
      "lock.json does not record the scans of the last build of demo-summary; run askfolio build --project demo-summary --force";

    const other = await fx.run(["build", "--project", "demo-public"]);
    expect(other.code).toBe(8);
    expect(other.stderr).toContain(
      `demo-summary (not selected, kept from the previous build): ${message}`,
    );
    const build = await fx.run(["build"]);
    expect(build.code).toBe(8);
    expect(build.stdout).toMatch(/^demo-summary +✖ snapshot_invalid$/m);
    expect(build.stderr).toContain(`demo-summary: ${message}`);
    // Nothing was fetched, filtered or rebuilt: the entry still has no record.
    expect(existsSync(fx.state("cache", "demo-summary.git"))).toBe(false);
    expect(existsSync(fx.state("work", "demo-summary"))).toBe(false);
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(false);
    const refused = (await readLock(fx)).projects["demo-summary"];
    expect(refused?.scans).toBeUndefined();
    expect(refused?.dirHash).toBe(before.projects["demo-summary"]?.dirHash);
    expect((await pushDryRun(fx)).code).toBe(10);

    const forced = await fx.run(["build", "--project", "demo-summary", "--force"]);
    expect(forced.code, forced.stdout + forced.stderr).toBe(0);
    expect((await readLock(fx)).projects["demo-summary"]?.scans?.files.allowed).toHaveLength(1);
    expect((await pushDryRun(fx)).code).toBe(0);
  });
});

describe("lock.json does not depend on the order of the scanners' findings", () => {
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
    const fx = await cardWorkspace({
      allow: FILES.map((file, i) =>
        allowLine("demo-public", file, fingerprintOf(RAWS[i] ?? ""), "trufflehog:Slack"),
      ),
    });
    await commitFiles(
      fx.repos["demo-public"],
      {
        [FILES[0]]: "token: see the vault\n",
        [FILES[1]]: "token: see the vault\n",
      },
      COMMIT_DATES,
    );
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

describe("the profile: push needs the record of the profile the snapshot holds", () => {
  const profileEntry = allowLine("profile", "profile/PROFILE.md");

  test("a profile a later failed build copied under another entry is refused once askfolio.yaml is back", async () => {
    // Build 1 is complete with entry A (a file of demo-public) and a clean profile.
    const entryA = allowLine("demo-public", FILE);
    const fx = await withAcceptedFile("demo-public");
    await buildAll(fx);
    expect((await readLock(fx)).profileScan?.allowed).toEqual([]);
    // The profile gains an address; entry B accepts it, A is gone: demo-public fails, the profile
    // passes and is copied, and no configuration is recorded as built.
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
    // Back to the configuration of build 1: every project passes under A, but the profile the
    // snapshot holds needs B.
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
    const fx = await cardWorkspace();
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

describe("an askfolio.yaml this CLI cannot read", () => {
  test("an alias to an undefined anchor: push refuses with build_stale, build with exit 3", async () => {
    const fx = await cardWorkspace();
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
