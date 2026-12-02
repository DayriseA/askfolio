// The commands of task 07 run in-process against temporary workspaces and fixture repositories:
// init (criterion 2), project add (3, 4), project update (5), project remove (6), the global flags
// and JSON mode (7), the workspace lock (8).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LockFileSchema } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { UNBUILT_HASH } from "../src/lock-file.js";
import { cliVersion } from "../src/version.js";
import { fencedBlocks, readDoc } from "./docs.js";
import { cli, commit, fileUrl, fixtureRepo, git, tempDir, testEnv, workspace } from "./helpers.js";

async function read(path: string): Promise<string> {
  return readFile(path, "utf8");
}

async function lockOf(ws: string) {
  return LockFileSchema.parse(JSON.parse(await read(join(ws, ".askfolio", "lock.json"))));
}

const short = (hash: string) => hash.slice(0, 10);

describe("askfolio init (docs/07 §2.1)", () => {
  test("creates the workspace in an empty directory, then changes nothing", async () => {
    const ws = await tempDir();
    const first = await cli(
      ["init", "--owner-name", "Test Owner", "--owner-email", "owner@example.com"],
      { cwd: ws },
    );
    expect(first.code, first.stderr).toBe(0);
    expect(first.stdout).toBe(
      [
        "✔ created askfolio.yaml",
        "✔ created profile/PROFILE.md (edit it: no phone number, no postal address)",
        "✔ created .askfolio/ and added it to .gitignore",
        "Next: askfolio project add <id> --source <url|path> --tier <tier>",
        "",
      ].join("\n"),
    );
    expect(parseYaml(await read(join(ws, "askfolio.yaml")))).toEqual({
      version: 1,
      owner: { name: "Test Owner", emails: ["owner@example.com"] },
      profile: "profile/PROFILE.md",
      projects: [],
    });
    // The PROFILE.md template of docs/04 §7 (its `##` lines would end a section() lookup).
    const template = fencedBlocks(readDoc("04-snapshot-and-manifest.md"), "markdown").find((b) =>
      b.startsWith("# Jane Doe\n## Summary\n"),
    );
    expect(template).toBeDefined();
    expect(await read(join(ws, "profile", "PROFILE.md"))).toBe(
      template?.replace("# Jane Doe", "# Test Owner"),
    );
    expect((await stat(join(ws, ".askfolio"))).isDirectory()).toBe(true);
    expect(await read(join(ws, ".gitignore"))).toBe(".askfolio/\n");
    expect(existsSync(join(ws, ".askfolio", ".busy"))).toBe(false);
    // No agent instruction file (AGENTS.md, CLAUDE.md or the like): docs/07 §2.1, D21.
    expect((await readdir(ws)).sort()).toEqual([
      ".askfolio",
      ".gitignore",
      "askfolio.yaml",
      "profile",
    ]);
    expect(await readdir(join(ws, "profile"))).toEqual(["PROFILE.md"]);

    const files = ["askfolio.yaml", "profile/PROFILE.md", ".gitignore"];
    const before = await Promise.all(files.map((f) => read(join(ws, f))));
    const second = await cli(["init", "--owner-name", "Someone Else"], { cwd: ws });
    expect(second.code).toBe(0);
    expect(second.stdout).not.toContain("✔");
    expect(await Promise.all(files.map((f) => read(join(ws, f))))).toEqual(before);
  });

  test("--workspace, an existing .gitignore and a placeholder owner", async () => {
    const parent = await tempDir();
    const ws = join(parent, "agent");
    await mkdir(ws);
    await writeFile(join(ws, ".gitignore"), "node_modules/");
    const result = await cli(["init", "--workspace", "agent"], { cwd: parent });
    expect(result.code, result.stderr).toBe(0);
    expect(await read(join(ws, ".gitignore"))).toBe("node_modules/\n.askfolio/\n");
    expect(parseYaml(await read(join(ws, "askfolio.yaml"))).owner).toEqual({
      name: "Your Name",
      emails: [],
    });
  });

  test("an existing invalid askfolio.yaml exits 3 and creates nothing", async () => {
    const ws = await tempDir();
    await writeFile(
      join(ws, "askfolio.yaml"),
      "version: 2\nowner: { name: J, emails: [] }\nprojects: []\n",
    );
    const result = await cli(["init"], { cwd: ws });
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("askfolio.yaml:1:10: unsupported config version 2; expected 1");
    expect(existsSync(join(ws, "profile"))).toBe(false);
    expect(existsSync(join(ws, ".askfolio"))).toBe(false);
  });
});

