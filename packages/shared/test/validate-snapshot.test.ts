import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  CARD_PROMPT_VERSIONS,
  type CardProvenance,
  cardProvenanceLine,
  SNAPSHOT_LIMIT_DEFAULTS,
  SUPPORTED_FORMAT_VERSIONS,
  snapshotVersionOf,
} from "../src/index.js";
import {
  FIXTURE_BUILT_AT,
  type FixtureProject,
  fixtureProjects,
  type SnapshotValidation,
  treeHash,
  validateSnapshot,
  writeFixtureSnapshot,
} from "../src/node/index.js";
import { readDoc, section } from "./docs.js";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) {
    await makeWritable(root).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (entry.isFile()) await chmod(path, 0o644);
  }
}

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-snapshot-"));
  roots.push(root);
  return root;
}

async function fixture(projects: FixtureProject[] = fixtureProjects({ withPrivate: true })) {
  const dir = join(await tempDir(), "snapshot");
  await writeFixtureSnapshot(dir, { projects });
  return dir;
}

function rulesOf(result: SnapshotValidation): number[] {
  return result.ok ? [] : [...new Set(result.violations.map((v) => v.rule))];
}

// biome-ignore lint/suspicious/noExplicitAny: the tests mutate arbitrary fields of parsed JSON.
type Loose = Record<string, any>;

