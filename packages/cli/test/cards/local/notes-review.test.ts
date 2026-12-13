// The owner notes at their edges (D6): notes inside a
// project's repository or `.askfolio/`, unusable paths, the scan of the captured bytes with the
// profile's rules, allow entries shared with the files scan, the guardrail and the notes scan on a
// build that reuses the card, `card check` on several projects, and a `prepare.json` this CLI cannot
// read; notes that another project's repository or the profile
// would publish, the projects a targeted build leaves in the snapshot, and `--force --no-cards`. Everything runs on a local workspace under os.tmpdir(); no network, no model.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AskfolioConfigSchema } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { scanOwnerNotes } from "../../../src/build/orchestrate.js";
import type { OwnerNotes } from "../../../src/cards/notes.js";
import type { CardJson } from "../../../src/cards/schema.js";
import { CliError } from "../../../src/errors.js";
import { Output } from "../../../src/output.js";
import { fingerprintOf } from "../../../src/scan/index.js";
import { workspacePaths } from "../../../src/workspace.js";
import { commitFiles, git, tempDir } from "../../helpers.js";
import {
  COMMIT_DATES,
  type ConfigOptions,
  IDS,
  type Id,
  localWorkspace,
  passingCard,
  readJson,
  type Workspace,
  writeCard,
} from "./fixture.js";

const PROJECT = "demo-public" as const;
const NOTES_PATH = "notes/demo-public.md";
const NOTES = "# Demo\n\nBuilt during a training course.\n";
const ADDRESS = "someone@other-domain.dev";

async function notesWorkspace(
  notes: string = NOTES,
  options: ConfigOptions = {},
  path: string = NOTES_PATH,
): Promise<Workspace> {
  const fx = await localWorkspace({ publicNotes: path, ...options });
  const file = join(fx.ws, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, notes);
  return fx;
}

async function prepare(fx: Workspace, ...ids: string[]): Promise<void> {
  const result = await fx.run(["card", "prepare", ...(ids.length === 0 ? [PROJECT] : ids)]);
  if (result.code !== 0) throw new Error(`prepare failed: ${result.stderr}`);
}

type Entry = {
  id: string;
  status: string;
  errors: { step: string; field: string | null; message: string }[];
};

async function check(
  fx: Workspace,
  ...ids: string[]
): Promise<{ code: number; cards: Entry[]; stdout: string }> {
  const result = await fx.run(["--json", "card", "check", ...(ids.length === 0 ? [PROJECT] : ids)]);
  return { code: result.code, cards: JSON.parse(result.stdout).cards ?? [], stdout: result.stdout };
}