describe("askfolio project add (docs/07 §2.2)", () => {
  test("pins a local branch, appends to askfolio.yaml with comments preserved, writes lock.json", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await git(repo, "checkout", "-q", "-b", "release");
    const head = await commit(repo, "release work");
    await git(repo, "checkout", "-q", "main");
    const config = join(ws, "askfolio.yaml");
    const original = `# My agent\n${(await read(config)).replace("projects: []", "projects: [] # added by the CLI")}\n# end\n`;
    await writeFile(config, original);

    const now = new Date("2026-10-22T08:00:00.000Z");
    const result = await cli(
      ["project", "add", "demo", "--source", repo, "--tier", "private", "--ref", "release"],
      { cwd: ws, now },
    );
    expect(result.code, result.stderr).toBe(0);
    const committedAt = new Date(
      Number(await git(repo, "show", "-s", "--format=%ct", head)) * 1000,
    );
    expect(result.stdout).toBe(
      `✔ demo: ${repo} release → ${short(head)} (${committedAt.toISOString().slice(0, 10)})\n` +
        "Added to askfolio.yaml as tier private.\n" +
        "Next: askfolio card prepare demo, write and check its card.json (askfolio card check demo), then askfolio build\n",
    );
    const after = await read(config);
    expect(after).toBe(
      original.replace(
        "projects: [] # added by the CLI\n",
        `projects: # added by the CLI\n  - id: demo\n    title: demo\n    source: ${repo}\n    ref: release\n    tier: private\n`,
      ),
    );

    const lock = await lockOf(ws);
    expect(lock).toMatchObject({
      lockVersion: 1,
      cliVersion: cliVersion(),
      configSha256: UNBUILT_HASH,
    });
    expect(lock.projects.demo).toEqual({
      ref: "release",
      commit: head,
      committedAt: committedAt.toISOString().replace(".000Z", "Z"),
      source: { kind: "local", path: repo, resolvedRef: "refs/heads/release" },
      pinnedAt: "2026-10-22T08:00:00Z",
      tier: "private",
      filesKey: UNBUILT_HASH,
      filesHash: null,
      cardKey: UNBUILT_HASH,
      cardPromptVersion: "card-private@5",
      cardSource: "none",
      cardPending: false,
      dirHash: null,
      builtAt: null,
    });
  });

  test("pins a remote source through the owner's git configuration, into the cache", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    const head = await git(repo, "rev-parse", "HEAD");
    // The owner's git configuration maps the https URL to a local repository (url.insteadOf).
    const env = await testEnv({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${fileUrl(repo)}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://git.example.test/jane/demo.git",
    });
    const result = await cli(
      [
        "project",
        "add",
        "demo",
        "--source",
        "https://git.example.test/jane/demo.git",
        "--tier",
        "public",
        "--title",
        "Demo",
      ],
      { cwd: ws, env },
    );
    expect(result.code, result.stderr).toBe(0);
    expect((await lockOf(ws)).projects.demo).toMatchObject({
      commit: head,
      ref: "main",
      source: {
        kind: "git",
        url: "https://git.example.test/jane/demo.git",
        resolvedRef: "refs/heads/main",
      },
    });
    expect(
      await git(join(ws, ".askfolio", "cache", "demo.git"), "rev-parse", "refs/askfolio/pin"),
    ).toBe(head);
  });

  test("defaults.ref applies when --ref is not given", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await git(repo, "branch", "stable");
    const config = join(ws, "askfolio.yaml");
    await writeFile(
      config,
      (await read(config)).replace("projects: []", "defaults:\n  ref: stable\nprojects: []"),
    );
    const result = await cli(["project", "add", "demo", "--source", repo, "--tier", "public"], {
      cwd: ws,
    });
    expect(result.code, result.stderr).toBe(0);
    expect((await lockOf(ws)).projects.demo?.source.resolvedRef).toBe("refs/heads/stable");
    expect(await read(config)).not.toContain("    ref:");
  });

  test("a branch and a tag with the same name: ref_not_found; heads/ and tags/ resolve; short hash refused", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    const first = await git(repo, "rev-parse", "HEAD");
    await git(repo, "branch", "v1");
    const second = await commit(repo, "second");
    await git(repo, "tag", "v1");

    const both = await cli(
      ["project", "add", "a", "--source", repo, "--tier", "public", "--ref", "v1"],
      { cwd: ws },
    );
    expect(both.code).toBe(4);
    expect(both.stderr).toContain("ref_not_found");

    const heads = await cli(
      ["project", "add", "b", "--source", repo, "--tier", "public", "--ref", "heads/v1"],
      { cwd: ws },
    );
    expect(heads.code, heads.stderr).toBe(0);
    const tags = await cli(
      ["project", "add", "c", "--source", repo, "--tier", "public", "--ref", "tags/v1"],
      { cwd: ws },
    );
    expect(tags.code, tags.stderr).toBe(0);
    const lock = await lockOf(ws);
    expect(lock.projects.b?.commit).toBe(first);
    expect(lock.projects.c?.commit).toBe(second);
    expect(Object.keys(lock.projects)).toEqual(["b", "c"]);

    const abbreviated = await cli(
      ["project", "add", "d", "--source", repo, "--tier", "public", "--ref", first.slice(0, 7)],
      { cwd: ws },
    );
    expect(abbreviated.code).toBe(3);
    expect(abbreviated.stderr).toContain(
      `ambiguous ref "${first.slice(0, 7)}": use a full commit hash, a branch or a tag`,
    );
  });

  test("invalid id, tier, duplicate id, bad sources: exit 3, nothing written", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    const config = join(ws, "askfolio.yaml");
    const before = await read(config);
    const cases: [string[], string][] = [
      [
        ["project", "add", "My_App", "--source", repo, "--tier", "public"],
        'invalid project id "My_App"',
      ],
      [
        ["project", "add", "profile", "--source", repo, "--tier", "public"],
        'reserved project id "profile"',
      ],
      [["project", "add", "app", "--source", repo, "--tier", "secret"], 'invalid tier "secret"'],
      [
        ["project", "add", "app", "--source", "http://example.com/x.git", "--tier", "public"],
        "insecure source URL",
      ],
      [
        [
          "project",
          "add",
          "app",
          "--source",
          "https://jane:pw@example.com/x.git",
          "--tier",
          "public",
        ],
        "credentials must not appear",
      ],
      [["project", "add", "app", "--source", ws, "--tier", "public"], "is not a git repository"],
    ];
    for (const [argv, message] of cases) {
      const result = await cli(argv, { cwd: ws });
      expect(result.code, argv.join(" ")).toBe(3);
      expect(result.stderr).toContain(message);
      expect(result.stderr).not.toContain(":pw@");
    }
    expect(await read(config)).toBe(before);
    expect(existsSync(join(ws, ".askfolio", "lock.json"))).toBe(false);

    expect(
      (await cli(["project", "add", "app", "--source", repo, "--tier", "public"], { cwd: ws }))
        .code,
    ).toBe(0);
    const duplicate = await cli(["project", "add", "app", "--source", repo, "--tier", "public"], {
      cwd: ws,
    });
    expect(duplicate.code).toBe(3);
    expect(duplicate.stderr).toMatch(/^askfolio\.yaml:\d+:\d+: duplicate project id "app"$/m);
  });

  test("an unknown ref or an unreachable remote exits 4 and writes nothing", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    const config = join(ws, "askfolio.yaml");
    const before = await read(config);
    const unknown = await cli(
      ["project", "add", "a", "--source", repo, "--tier", "public", "--ref", "nope"],
      { cwd: ws },
    );
    expect(unknown.code).toBe(4);
    expect(unknown.stderr).toContain("ref_not_found");
    const env = await testEnv({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${fileUrl(join(ws, "missing.git"))}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://git.example.test/missing.git",
    });
    const unreachable = await cli(
      [
        "project",
        "add",
        "a",
        "--source",
        "https://git.example.test/missing.git",
        "--tier",
        "public",
      ],
      { cwd: ws, env },
    );
    expect(unreachable.code).toBe(4);
    expect(unreachable.stderr).toContain("source_unreachable");
    expect(await read(config)).toBe(before);
  });
});