async function editJson(path: string, edit: (value: Loose) => void): Promise<void> {
  const value = JSON.parse(await readFile(path, "utf8")) as Loose;
  edit(value);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Recomputes the dirHash of a project after a mutation, so only the rule under test fails. */
async function rehash(dir: string, id: string): Promise<void> {
  const dirHash = await treeHash(join(dir, "projects", id));
  await editJson(join(dir, "manifest.json"), (manifest) => {
    const project = manifest.projects.find((p: { id: string }) => p.id === id);
    project.dirHash = dirHash;
  });
}

/** A real file one byte above the default limit, in demo-public's files/ (dirHash updated). */
async function writeOversizeFile(dir: string): Promise<void> {
  await mkdir(join(dir, "projects/demo-public/files/data"));
  await writeFile(
    join(dir, "projects/demo-public/files/data/large.txt"),
    "x".repeat(SNAPSHOT_LIMIT_DEFAULTS.maxFileBytes + 1),
  );
  await rehash(dir, "demo-public");
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("writeFixtureSnapshot and validateSnapshot", () => {
  test.each([
    ["public, private and summary-only", fixtureProjects({ withPrivate: true })],
    ["public and summary-only", fixtureProjects()],
    ["public only", fixtureProjects().filter((p) => p.tier === "public")],
    ["summary-only only", fixtureProjects().filter((p) => p.tier === "summary-only")],
    ["no project", []],
  ])("a fixture with %s validates", async (_, projects) => {
    const dir = await fixture(projects);
    const result = await validateSnapshot(dir, {
      supportedFormatVersions: SUPPORTED_FORMAT_VERSIONS,
    });
    expect(result.ok ? [] : result.violations).toEqual([]);
    expect(result.ok && result.manifest.projects.map((p) => p.id)).toEqual(
      projects.map((p) => p.id),
    );
  });

  test("the layout of docs/02 §5.2: summary-only has no files/", async () => {
    const dir = await fixture();
    expect((await readdir(dir)).sort()).toEqual([
      "index.md",
      "manifest.json",
      "profile",
      "projects",
    ]);
    expect(await readdir(join(dir, "profile"))).toEqual(["PROFILE.md"]);
    expect((await readdir(join(dir, "projects"))).sort()).toEqual([
      "demo-private",
      "demo-public",
      "demo-summary",
    ]);
    expect((await readdir(join(dir, "projects/demo-public"))).sort()).toEqual([
      "CARD.md",
      "files",
      "meta.json",
    ]);
    expect((await readdir(join(dir, "projects/demo-summary"))).sort()).toEqual([
      "CARD.md",
      "meta.json",
    ]);
    const meta = JSON.parse(await readFile(join(dir, "projects/demo-summary/meta.json"), "utf8"));
    expect(meta.stats.fileCount).toBeGreaterThan(0); // measured on the filtered set, not shipped
  });

  test("returns the version of its builtAt; refuses a non-empty directory", async () => {
    const dir = join(await tempDir(), "s");
    const builtAt = "2026-11-02T08:30:15Z";
    const result = await writeFixtureSnapshot(dir, { projects: fixtureProjects(), builtAt });
    expect(result.version).toBe("20261102T083015Z");
    expect(result.version).toBe(snapshotVersionOf(result.manifest.builtAt));
    await expect(writeFixtureSnapshot(dir, { projects: fixtureProjects() })).rejects.toThrow(
      /not empty/,
    );
    const defaultDir = join(await tempDir(), "d");
    const defaults = await writeFixtureSnapshot(defaultDir, { projects: [] });
    expect(defaults.manifest.builtAt).toBe(FIXTURE_BUILT_AT);
  });

  test("index.md follows the line format of docs/04 §7", async () => {
    const dir = await fixture();
    const lines = (await readFile(join(dir, "index.md"), "utf8")).split("\n");
    expect(lines[0]).toBe("# Projects of Jane Doe");
    const projectLines = lines.filter((line) => line.startsWith("- "));
    expect(projectLines).toHaveLength(3);
    for (const line of projectLines) {
      expect(line).toMatch(
        /^- \*\*[^*]+\*\* \(`project:[a-z0-9-]+`, (public|private|summary-only)\)\. .+ Stack: .+\. Card: `projects\/[a-z0-9-]+\/CARD\.md`$/,
      );
    }
  });

  test("CARD.md follows the structure of docs/04 §6.4", async () => {
    const dir = await fixture();
    const headings = section(readDoc("04-snapshot-and-manifest.md"), "### 6.4")
      .match(/`[A-Z][a-z]+(?:,? [a-z]+)*`/g)
      ?.map((h) => h.slice(1, -1))
      .filter((h) => h !== "Modules");
    for (const id of ["demo-public", "demo-private", "demo-summary"]) {
      const card = await readFile(join(dir, "projects", id, "CARD.md"), "utf8");
      const h2 = card
        .split("\n")
        .filter((line) => line.startsWith("## "))
        .map((line) => line.slice(3));
      expect(h2).toEqual(headings);
      const meta = JSON.parse(await readFile(join(dir, "projects", id, "meta.json"), "utf8"));
      expect(meta.cardSource).toBe("local");
      expect(meta).not.toHaveProperty("cardModel");
      expect(card.split("\n")[2]).toBe(cardProvenanceLine(meta));
      expect(card.split("\n")[2]).toBe(
        `> Card written by a local agent following the public prompt \`${meta.cardPromptVersion}\`. Tier: ${meta.tier}.`,
      );
      expect(card).not.toContain("reviewed");
      expect(card.includes("### Modules")).toBe(id === "demo-summary");
    }
  });
});

describe("each rule of docs/04 §3.3 rejects its mutation", () => {
  const cases: [number, string, (dir: string) => Promise<void>][] = [
    [1, "manifest.json missing", (dir) => rm(join(dir, "manifest.json"))],
    [1, "manifest.json unparsable", (dir) => writeFile(join(dir, "manifest.json"), "{")],
    [
      1,
      "unsupported formatVersion",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.formatVersion = 2)),
    ],
    [
      1,
      "manifest failing the schema",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.owner = {})),
    ],
    [2, "an extra top-level entry", (dir) => writeFile(join(dir, "notes.txt"), "x")],
    [2, "an extra top-level directory", (dir) => mkdir(join(dir, ".git"))],
    [2, "profile/ with another file", (dir) => writeFile(join(dir, "profile/photo.md"), "x")],
    [
      2,
      "a project directory with another entry",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/notes.md"), "x");
        await rehash(dir, "demo-public");
      },
    ],
    [
      3,
      "a wrong index.md hash",
      (dir) => writeFile(join(dir, "index.md"), "# Projects of someone else\n"),
    ],
    [3, "PROFILE.md missing", (dir) => rm(join(dir, "profile/PROFILE.md"))],
    [3, "index.md missing", (dir) => rm(join(dir, "index.md"))],
    [4, "an unlisted project directory", (dir) => mkdir(join(dir, "projects/ghost"))],
    [
      4,
      "a listed project without a directory",
      (dir) => rm(join(dir, "projects/demo-private"), { recursive: true }),
    ],
    [
      5,
      "an empty CARD.md",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/CARD.md"), "");
        await rehash(dir, "demo-public");
      },
    ],
    [
      5,
      "meta.json tier disagreeing with the manifest",
      async (dir) => {
        await editJson(join(dir, "projects/demo-private/meta.json"), (meta) => {
          meta.tier = "public";
        });
        await rehash(dir, "demo-private");
      },
    ],
    [
      5,
      "meta.json missing",
      async (dir) => {
        await rm(join(dir, "projects/demo-public/meta.json"));
        await rehash(dir, "demo-public");
      },
    ],
    [
      6,
      "files/ in a summary-only project",
      async (dir) => {
        await mkdir(join(dir, "projects/demo-summary/files"));
        await rehash(dir, "demo-summary");
      },
    ],
    [
      6,
      "files/ missing in a public project",
      async (dir) => {
        await rm(join(dir, "projects/demo-public/files"), { recursive: true });
        await rehash(dir, "demo-public");
      },
    ],
    [
      7,
      "a wrong dirHash",
      (dir) =>
        editJson(join(dir, "manifest.json"), (m) => (m.projects[0].dirHash = "0".repeat(64))),
    ],
    [
      7,
      "a file changed after the build",
      (dir) => writeFile(join(dir, "projects/demo-public/files/README.md"), "edited\n"),
    ],
    [9, "a file above the default maxFileBytes", (dir) => writeOversizeFile(dir)],
    [
      9,
      "too many files in a project",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.limits.maxProjectFiles = 2)),
    ],
    [
      9,
      "too many bytes in a project",
      (dir) => editJson(join(dir, "manifest.json"), (m) => (m.limits.maxProjectBytes = 10)),
    ],
    [
      10,
      "a segment with a backslash",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/src\\evil.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "two paths differing only by case",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/readme.md"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "a segment with a control character",
      async (dir) => {
        await writeFile(join(dir, "projects/demo-public/files/a\u0007.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
    [
      10,
      "a path longer than 1024 bytes",
      async (dir) => {
        const deep = join(dir, "projects/demo-public/files", ...Array(5).fill("d".repeat(200)));
        await mkdir(deep, { recursive: true });
        await writeFile(join(deep, "x.ts"), "x\n");
        await rehash(dir, "demo-public");
      },
    ],
  ];

  test.each(cases)("rule %i: %s", async (rule, _, mutate) => {
    const dir = await fixture();
    await mutate(dir);
    const result = await validateSnapshot(dir);
    expect(result.ok).toBe(false);
    expect(rulesOf(result)).toEqual([rule]);
  });

  test("rule 9 alone for a file above maxFileBytes, with its path", async () => {
    const dir = await fixture();
    await writeOversizeFile(dir);
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 9,
        path: "projects/demo-public/files/data/large.txt",
        message: `file of ${SNAPSHOT_LIMIT_DEFAULTS.maxFileBytes + 1} bytes exceeds maxFileBytes ${SNAPSHOT_LIMIT_DEFAULTS.maxFileBytes}`,
      },
    ]);
  });

  test("rule 7 alone for a wrong dirHash, with the project path", async () => {
    const dir = await fixture();
    await editJson(join(dir, "manifest.json"), (m) => (m.projects[0].dirHash = "0".repeat(64)));
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 7,
        path: "projects/demo-public",
        message: "recomputed tree hash differs from manifest.json dirHash",
      },
    ]);
  });

  test("rule 1: a formatVersion outside the supported set", async () => {
    const dir = await fixture();
    const result = await validateSnapshot(dir, { supportedFormatVersions: [2] });
    expect(result.ok ? [] : result.violations).toEqual([
      { rule: 1, path: "manifest.json", message: "unsupported formatVersion 1; supported: 2" },
    ]);
  });

  test("rule 5: meta.json title, commit and cardPromptVersion are compared too", async () => {
    const dir = await fixture();
    await editJson(join(dir, "projects/demo-public/meta.json"), (meta) => {
      meta.title = "Renamed";
      meta.commit = "f".repeat(40);
      meta.cardPromptVersion = "card-public@9";
    });
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    const violations = result.ok ? [] : result.violations;
    expect(violations.map((v) => v.rule)).toEqual([5, 5, 5, 5]);
    // The three fields of meta.json, then the provenance line, which names the prompt version.
    expect(violations.filter((v) => v.path.endsWith("meta.json"))).toHaveLength(3);
    expect(violations.filter((v) => v.path === "projects/demo-public/CARD.md")).toHaveLength(1);
  });

  test("rule 8: a symbolic link (skipped where the OS forbids creating one)", async (context) => {
    const dir = await fixture();
    try {
      await symlink("../README.md", join(dir, "projects/demo-public/files/src/link.md"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations.filter((v) => v.rule === 8)).toEqual([
      { rule: 8, path: "projects/demo-public/files/src/link.md", message: "symbolic link" },
    ]);
  });

  test("rule 8: a symbolic link to a directory is not entered", async (context) => {
    const dir = await fixture();
    try {
      await symlink("/etc", join(dir, "projects/demo-public/files/etc"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    const result = await validateSnapshot(dir);
    const paths = result.ok ? [] : result.violations.map((v) => v.path);
    expect(paths).toEqual(["projects/demo-public/files/etc"]);
  });

  test("rule 8: a socket (POSIX only)", async (context) => {
    if (process.platform === "win32") {
      console.warn("socket test skipped: no Unix domain socket files on Windows");
      context.skip();
    }
    const dir = await fixture();
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(join(dir, "projects/demo-public/files/sock"), resolve),
    );
    try {
      const result = await validateSnapshot(dir);
      expect(result.ok ? [] : result.violations.filter((v) => v.rule === 8)).toEqual([
        {
          rule: 8,
          path: "projects/demo-public/files/sock",
          message: "not a regular file or a directory",
        },
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("rule 10: a segment that is not valid UTF-8 (where the OS allows it)", async (context) => {
    const dir = await fixture();
    const name = Buffer.concat([
      Buffer.from(join(dir, "projects/demo-public/files/")),
      Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x73]),
    ]);
    try {
      await writeFile(name, "x\n");
    } catch (error) {
      console.warn(`invalid UTF-8 name test skipped: ${(error as Error).message}`);
      context.skip();
    }
    if (
      (await readdir(join(dir, "projects/demo-public/files"))).some((n) => n.includes("�")) ===
      false
    ) {
      console.warn("invalid UTF-8 name test skipped: the file system rewrote the name");
      context.skip();
    }
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 10,
        path: "projects/demo-public/files/f�.ts",
        message: "path segment is not valid UTF-8",
      },
    ]);
  });

  test("rule 10: a control character is shown escaped in the path", async () => {
    const dir = await fixture();
    await writeFile(join(dir, "projects/demo-public/files/a\u0007.ts"), "x\n");
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 10,
        path: "projects/demo-public/files/a\\u0007.ts",
        message: "path segment contains a control character",
      },
    ]);
  });

  test("a missing root is a rule 1 violation", async () => {
    const result = await validateSnapshot(join(await tempDir(), "absent"));
    expect(rulesOf(result)).toEqual([1]);
  });

  test("violations are sorted by rule, then path", async () => {
    const dir = await fixture();
    await writeFile(join(dir, "zz.txt"), "x");
    await writeFile(join(dir, "aa.txt"), "x");
    await writeFile(join(dir, "index.md"), "changed\n");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations.map((v) => [v.rule, v.path])).toEqual([
      [2, "aa.txt"],
      [2, "zz.txt"],
      [3, "index.md"],
    ]);
  });
});