describe("notes that cannot be used fail with exit 3", () => {
  async function expectRefused(fx: Workspace, path: string, problem: string, fix: string) {
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code, result.stderr).toBe(3);
    expect(result.stderr).toContain(`owner notes "${path}" of demo-public ${problem}; ${fix}`);
    expect(existsSync(fx.prepared(PROJECT))).toBe(false);
  }
  const fix = "fix card.notes of demo-public in askfolio.yaml";

  test("a directory", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    await mkdir(join(fx.ws, ...NOTES_PATH.split("/")), { recursive: true });
    await expectRefused(fx, NOTES_PATH, "is not a regular file (a directory or a link)", fix);
  });

  test("a symbolic link as the file", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    await mkdir(join(fx.ws, "notes"));
    await writeFile(join(fx.ws, "real.md"), NOTES);
    await symlink(join(fx.ws, "real.md"), join(fx.ws, ...NOTES_PATH.split("/")));
    await expectRefused(fx, NOTES_PATH, "is not a regular file (a directory or a link)", fix);
  });

  test("a linked parent that leaves the workspace", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    const outside = await tempDir("askfolio-notes-outside-");
    await writeFile(join(outside, "demo-public.md"), NOTES);
    await symlink(outside, join(fx.ws, "notes"));
    await expectRefused(fx, NOTES_PATH, "lie outside the workspace", fix);
  });

  test("invalid UTF-8", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    await mkdir(join(fx.ws, "notes"));
    await writeFile(join(fx.ws, ...NOTES_PATH.split("/")), Buffer.from([0x41, 0xff, 0xfe, 0x42]));
    await expectRefused(fx, NOTES_PATH, "are not UTF-8 text", "save them as UTF-8");
  });

  test("a parent that is a file (ENOTDIR)", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    await writeFile(join(fx.ws, "notes"), "not a directory\n");
    await expectRefused(fx, NOTES_PATH, "cannot be read (ENOTDIR)", fix);
  });

  test("inside .askfolio/, which the CLI owns", async () => {
    const path = ".askfolio/notes.md";
    const fx = await notesWorkspace(NOTES, {}, path);
    await expectRefused(
      fx,
      path,
      "lie inside .askfolio/, which the CLI owns",
      "move them out of it, for example to notes/demo-public.md, and update card.notes of demo-public in askfolio.yaml",
    );
  });

  test("inside the local source repository of a project: never in files/ nor the snapshot", async () => {
    const fx = await localWorkspace();
    // The repository of demo-public, cloned into the workspace, with the notes committed in it.
    const repo = join(fx.ws, "repos", "demo");
    await mkdir(join(fx.ws, "repos"));
    await git({ cwd: fx.ws, env: COMMIT_DATES }, "clone", "-q", fx.repos[PROJECT], repo);
    await commitFiles(repo, { "notes.md": NOTES }, COMMIT_DATES);
    await fx.config({ publicSource: "repos/demo", publicNotes: "repos/demo/notes.md" });
    await expectRefused(
      fx,
      "repos/demo/notes.md",
      "lie inside the source repository of project demo-public, which would publish them as a file",
      "no command runs until askfolio.yaml is edited by hand, askfolio project remove included: move the notes out of it, for example to notes/demo-public.md, and update card.notes of demo-public, or remove card.notes of demo-public, or remove the entry of project demo-public",
    );
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(3);
    expect(build.stderr).toContain("lie inside the source repository of project demo-public");
    expect(existsSync(fx.state("snapshot", "projects", PROJECT))).toBe(false);
    expect((await fx.run(["card", "check", PROJECT])).code).toBe(3);
  });
});