describe("askfolio project update (docs/07 §2.3)", () => {
  test("moves the pin after a new commit; unchanged otherwise", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    expect(
      (await cli(["project", "add", "demo", "--source", repo, "--tier", "public"], { cwd: ws }))
        .code,
    ).toBe(0);
    const old = (await lockOf(ws)).projects.demo?.commit ?? "";

    const unchanged = await cli(["project", "update", "demo"], { cwd: ws });
    expect(unchanged.code, unchanged.stderr).toBe(0);
    expect(unchanged.stdout).toBe(`· demo: main ${short(old)} unchanged\n`);

    await commit(repo, "two");
    const head = await commit(repo, "three");
    const moved = await cli(["project", "update", "demo"], { cwd: ws });
    expect(moved.code, moved.stderr).toBe(0);
    expect(moved.stdout).toBe(`✔ demo: main ${short(old)} → ${short(head)} (2 commits)\n`);
    expect((await lockOf(ws)).projects.demo?.commit).toBe(head);
  });

  test("--all updates every project; --ref rewrites askfolio.yaml", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await cli(["project", "add", "a", "--source", repo, "--tier", "public"], { cwd: ws });
    await cli(["project", "add", "b", "--source", repo, "--tier", "private"], { cwd: ws });
    const head = await commit(repo, "next");
    await git(repo, "tag", "v2");

    const all = await cli(["project", "update", "--all", "--json"], { cwd: ws });
    expect(all.code, all.stderr).toBe(0);
    const report = JSON.parse(all.stdout) as {
      projects: { id: string; status: string; commits: number }[];
    };
    expect(report.projects.map((p) => [p.id, p.status, p.commits])).toEqual([
      ["a", "moved", 1],
      ["b", "moved", 1],
    ]);

    const config = join(ws, "askfolio.yaml");
    const before = await read(config);
    const ref = await cli(["project", "update", "b", "--ref", "v2"], { cwd: ws });
    expect(ref.code, ref.stderr).toBe(0);
    expect(await read(config)).toBe(
      before.replace("    tier: private\n", "    ref: v2\n    tier: private\n"),
    );
    expect((await lockOf(ws)).projects.b).toMatchObject({
      ref: "v2",
      commit: head,
      source: { resolvedRef: "refs/tags/v2" },
    });

    const unknownRef = await cli(["project", "update", "a", "--ref", "nope"], { cwd: ws });
    expect(unknownRef.code).toBe(4);
    expect(await read(config)).toBe(
      before.replace("    tier: private\n", "    ref: v2\n    tier: private\n"),
    );
  });

  test("lock.json is not rewritten when no pin moves", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await cli(["project", "add", "demo", "--source", repo, "--tier", "public"], { cwd: ws });
    const lockPath = join(ws, ".askfolio", "lock.json");
    const written = await read(lockPath);
    const older = written.replace(`"cliVersion": "${cliVersion()}"`, '"cliVersion": "0.0.9"');
    expect(older).not.toBe(written);
    await writeFile(lockPath, older);
    const result = await cli(["project", "update", "--all"], { cwd: ws });
    expect(result.code, result.stderr).toBe(0);
    expect(await read(lockPath)).toBe(older);
    const same = await cli(["project", "update", "demo", "--ref", "main"], { cwd: ws });
    expect(same.code, same.stderr).toBe(0);
    expect(await read(lockPath)).not.toBe(older);
    expect((await lockOf(ws)).cliVersion).toBe(cliVersion());
  });

  test("usage and unknown ids", async () => {
    const ws = await workspace();
    expect((await cli(["project", "update"], { cwd: ws })).code).toBe(2);
    expect((await cli(["project", "update", "a", "--all"], { cwd: ws })).code).toBe(2);
    expect((await cli(["project", "update", "--all", "--ref", "main"], { cwd: ws })).code).toBe(2);
    const unknown = await cli(["project", "update", "nope"], { cwd: ws });
    expect(unknown.code).toBe(3);
    expect(unknown.stderr).toContain('unknown project id "nope"');
  });
});