/** The two provenance lines of docs/04 §6.4, as documented, by `cardSource`. */
function documentedLines(): Record<CardProvenance["cardSource"], string> {
  const text = section(readDoc("04-snapshot-and-manifest.md"), "### 6.4");
  const lineOf = (label: string): string => {
    const bullet = text.split("\n").find((line) => line.startsWith(`- ${label}`));
    if (bullet === undefined) throw new Error(`no §6.4 bullet for ${label}`);
    // The line is the last code span of the bullet: ``…`` or `…`.
    const match = /(?:``(.+)``|`([^`]+)`)\s*$/.exec(bullet);
    const line = match?.[1] ?? match?.[2];
    if (line === undefined) throw new Error(`no provenance line in the §6.4 bullet ${label}`);
    return line;
  };
  return {
    local: lineOf("Written by a local agent"),
    none: lineOf("Placeholder of `build --no-cards`"),
  };
}

/** A documented line with its `<field>` placeholders filled from `provenance`. */
function fillLine(template: string, provenance: CardProvenance): string {
  return template.replace(/<(\w+)>/g, (_, name: string) =>
    String(provenance[name as keyof CardProvenance]),
  );
}

/** Rewrites line 3 of a project's CARD.md and its meta.json writer fields; dirHash updated. */
async function rewriteProvenance(
  dir: string,
  id: string,
  meta: Partial<CardProvenance>,
  line: (current: string) => string,
): Promise<void> {
  await editJson(join(dir, "projects", id, "meta.json"), (value) => Object.assign(value, meta));
  const path = join(dir, "projects", id, "CARD.md");
  const lines = (await readFile(path, "utf8")).split("\n");
  lines[2] = line(lines[2] ?? "");
  await writeFile(path, lines.join("\n"));
  await rehash(dir, id);
}

describe("the provenance line of CARD.md (docs/04 §6.4, §3.3 rule 5)", () => {
  const documented = documentedLines();

  test("the shared renderer writes the two documented lines, without any review claim", () => {
    const cases: CardProvenance[] = [
      { cardSource: "local", cardPromptVersion: "card-private@5", tier: "private" },
      { cardSource: "none", cardPromptVersion: "card-summary-only@5", tier: "summary-only" },
    ];
    for (const provenance of cases) {
      const line = cardProvenanceLine(provenance);
      expect(line).toBe(fillLine(documented[provenance.cardSource], provenance));
      expect(line).not.toMatch(/review|model/i);
    }
    expect(Object.values(documented).join("\n")).not.toMatch(/review/i);
  });

  test.each([
    ["local", { cardSource: "local" }],
    ["none", { cardSource: "none" }],
  ] as const)("a snapshot whose card has the %s line validates", async (_, writer) => {
    const dir = await fixture();
    await rewriteProvenance(dir, "demo-private", writer, () =>
      cardProvenanceLine({
        ...writer,
        cardPromptVersion: CARD_PROMPT_VERSIONS.private,
        tier: "private",
      }),
    );
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([]);
  });

  test("a line that disagrees with meta.json is refused, naming the expected line", async () => {
    const dir = await fixture();
    // meta.json says none; the card still holds the local line.
    await rewriteProvenance(dir, "demo-public", { cardSource: "none" }, (line) => line);
    const version = CARD_PROMPT_VERSIONS.public;
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 5,
        path: "projects/demo-public/CARD.md",
        message: `line 3 is not the provenance line of meta.json: expected ${JSON.stringify(
          cardProvenanceLine({ cardSource: "none", cardPromptVersion: version, tier: "public" }),
        )}, found ${JSON.stringify(
          cardProvenanceLine({ cardSource: "local", cardPromptVersion: version, tier: "public" }),
        )}`,
      },
    ]);
  });

  test("the placeholder says how a card is made; the local agent's line names its prompt and tier", () => {
    expect(
      cardProvenanceLine({
        cardSource: "none",
        cardPromptVersion: "card-public@5",
        tier: "public",
      }),
    ).toBe("> Card pending: write this project's card, then run askfolio build. Tier: public.");
    expect(
      cardProvenanceLine({
        cardSource: "local",
        cardPromptVersion: "card-public@5",
        tier: "public",
      }),
    ).toBe(
      "> Card written by a local agent following the public prompt `card-public@5`. Tier: public.",
    );
  });

  test("a pending card that holds the placeholder of an earlier CLI is refused, naming the line of this one", async () => {
    const dir = await fixture();
    const earlier = "> Card pending: run askfolio build to generate it. Tier: private.";
    await rewriteProvenance(dir, "demo-private", { cardSource: "none" }, () => earlier);
    const result = await validateSnapshot(dir);
    const expected = cardProvenanceLine({
      cardSource: "none",
      cardPromptVersion: CARD_PROMPT_VERSIONS.private,
      tier: "private",
    });
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 5,
        path: "projects/demo-private/CARD.md",
        message: `line 3 is not the provenance line of meta.json: expected ${JSON.stringify(expected)}, found ${JSON.stringify(earlier)}`,
      },
    ]);
  });

  test("a card recorded as written through an API (cardSource api) is refused (D6)", async () => {
    const dir = await fixture();
    const version = CARD_PROMPT_VERSIONS.public;
    await editJson(join(dir, "projects/demo-public/meta.json"), (meta) => {
      Object.assign(meta, { cardSource: "api", cardModel: "vendor/model" });
    });
    const path = join(dir, "projects/demo-public/CARD.md");
    const lines = (await readFile(path, "utf8")).split("\n");
    lines[2] = `> Card generated by the model \`vendor/model\` following the public prompt \`${version}\`. Tier: public.`;
    await writeFile(path, lines.join("\n"));
    await rehash(dir, "demo-public");
    const result = await validateSnapshot(dir);
    expect(result.ok).toBe(false);
    const violations = result.ok ? [] : result.violations;
    // Both fields of an API-written card fail: the writer `api`, and `cardModel`, which the schema
    // does not know.
    expect(violations.map((v) => [v.rule, v.path])).toEqual([
      [5, "projects/demo-public/meta.json"],
      [5, "projects/demo-public/meta.json"],
    ]);
    expect(violations.map((v) => v.message)).toEqual([
      expect.stringMatching(/^cardSource: /),
      expect.stringMatching(/cardModel/),
    ]);
  });

  test.each([
    [
      "another writer",
      (line: string) => line.replace("written by a local agent", "written by hand"),
    ],
    ["another tier", (line: string) => line.replace("Tier: public.", "Tier: private.")],
    [
      "another prompt version",
      (line: string) => line.replace(CARD_PROMPT_VERSIONS.public, "card-public@1"),
    ],
    [
      "a claim of an owner review",
      () =>
        "> Card generated with the public prompt `card-public@2` and reviewed by the owner. Tier: public.",
    ],
    ["a trailing space", (line: string) => `${line} `],
    ["no line", () => ""],
  ])("%s on line 3 is refused", async (_, change) => {
    const dir = await fixture();
    await rewriteProvenance(dir, "demo-public", {}, change);
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations.map((v) => [v.rule, v.path])).toEqual([
      [5, "projects/demo-public/CARD.md"],
    ]);
  });

  test("the line must follow the H1 title and one blank line", async () => {
    for (const [card, message] of [
      ["Demo\n\n> x\n", "line 1 is not the H1 title"],
      ["# Demo public project\n> Card pending\n", "line 2 is not empty"],
    ] as const) {
      const dir = await fixture();
      await writeFile(join(dir, "projects/demo-public/CARD.md"), card);
      await rehash(dir, "demo-public");
      const result = await validateSnapshot(dir);
      expect(result.ok ? [] : result.violations).toEqual([
        { rule: 5, path: "projects/demo-public/CARD.md", message },
      ]);
    }
  });

  test("a meta.json without cardSource is refused (rule 5)", async () => {
    const dir = await fixture();
    await editJson(join(dir, "projects/demo-summary/meta.json"), (meta) => {
      delete meta.cardSource;
    });
    await rehash(dir, "demo-summary");
    const result = await validateSnapshot(dir);
    expect(result.ok ? [] : result.violations).toEqual([
      {
        rule: 5,
        path: "projects/demo-summary/meta.json",
        message: expect.stringMatching(/^cardSource: /),
      },
    ]);
  });
});