describe("notes that a file of the snapshot would publish are a fault of the workspace", () => {
  const OTHER = "demo-private" as const;
  const inside = (path: string) =>
    `owner notes "${path}" of demo-public lie inside the source repository of project demo-private, which would publish them as a file; no command runs until askfolio.yaml is edited by hand, askfolio project remove included: move the notes out of it, for example to notes/demo-public.md, and update card.notes of demo-public, or remove card.notes of demo-public, or remove the entry of project demo-private; the copy the repository keeps stays a file of demo-private until exclude of demo-private in askfolio.yaml lists it or demo-private is pinned to a commit without it`;

  /** demo-private's repository cloned into the workspace as `repos/b`, holding `context.md`. */
  async function otherRepository(fx: Workspace): Promise<void> {
    const repo = join(fx.ws, "repos", "b");
    await mkdir(join(fx.ws, "repos"));
    await git({ cwd: fx.ws, env: COMMIT_DATES }, "clone", "-q", fx.repos[OTHER], repo);
    await commitFiles(repo, { "context.md": NOTES }, COMMIT_DATES);
  }

  /** Every command refuses, the other project's and the untargeted ones included. */
  async function expectWorkspaceRefused(fx: Workspace, message: string): Promise<void> {
    for (const argv of [
      ["card", "prepare", OTHER],
      ["card", "check", OTHER],
      ["build", "--project", OTHER],
      ["build", "--project", OTHER, "--no-cards"],
      ["card", "prepare", PROJECT],
      ["build"],
      // The command that would remove the conflicting project is refused too (docs/04 §1.3).
      ["project", "remove", OTHER],
    ]) {
      const result = await fx.run(argv);
      expect(result.code, argv.join(" ")).toBe(3);
      expect(result.stderr, argv.join(" ")).toMatch(/^askfolio\.yaml:\d+:\d+: owner notes /m);
      expect(result.stderr, argv.join(" ")).toContain(message);
    }
    expect(existsSync(fx.prepared(OTHER))).toBe(false);
    expect(existsSync(fx.prepared(PROJECT))).toBe(false);
    expect(existsSync(fx.state("snapshot", "projects", OTHER))).toBe(false);
    expect(existsSync(fx.state("snapshot", "profile", "PROFILE.md"))).toBe(false);
    expect(await readFile(join(fx.ws, "askfolio.yaml"), "utf8")).toContain(`- id: ${OTHER}`);
  }

  test("notes of one project inside the repository of another: card prepare and build of that other project are refused", async () => {
    const fx = await localWorkspace();
    await otherRepository(fx);
    await fx.config({ privateSource: "repos/b", publicNotes: "repos/b/context.md" });
    await expectWorkspaceRefused(fx, inside("repos/b/context.md"));
  });

  test("the same through a linked directory, and for a file that does not exist yet", async () => {
    const fx = await localWorkspace();
    await otherRepository(fx);
    await symlink(join(fx.ws, "repos", "b"), join(fx.ws, "notes"));
    await fx.config({ privateSource: "repos/b", publicNotes: "notes/context.md" });
    await expectWorkspaceRefused(fx, inside("notes/context.md"));
    // A file the working tree no longer holds (the pinned commit may), under the linked directory.
    await fx.config({ privateSource: "repos/b", publicNotes: "notes/absent.md" });
    await expectWorkspaceRefused(fx, inside("notes/absent.md"));
    await fx.config({ privateSource: "repos/b", publicNotes: "repos/b/later.md" });
    await expectWorkspaceRefused(fx, inside("repos/b/later.md"));
  });

  test("notes that are the profile file are refused, written the same or through a link", async () => {
    const fx = await localWorkspace({ publicNotes: "profile/PROFILE.md" });
    const profile = (path: string) =>
      `owner notes "${path}" of demo-public are the profile file (profile: "profile/PROFILE.md"), which is published whole; no command runs until askfolio.yaml is edited by hand, askfolio project remove included: keep the notes in a file of their own, for example notes/demo-public.md, and update card.notes of demo-public, or remove card.notes of demo-public, or remove the entry of project demo-public`;
    await expectWorkspaceRefused(fx, profile("profile/PROFILE.md"));
    await symlink(join(fx.ws, "profile"), join(fx.ws, "notes"));
    await fx.config({ publicNotes: "notes/PROFILE.md" });
    await expectWorkspaceRefused(fx, profile("notes/PROFILE.md"));
  });

  test("the edit the message names repairs the workspace: removing the entry of the other project", async () => {
    const fx = await localWorkspace();
    await otherRepository(fx);
    await fx.config({ privateSource: "repos/b", publicNotes: "repos/b/context.md" });
    const refused = await fx.run(["project", "remove", OTHER]);
    expect(refused.code).toBe(3);
    expect(refused.stderr).toContain(inside("repos/b/context.md"));
    // The owner edits askfolio.yaml by hand: demo-private's entry removed.
    const yaml = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    const start = yaml.indexOf(`  - id: ${OTHER}`);
    const end = yaml.indexOf("  - id: demo-summary");
    await writeFile(join(fx.ws, "askfolio.yaml"), yaml.slice(0, start) + yaml.slice(end));
    const prepared = await fx.run(["card", "prepare", PROJECT]);
    expect(prepared.code, prepared.stderr).toBe(0);
    expect(prepared.stdout).toContain("owner notes repos/b/context.md");
  });

  describe("a workspace that is the local source of a project (source: .)", () => {
    /** The workspace as a git work tree whose one commit holds a README only. */
    async function initWorkspaceRepository(ws: string): Promise<void> {
      await git({ cwd: ws, env: COMMIT_DATES }, "init", "-q", "-b", "main");
      await writeFile(join(ws, "README.md"), "# Portfolio\n");
      await git({ cwd: ws, env: COMMIT_DATES }, "add", "README.md");
      await git({ cwd: ws, env: COMMIT_DATES }, "commit", "-q", "-m", "init");
    }

    /** The workspace as a git work tree, demo-private's source, and the notes of demo-public. */
    async function workspaceSource(): Promise<Workspace> {
      const fx = await notesWorkspace(NOTES);
      await initWorkspaceRepository(fx.ws);
      await fx.config({ privateSource: ".", publicNotes: NOTES_PATH });
      return fx;
    }
    const whole = (other: string) =>
      `owner notes "${NOTES_PATH}" of demo-public lie inside the source repository of project ${other}, whose source "." holds the whole workspace, so no file of the workspace can hold owner notes while ${other} keeps that source; no command runs until askfolio.yaml is edited by hand, askfolio project remove included: check ${other} out in a directory of its own, for example repos/${other}, and set its source to that path, or remove card.notes of demo-public, or remove the entry of project ${other}; the copy the repository keeps stays a file of ${other} until exclude of ${other} in askfolio.yaml lists it or ${other} is pinned to a commit without it`;

    test("every command is refused with the message of that case, never a destination that cannot work", async () => {
      const fx = await workspaceSource();
      await expectWorkspaceRefused(fx, whole(OTHER));
      const result = await fx.run(["card", "prepare", PROJECT]);
      expect(result.stderr).not.toContain("for example to notes/");
    });

    test("it is preferred to the general message when a nested repository holds the notes too", async () => {
      const fx = await workspaceSource();
      await git(
        { cwd: fx.ws, env: COMMIT_DATES },
        "clone",
        "-q",
        fx.repos[PROJECT],
        join(fx.ws, "repos", "demo"),
      );
      await fx.config({ privateSource: ".", publicSource: "repos/demo", publicNotes: NOTES_PATH });
      // notes/ is not inside repos/demo: only the workspace source holds them.
      expect((await fx.run(["card", "prepare", PROJECT])).stderr).toContain(whole(OTHER));
      await fx.config({
        privateSource: ".",
        publicSource: "repos/demo",
        publicNotes: "repos/demo/notes.md",
      });
      const result = await fx.run(["card", "prepare", PROJECT]);
      expect(result.code).toBe(3);
      expect(result.stderr).toContain(
        `owner notes "repos/demo/notes.md" of demo-public lie inside the source repository of project ${OTHER}, whose source "." holds the whole workspace`,
      );
    });

    test("the remedy it names works: a checkout of its own as the source", async () => {
      const fx = await workspaceSource();
      await git(
        { cwd: fx.ws, env: COMMIT_DATES },
        "clone",
        "-q",
        fx.ws,
        join(fx.ws, "repos", OTHER),
      );
      await fx.config({ privateSource: `repos/${OTHER}`, publicNotes: NOTES_PATH });
      const result = await fx.run(["card", "prepare", PROJECT, OTHER]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain(`owner notes ${NOTES_PATH}`);
    });

    test("project add refuses such a source with the remedies of that command", async () => {
      const fx = await notesWorkspace(NOTES);
      await initWorkspaceRepository(fx.ws);
      const before = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
      const result = await fx.run(["project", "add", "site", "--source", ".", "--tier", "public"]);
      expect(result.code).toBe(3);
      expect(result.stderr).toContain(
        `owner notes "${NOTES_PATH}" of demo-public lie inside the source repository of project site, whose source "." holds the whole workspace, so no file of the workspace can hold owner notes while site keeps that source; add site from a checkout of its own, for example repos/site, or remove card.notes of demo-public from askfolio.yaml; the copy`,
      );
      expect(result.stderr).not.toContain("no command runs");
      expect(await readFile(join(fx.ws, "askfolio.yaml"), "utf8")).toBe(before);
    });
  });

  test("project add refuses a local source that holds the notes of a declared project", async () => {
    const fx = await notesWorkspace(NOTES, {}, "repos/b/context.md");
    await git({ cwd: join(fx.ws, "repos", "b"), env: COMMIT_DATES }, "init", "-q");
    await commitFiles(join(fx.ws, "repos", "b"), { "context.md": NOTES }, COMMIT_DATES);
    const before = await readFile(join(fx.ws, "askfolio.yaml"), "utf8");
    const result = await fx.run([
      "project",
      "add",
      "other",
      "--source",
      "repos/b",
      "--tier",
      "public",
    ]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(
      'owner notes "repos/b/context.md" of demo-public lie inside the source repository of project other',
    );
    expect(await readFile(join(fx.ws, "askfolio.yaml"), "utf8")).toBe(before);
  });
});

describe("the notes scan", () => {
  async function scanContext(ws: string) {
    const config = AskfolioConfigSchema.parse({
      version: 1,
      owner: { name: "Jane Doe", emails: ["jane@janedoe.dev"] },
      scan: { tools: { gitleaks: "off", trufflehog: "off" } },
      projects: [
        {
          id: PROJECT,
          title: "Demo",
          source: "https://example.com/demo.git",
          tier: "public",
          card: { notes: NOTES_PATH },
        },
      ],
    });
    const output = new Output({
      json: false,
      verbose: false,
      stdout: { write() {} },
      stderr: { write() {} },
    });
    return { paths: workspacePaths(ws), context: { config, env: {}, output } };
  }
  const captured = (text: string): OwnerNotes => ({
    path: NOTES_PATH,
    bytes: Buffer.from(text, "utf8"),
    text,
    sha256: "0".repeat(64),
    chars: text.length,
  });

  test("scans the bytes the command read, not the file opened again", async () => {
    const ws = await tempDir("askfolio-notes-scan-");
    await mkdir(join(ws, "notes"));
    const { paths, context } = await scanContext(ws);
    // The file now holds an address; the bytes read earlier did not: the scan passes.
    await writeFile(join(ws, ...NOTES_PATH.split("/")), `Contact: ${ADDRESS}\n`);
    await scanOwnerNotes(paths, PROJECT, captured(NOTES), context, null);
    // The reverse: the bytes read hold the address, the file no longer does: the scan fails.
    await writeFile(join(ws, ...NOTES_PATH.split("/")), NOTES);
    const failure = await scanOwnerNotes(
      paths,
      PROJECT,
      captured(`Contact: ${ADDRESS}\n`),
      context,
      null,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CliError);
    expect((failure as CliError).code).toBe("secrets_found");
    const report = await readJson<{ findings: { path: string }[] }>(
      join(ws, ".askfolio", "reports", "demo-public.notes.secrets.json"),
    );
    expect(report.findings.map((finding) => finding.path)).toEqual([NOTES_PATH]);
  });

  test("notes without a Markdown extension take the profile's rules (postal address)", async () => {
    const path = "notes/demo-public";
    const fx = await notesWorkspace("Office: 12 rue de la Paix, Paris.\n", {}, path);
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code).toBe(5);
    expect(result.stdout).toContain("builtin:postal-address");
    expect(result.stdout).toContain(`path: ${path}, rule: "builtin:postal-address"`);
  });
});

describe("allow entries of the notes", () => {
  test("an entry at a path the notes share with a repository file still serves the files scan, and is not reported unused", async () => {
    const shared = "docs/contact.md";
    const fx = await localWorkspace();
    await commitFiles(fx.repos[PROJECT], { [shared]: `Contact: ${ADDRESS}\n` }, COMMIT_DATES);
    const allow = `    - { target: demo-public, path: ${shared}, rule: "builtin:email", fingerprint: ${fingerprintOf(ADDRESS)}, reason: Published on purpose }`;
    // Without notes, the entry accepts the repository file.
    await fx.config({ allow: [allow] });
    const before = await fx.run(["card", "prepare", PROJECT]);
    expect(before.code, before.stdout).toBe(0);
    // Notes at the same path, without the address: the entry still accepts the repository file.
    await mkdir(join(fx.ws, "docs"));
    await writeFile(join(fx.ws, "docs", "contact.md"), NOTES);
    await fx.config({ allow: [allow], publicNotes: shared });
    const after = await fx.run(["card", "prepare", PROJECT]);
    expect(after.code, after.stdout).toBe(0);
    expect(after.stderr).not.toContain("matched nothing");
  });

  test("an entry at the notes' path that nothing used is reported once, by the notes scan", async () => {
    const allow = `    - { target: demo-public, path: ${NOTES_PATH}, rule: "builtin:email", fingerprint: 0123456789abcdef, reason: Old }`;
    const fx = await notesWorkspace(NOTES, { allow: [allow] });
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr.split("matched nothing").length - 1).toBe(1);
    expect(result.stderr).toContain(`path ${NOTES_PATH}, rule builtin:email`);
  });

  test("card.notes: CARD.md is refused, so an approval for the notes never approves the card", async () => {
    const fx = await notesWorkspace(NOTES, {}, "CARD.md");
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(
      'reserved notes path "CARD.md": it names the rendered card in scan.allow; choose another path, such as one under notes/',
    );
  });
});