describe("askfolio project remove (docs/07 §2.4)", () => {
  test("removes the entry, its lock entry, snapshot directory and cache", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await cli(["project", "add", "a", "--source", repo, "--tier", "public"], { cwd: ws });
    await cli(["project", "add", "b", "--source", repo, "--tier", "public"], { cwd: ws });
    const config = join(ws, "askfolio.yaml");
    const withBoth = await read(config);
    const snapshot = join(ws, ".askfolio", "snapshot", "projects", "a");
    const cache = join(ws, ".askfolio", "cache", "a.git");
    await mkdir(join(snapshot, "files"), { recursive: true });
    await writeFile(join(snapshot, "CARD.md"), "# A\n");
    await mkdir(cache, { recursive: true });

    const result = await cli(["project", "remove", "a"], { cwd: ws });
    expect(result.code, result.stderr).toBe(0);
    expect(await read(config)).toBe(
      withBoth.replace(`  - id: a\n    title: a\n    source: ${repo}\n    tier: public\n`, ""),
    );
    expect(Object.keys((await lockOf(ws)).projects)).toEqual(["b"]);
    expect(existsSync(snapshot)).toBe(false);
    expect(existsSync(cache)).toBe(false);

    const unknown = await cli(["project", "remove", "a"], { cwd: ws });
    expect(unknown.code).toBe(3);
    expect(unknown.stderr).toContain('unknown project id "a"');

    expect((await cli(["project", "remove", "b"], { cwd: ws })).code).toBe(0);
    expect(parseYaml(await read(config)).projects).toEqual([]);
  });

  test("names lock.json only when it had an entry", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await cli(["project", "add", "a", "--source", repo, "--tier", "public"], { cwd: ws });
    await cli(["project", "add", "b", "--source", repo, "--tier", "public"], { cwd: ws });
    const pinned = await cli(["project", "remove", "a"], { cwd: ws });
    expect(pinned.stdout.split("\n")[0]).toBe(
      "✔ removed a from askfolio.yaml and .askfolio/lock.json",
    );
    const lockPath = join(ws, ".askfolio", "lock.json");
    const lock = JSON.parse(await read(lockPath)) as { projects: Record<string, unknown> };
    lock.projects = {};
    await writeFile(lockPath, JSON.stringify(lock));
    const unpinned = await cli(["project", "remove", "b"], { cwd: ws });
    expect(unpinned.code, unpinned.stderr).toBe(0);
    expect(unpinned.stdout.split("\n")[0]).toBe("✔ removed b from askfolio.yaml");
  });

  test("refuses while a scan.allow entry targets the project", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    await cli(["project", "add", "a", "--source", repo, "--tier", "public"], { cwd: ws });
    const config = join(ws, "askfolio.yaml");
    await writeFile(
      config,
      `${await read(config)}scan:\n  allow:\n    - { target: a, path: x.ts, rule: "builtin:email", fingerprint: "*", reason: fixture }\n`,
    );
    const before = await read(config);
    const result = await cli(["project", "remove", "a"], { cwd: ws });
    expect(result.code).toBe(3);
    expect(result.stderr).toMatch(
      /^askfolio\.yaml:\d+:\d+: invalid allow entry #1: target "a" is the project being removed/m,
    );
    expect(await read(config)).toBe(before);
  });
});