describe("read-only snapshots (owner image: files 0444, directories 0555)", () => {
  async function makeReadOnly(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await makeReadOnly(path);
      else await chmod(path, 0o444);
    }
    await chmod(dir, 0o555);
  }

  async function state(dir: string): Promise<string[]> {
    const lines: string[] = [];
    const visit = async (path: string): Promise<void> => {
      const stats = await lstat(path);
      lines.push(`${path} ${stats.mode} ${stats.size} ${stats.mtimeMs} ${stats.ctimeMs}`);
      if (stats.isDirectory())
        for (const name of (await readdir(path)).sort()) await visit(join(path, name));
    };
    await visit(dir);
    return lines;
  }

  test("a read-only copy of a valid snapshot validates, and validation writes nothing", async () => {
    const source = await fixture();
    const copy = join(await tempDir(), "readonly");
    await cp(source, copy, { recursive: true });
    await makeReadOnly(copy);
    expect((await lstat(join(copy, "index.md"))).mode & 0o777).toBe(0o444);
    expect((await lstat(join(copy, "projects"))).mode & 0o777).toBe(0o555);
    const before = await state(copy);
    const result = await validateSnapshot(copy);
    expect(result.ok ? [] : result.violations).toEqual([]);
    expect(await state(copy)).toEqual(before);
  });
});

test("the index hash in the manifest is the SHA-256 of index.md", async () => {
  const dir = await fixture();
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  expect(manifest.index.sha256).toBe(sha256(await readFile(join(dir, "index.md"), "utf8")));
});