describe("a build that reuses the card", () => {
  test("the guardrail holds when the limit is lowered after the build", async () => {
    const fx = await localWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
    const card = await readFile(fx.state("snapshot", "projects", PROJECT, "CARD.md"), "utf8");
    const chars = Array.from(card).length;
    await fx.config({ maxCardChars: 500 });
    const second = await fx.run(["build", "--project", PROJECT]);
    expect(second.code).toBe(6);
    expect(second.stdout).toMatch(/^demo-public {3}✖ card_invalid$/m);
    expect(second.stderr).toContain(
      `projects/demo-public/CARD.md holds ${chars} characters, over limits.maxCardChars (500); shorten .askfolio/cards/demo-public/card.json and run: askfolio card check demo-public, or raise defaults.limits.maxCardChars in askfolio.yaml`,
    );
    await fx.config({ maxCardChars: 40_000 });
    const third = await fx.run(["build", "--project", PROJECT]);
    expect(third.code).toBe(0);
    expect(third.stdout).toMatch(/^demo-public {3}reused$/m);
  });

  test("removing the allow entry of a notes finding fails the next build, as for the profile", async () => {
    const withAddress = `${NOTES}Contact: ${ADDRESS}\n`;
    const allow = `    - { target: demo-public, path: ${NOTES_PATH}, rule: "builtin:email", fingerprint: ${fingerprintOf(ADDRESS)}, reason: Approved by the owner }`;
    const fx = await notesWorkspace(withAddress, { allow: [allow] });
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
    expect((await fx.run(["build", "--project", PROJECT])).stdout).toMatch(
      /^demo-public {3}reused$/m,
    );
    await fx.config({ publicNotes: NOTES_PATH });
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain(
      `secret scan failed for demo-public (owner notes ${NOTES_PATH})`,
    );
  });
});