describe("global flags, JSON mode and exit codes (docs/07 §1.1, §1.2)", () => {
  test("--json writes exactly one JSON document on stdout, logs on stderr", async () => {
    const ws = await workspace();
    const repo = await fixtureRepo();
    const ok = await cli(
      ["--json", "--verbose", "project", "add", "demo", "--source", repo, "--tier", "public"],
      { cwd: ws },
    );
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({
      project: { id: "demo", tier: "public", ref: "main" },
    });
    expect(ok.stderr).toContain("debug: git ");

    const outside = await tempDir();
    const failures: [string[], string, number, string][] = [
      [["--json", "bogus"], ws, 2, "invalid_request"],
      [["--json", "project", "add", "x", "--nope"], ws, 2, "invalid_request"],
      [["--json", "project", "add", "x", "--source", repo], ws, 2, "invalid_request"],
      [["--json", "init", "--all"], ws, 2, "invalid_request"],
      [["--json", "project", "remove", "x"], outside, 3, "workspace_not_found"],
      [
        ["--json", "project", "add", "demo", "--source", repo, "--tier", "public"],
        ws,
        3,
        "invalid_config",
      ],
      [
        ["--json", "project", "add", "x", "--source", repo, "--tier", "public", "--ref", "nope"],
        ws,
        4,
        "ref_not_found",
      ],
    ];
    for (const [argv, cwd, code, errorCode] of failures) {
      const result = await cli(argv, { cwd });
      expect(result.code, argv.join(" ")).toBe(code);
      const document = JSON.parse(result.stdout) as { error: { code: string; message: string } };
      expect(Object.keys(document)).toEqual(["error"]);
      expect(document.error.code).toBe(errorCode);
      expect(typeof document.error.message).toBe("string");
    }
  });

  test("workspace discovery walks up from the current directory", async () => {
    const ws = await workspace();
    const deep = join(ws, "a", "b");
    await mkdir(deep, { recursive: true });
    const result = await cli(["project", "update", "--all"], { cwd: deep });
    expect(result.code, result.stderr).toBe(0);
    const missing = await cli(["project", "update", "--all"], { cwd: await tempDir() });
    expect(missing.code).toBe(3);
    expect(missing.stderr).toContain("workspace_not_found");
    const flag = await cli(["project", "update", "--all", "--workspace", await tempDir()], {
      cwd: ws,
    });
    expect(flag.code).toBe(3);
  });

  test("--version, --help, an invalid environment variable", async () => {
    const ws = await workspace();
    const version = await cli(["--version"], { cwd: ws });
    expect(version).toMatchObject({ code: 0, stdout: `${cliVersion()}\n` });
    const help = await cli(["project", "add", "--help"], { cwd: ws });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("askfolio project add <id> --source <url|path>");
    expect(help.stdout).toContain("a relative --source path resolves against the workspace root");
    const env = await testEnv({ ASKFOLIO_LOG_LEVEL: "loud" });
    const invalid = await cli(["project", "update", "--all"], { cwd: ws, env });
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("ASKFOLIO_LOG_LEVEL");
    expect(invalid.stderr).not.toContain("loud");
  });

  test("--help on a command group lists its subcommands (task 35)", async () => {
    const cwd = await tempDir();
    for (const [group, subcommands] of [
      [
        "card",
        ["askfolio card prepare (<id>... | --all)", "askfolio card check (<id>... | --all)"],
      ],
      [
        "project",
        ["askfolio project add <id>", "askfolio project update", "askfolio project remove"],
      ],
      ["log", ["askfolio log export"]],
    ] as const) {
      const help = await cli([group, "--help"], { cwd });
      expect(help.code, help.stderr).toBe(0);
      expect(help.stderr).toBe("");
      expect(help.stdout).toContain(`Usage: askfolio ${group} <subcommand> [options]`);
      for (const usage of subcommands) expect(help.stdout).toContain(usage);
      const json = await cli(["--json", group, "-h"], { cwd });
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout).usage).toContain(subcommands[0]);
    }
    const bare = await cli(["card"], { cwd });
    expect(bare.code).toBe(2);
    expect(bare.stderr).toContain("missing card subcommand: prepare or check");
  });

  test("a variable another component reads is a debug line, a typo a warning (task 35)", async () => {
    const ws = await workspace();
    const env = await testEnv({
      ASKFOLIO_TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
      ASKFOLIO_PORT: "8787",
      ASKFOLIO_UNKNOWN_TEST: "1",
    });
    const quiet = await cli(["project", "update", "--all"], { cwd: ws, env });
    expect(quiet.code, quiet.stderr).toBe(0);
    expect(quiet.stderr).toContain(
      "warning: ASKFOLIO_UNKNOWN_TEST is not an Askfolio variable and is ignored",
    );
    expect(quiet.stderr).not.toContain("ASKFOLIO_TURNSTILE_SECRET");
    expect(quiet.stderr).not.toContain("ASKFOLIO_PORT");
    for (const verbose of [
      await cli(["--verbose", "project", "update", "--all"], { cwd: ws, env }),
      await cli(["project", "update", "--all"], {
        cwd: ws,
        env: { ...env, ASKFOLIO_LOG_LEVEL: "debug" },
      }),
    ]) {
      expect(verbose.code, verbose.stderr).toBe(0);
      expect(verbose.stderr).toContain(
        "debug: ASKFOLIO_TURNSTILE_SECRET is read by the service, not the CLI, and is ignored here",
      );
      expect(verbose.stderr).not.toContain("warning: ASKFOLIO_PORT");
      expect(verbose.stderr).not.toContain("1x0000000000000000000000000000000AA");
    }
  });
});

describe("workspace lock (docs/07 §1.2, exit 12)", () => {
  test("a command fails with workspace_busy while another process holds .askfolio/.busy", async () => {
    const ws = await workspace();
    const busy = join(ws, ".askfolio", ".busy");
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `require("fs").writeFileSync(${JSON.stringify(busy)}, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), command: "build" }), { flag: "wx" }); console.log("ready"); setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.on("data", () => resolve());
        holder.on("exit", () => reject(new Error("holder exited")));
      });
      const result = await cli(["--json", "project", "update", "--all"], { cwd: ws });
      expect(result.code).toBe(12);
      expect(JSON.parse(result.stdout).error.code).toBe("workspace_busy");
      expect(existsSync(busy)).toBe(true);
    } finally {
      holder.kill();
    }
  });

  test("a lock left by a process that is gone is taken over, and released", async () => {
    const ws = await workspace();
    const dead = spawn(process.execPath, ["-e", ""]);
    const pid = dead.pid ?? 0;
    await new Promise((resolve) => dead.on("exit", resolve));
    const busy = join(ws, ".askfolio", ".busy");
    await writeFile(
      busy,
      JSON.stringify({ pid, startedAt: "2026-01-01T00:00:00Z", command: "build" }),
    );
    const result = await cli(["project", "update", "--all"], { cwd: ws });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("stale workspace lock");
    expect(existsSync(busy)).toBe(false);
  });
});