describe("a targeted build checks the projects it leaves in the snapshot", () => {
  const OTHER = "demo-private" as const;

  async function buildAll(fx: Workspace, cards: Partial<Record<Id, CardJson>> = {}): Promise<void> {
    await prepare(fx, ...IDS);
    for (const id of IDS) await writeCard(fx, id, cards[id] ?? passingCard(id));
    const build = await fx.run(["build"]);
    expect(build.code, build.stderr).toBe(0);
    expect((await pushDryRun(fx)).code).toBe(0);
  }
  async function pushDryRun(fx: Workspace) {
    const target = join(await tempDir("askfolio-notes-target-"), "snapshot");
    return fx.run(["push", "--target", `local:${target}`, "--dry-run"]);
  }
  const sizeOf = async (fx: Workspace, id: Id) =>
    Array.from(await readFile(fx.state("snapshot", "projects", id, "CARD.md"), "utf8")).length;

  test("a card of a project not selected, over a lowered limit, fails the build and leaves the snapshot not pushable", async () => {
    const fx = await localWorkspace();
    const base = passingCard(OTHER);
    const longer = { ...base, whatItIs: Array(12).fill(base.whatItIs).join(" ") } as CardJson;
    await buildAll(fx, { [OTHER]: longer });
    const small = await sizeOf(fx, PROJECT);
    const large = await sizeOf(fx, OTHER);
    expect(large).toBeGreaterThan(small);
    const max = Math.max(small, await sizeOf(fx, "demo-summary"));
    expect(large).toBeGreaterThan(max);

    await fx.config({ maxCardChars: max });
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(6);
    expect(build.stdout).toMatch(/^demo-public {3}reused$/m);
    expect(build.stderr).toContain(
      `demo-private (not selected, kept from the previous build): projects/demo-private/CARD.md holds ${large} characters, over limits.maxCardChars (${max}); shorten .askfolio/cards/demo-private/card.json and run: askfolio card check demo-private, or raise defaults.limits.maxCardChars in askfolio.yaml; then run: askfolio build --project demo-private`,
    );
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain(
      "askfolio.yaml changed after the last complete build: run askfolio build",
    );
    expect(push.stderr).toContain("✖ build_stale");

    // Once the limit lets the card through, the same targeted build makes the snapshot pushable.
    await fx.config({ maxCardChars: large });
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("a removed allow entry that the notes of a project not selected need does the same", async () => {
    const path = "notes/demo-private.md";
    const allow = `    - { target: demo-private, path: ${path}, rule: "builtin:email", fingerprint: ${fingerprintOf(ADDRESS)}, reason: Approved by the owner }`;
    const fx = await localWorkspace({ privateNotes: path, allow: [allow] });
    await mkdir(join(fx.ws, "notes"));
    await writeFile(join(fx.ws, ...path.split("/")), `${NOTES}Contact: ${ADDRESS}\n`);
    await buildAll(fx);

    await fx.config({ privateNotes: path });
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain(
      `demo-private (not selected, kept from the previous build): secret scan failed for demo-private (owner notes ${path}): 1 finding; see .askfolio/reports/demo-private.notes.secrets.json; then run: askfolio build --project demo-private`,
    );
    const push = await pushDryRun(fx);
    expect(push.code).toBe(10);
    expect(push.stderr).toContain("build_stale");

    await fx.config({ privateNotes: path, allow: [allow] });
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
    expect((await pushDryRun(fx)).code).toBe(0);
  });

  test("notes of a project not selected that can no longer be used are named by the build", async () => {
    const path = "notes/demo-private.md";
    const fx = await localWorkspace({ privateNotes: path });
    await mkdir(join(fx.ws, "notes"));
    await writeFile(join(fx.ws, ...path.split("/")), NOTES);
    await buildAll(fx);
    await rm(join(fx.ws, ...path.split("/")));
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(3);
    expect(build.stderr).toContain(
      `demo-private (not selected, kept from the previous build): owner notes "${path}" of demo-private not found`,
    );
  });

  test("build --force --no-cards does not keep a real card over the limit; the placeholder stays exempt", async () => {
    const fx = await localWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
    const card = await readFile(fx.state("snapshot", "projects", PROJECT, "CARD.md"), "utf8");
    const chars = Array.from(card).length;
    await fx.config({ maxCardChars: 100 });
    const forced = await fx.run(["build", "--project", PROJECT, "--force", "--no-cards"]);
    expect(forced.code).toBe(6);
    expect(forced.stdout).toMatch(/^demo-public {3}✖ card_invalid$/m);
    expect(forced.stderr).toContain(
      `projects/demo-public/CARD.md holds ${chars} characters, over limits.maxCardChars (100)`,
    );
    expect(await readFile(fx.state("snapshot", "projects", PROJECT, "CARD.md"), "utf8")).toBe(card);
    // A project never built gets the placeholder, which no limit refuses.
    const fresh = await localWorkspace({ maxCardChars: 10 });
    const placeholder = await fresh.run(["build", "--project", OTHER, "--no-cards"]);
    expect(placeholder.code, placeholder.stderr).toBe(0);
    expect(placeholder.stdout).toMatch(/^demo-private {3}.*card · pending \(--no-cards\)$/m);
  });
});

describe("card check on several projects", () => {
  test("unusable notes fail their card with exit 3; the other cards are checked; no passing preview survives", async () => {
    const fx = await notesWorkspace();
    await prepare(fx, PROJECT, "demo-private");
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    expect((await check(fx, PROJECT, "demo-private")).code).toBe(0);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(true);

    await rm(join(fx.ws, ...NOTES_PATH.split("/")));
    await writeCard(fx, "demo-private", { ...passingCard("demo-private"), highlights: [] });
    const { code, cards } = await check(fx, PROJECT, "demo-private");
    expect(code).toBe(3);
    const [notes, other] = cards;
    expect(notes).toMatchObject({ id: PROJECT, status: "failed" });
    expect(notes?.errors).toEqual([
      {
        step: "notes",
        field: "card.notes",
        message: `owner notes "${NOTES_PATH}" of demo-public not found; create it, or remove card.notes of demo-public from askfolio.yaml`,
      },
    ]);
    expect(other).toMatchObject({ id: "demo-private", status: "failed" });
    expect(other?.errors[0]?.step).toBe("schema");
    // The obsolete result of demo-public is replaced, and its passing preview is gone.
    expect(await readJson(fx.prepared(PROJECT, "check.json"))).toEqual(notes);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(false);
    const human = await fx.run(["card", "check", PROJECT, "demo-private"]);
    expect(human.code).toBe(3);
    expect(human.stdout).toContain(
      `✖ demo-public    invalid_config: owner notes "${NOTES_PATH}" of demo-public not found`,
    );
    expect(human.stdout).toContain("✖ demo-private   card.json failed");
  });
});

describe("a prepare.json this CLI cannot read: another version, or damaged", () => {
  async function unreadable(
    damage: (prepare: Record<string, unknown>) => string,
  ): Promise<{ fx: Workspace; card: string }> {
    const fx = await localWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const path = fx.prepared(PROJECT, "prepare.json");
    await writeFile(path, damage(await readJson<Record<string, unknown>>(path)));
    return { fx, card: await readFile(fx.prepared(PROJECT, "card.json"), "utf8") };
  }
  /** The layout of the previous CLI: no `ownerNotesSha256`, the previous prompt version. */
  const older = ({ ownerNotesSha256: _, ...rest }: Record<string, unknown>) =>
    `${JSON.stringify({ ...rest, cardPromptVersion: "card-public@3" }, null, 2)}\n`;
  const message =
    ".askfolio/cards/demo-public/prepare.json cannot be read by this version of the CLI (prepared by another version, or damaged); run: askfolio card prepare demo-public, update card.json (the previous one is previous-card.json), then askfolio card check demo-public";

  test.each([
    { name: "written by the previous CLI", damage: older },
    { name: "of this CLI, truncated", damage: () => "{" },
    {
      name: "of this CLI, with one invalid field",
      damage: (prepare: Record<string, unknown>) =>
        `${JSON.stringify({ ...prepare, filesHash: "not-a-hash" }, null, 2)}\n`,
    },
  ])(
    "$name: card check and build report it stale, not missing, with a message true of both",
    async ({ damage }) => {
      const { fx } = await unreadable(damage);
      const { code, cards } = await check(fx);
      expect(code).toBe(6);
      expect(cards[0]).toMatchObject({
        status: "stale",
        errors: [{ step: "stale", field: null, message }],
      });
      const build = await fx.run(["build", "--project", PROJECT]);
      expect(build.code).toBe(6);
      expect(build.stderr).toContain(`demo-public: ${message}`);
      expect(`${build.stderr}${build.stdout}`).not.toContain("was prepared by another version");
    },
  );

  test("card prepare moves its card.json to previous-card.json", async () => {
    const { fx, card } = await unreadable(older);
    await prepare(fx);
    expect(await readFile(fx.prepared(PROJECT, "previous-card.json"), "utf8")).toBe(card);
    expect(existsSync(fx.prepared(PROJECT, "card.json"))).toBe(false);
  });
});
