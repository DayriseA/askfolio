// Every row of the docs/04 §1.3 validation table produces its exact message,
// at the right `line:col`, with exit code 3. The configuration is checked by a CLI command
// (`project update --all`), which validates `askfolio.yaml` before anything else.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readDoc, section, tableRows } from "@askfolio/shared/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { cli, fixtureRepo, tempDir } from "./helpers.js";

const rows = tableRows(section(readDoc("04-snapshot-and-manifest.md"), "### 1.3"));

/** The message cell of the row whose rule contains `rule`, split on ` / ` alternatives. */
function documented(rule: string): string[] {
  const row = rows.find((cells) => cells[0]?.includes(rule));
  if (row === undefined) throw new Error(`no §1.3 row for ${rule}`);
  return (row[1] ?? "").split(" / ").map((cell) => cell.replace(/^`|`$/g, ""));
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/<(\w+)>/g, (_, name: string) => values[name] ?? `<${name}>`);
}

let repo: string;
beforeAll(async () => {
  repo = await fixtureRepo();
});

function base(overrides: { project?: string; top?: string; owner?: string } = {}): string {
  return [
    "version: 1",
    "owner:",
    "  name: Test Owner",
    "  emails: []",
    ...(overrides.owner !== undefined ? [overrides.owner] : []),
    "profile: profile/PROFILE.md",
    ...(overrides.top !== undefined ? [overrides.top] : []),
    "projects:",
    "  - id: app",
    "    title: App",
    `    source: ${JSON.stringify(repo)}`,
    "    tier: public",
    ...(overrides.project !== undefined ? [overrides.project] : []),
    "",
  ].join("\n");
}

/** 1-based line and column of the `occurrence`-th `needle` in `text`. */
function at(text: string, needle: string, occurrence = 1): string {
  let index = -1;
  for (let i = 0; i < occurrence; i += 1) {
    index = text.indexOf(needle, index + 1);
    if (index === -1) throw new Error(`${needle} not found`);
  }
  const before = text.slice(0, index).split("\n");
  return `${before.length}:${(before.at(-1)?.length ?? 0) + 1}`;
}

type Case = {
  readonly rule: string;
  readonly name: string;
  readonly yaml: () => string;
  /** Expected message: the documented template (alternative `variant`) with its placeholders. */
  readonly variant?: number;
  readonly values: Record<string, string>;
  /** Text whose first character the position points at, and which occurrence. */
  readonly needle: string;
  readonly occurrence?: number;
};

const CASES: readonly Case[] = [
  {
    rule: "Unknown key",
    name: "unknown key in a nested map",
    yaml: () => base({ owner: "  nickname: Jane" }),
    values: { key: "nickname" },
    needle: "nickname",
  },
  {
    rule: "Unknown key",
    name: "unknown key in a project",
    yaml: () => base({ project: "    branch: main" }),
    values: { key: "branch" },
    needle: "branch",
  },
  {
    rule: "`version` missing",
    name: "version not 1",
    yaml: () => base().replace("version: 1", "version: 2"),
    values: { v: "2" },
    needle: "2",
  },
  {
    rule: "`version` missing",
    name: "version missing",
    yaml: () => base().replace("version: 1\n", ""),
    values: { v: "(missing)" },
    needle: "owner",
  },
  {
    rule: "fails the scope grammar",
    name: "invalid id",
    yaml: () => base().replace("id: app", "id: My_App"),
    values: { id: "My_App" },
    needle: "My_App",
  },
  {
    rule: "is `profile`",
    name: "reserved id",
    yaml: () => base().replace("id: app", "id: profile"),
    values: {},
    needle: "profile\n",
  },
  {
    rule: "Duplicate `id`",
    name: "duplicate id",
    yaml: () =>
      `${base()}  - id: app\n    title: Again\n    source: ${JSON.stringify(repo)}\n    tier: private\n`,
    values: { id: "app" },
    needle: "app",
    occurrence: 2,
  },
  {
    rule: "uses `http://`",
    name: "insecure URL",
    yaml: () => base().replace(JSON.stringify(repo), "http://example.com/app.git"),
    values: { url: "http://example.com/app.git" },
    needle: "http://",
  },
  {
    rule: "contains credentials",
    name: "user and password on https",
    yaml: () => base().replace(JSON.stringify(repo), "https://jane:hunter2@example.com/app.git"),
    values: {},
    needle: "https://",
  },
  {
    rule: "contains credentials",
    name: "token on https",
    yaml: () => base().replace(JSON.stringify(repo), "https://ghp_abc123@github.com/jane/app.git"),
    values: {},
    needle: "https://",
  },
  {
    rule: "is not `https://…`",
    name: "unrecognised scheme",
    yaml: () => base().replace(JSON.stringify(repo), "git://example.com/app.git"),
    values: { s: "git://example.com/app.git" },
    needle: "git://",
  },
  {
    rule: "is not `https://…`",
    name: "local path that is not a git work tree",
    yaml: () => base().replace(JSON.stringify(repo), "../not-a-repo"),
    variant: 1,
    values: { path: "../not-a-repo" },
    needle: "../not-a-repo",
  },
  {
    rule: "abbreviated hash",
    name: "7-character hash",
    yaml: () => base({ project: "    ref: a1b2c3d" }),
    values: { ref: "a1b2c3d" },
    needle: "a1b2c3d",
  },
  {
    rule: "`tier` not in the enum",
    name: "invalid tier",
    yaml: () => base().replace("tier: public", "tier: secret"),
    values: { t: "secret" },
    needle: "secret",
  },
  {
    rule: "Glob fails to compile",
    name: "unbalanced bracket in include",
    yaml: () => base({ project: '    include: ["src/**", "[abc"]' }),
    values: { g: "[abc", field: "include" },
    needle: '"[abc"',
  },
  {
    rule: "Glob fails to compile",
    name: "unbalanced parenthesis in keep",
    yaml: () => base({ project: '    keep: ["src/build/**", "(abc"]' }),
    values: { g: "(abc", field: "keep" },
    needle: '"(abc"',
  },
  {
    rule: "Glob fails to compile",
    name: "unbalanced brace in defaults.exclude",
    yaml: () => base({ top: "defaults:\n  exclude: ['**/*.{js']" }),
    values: { g: "**/*.{js", field: "defaults.exclude" },
    needle: "'**/*.{js'",
  },
  {
    rule: "`profile` file missing",
    name: "missing profile",
    yaml: () => base().replace("profile/PROFILE.md", "profile/ABOUT.md"),
    values: { path: "profile/ABOUT.md" },
    needle: "profile/ABOUT.md",
  },
  {
    rule: "A limit is not",
    name: "maxFileBytes above the ceiling",
    yaml: () => base({ top: "defaults:\n  limits:\n    maxFileBytes: 4194305" }),
    values: { name: "maxFileBytes", value: "4194305" },
    needle: "4194305",
  },
  {
    rule: "A limit is not",
    name: "link URL not http(s)",
    yaml: () =>
      base({ project: "    card:\n      links: [{ label: Docs, url: 'ftp://example.com' }]" }),
    variant: 1,
    values: { url: "ftp://example.com" },
    needle: "'ftp://example.com'",
  },
  {
    rule: "`scan.allow[].target`",
    name: "unknown allow target",
    yaml: () =>
      base({
        top: "scan:\n  allow:\n    - { target: nope, path: a.ts, rule: 'builtin:x', fingerprint: '*', reason: test }",
      }),
    values: { n: "1", detail: 'unknown target "nope"' },
    needle: "nope",
  },
  {
    rule: "`scan.allow[].target`",
    name: "empty allow reason",
    yaml: () =>
      base({
        top: "scan:\n  allow:\n    - { target: app, path: a.ts, rule: 'builtin:x', fingerprint: '*', reason: '' }",
      }),
    values: { n: "1", detail: "reason must be 1 to 200 characters" },
    needle: "''",
  },
  {
    rule: "`card.notes` is not",
    name: "owner notes outside the workspace",
    yaml: () => base({ project: "    card: { notes: ../notes/app.md }" }),
    values: { path: "../notes/app.md" },
    needle: "../notes/app.md",
  },
  {
    rule: "`card.notes` is `CARD.md`",
    name: "owner notes at the path of the rendered card",
    yaml: () => base({ project: "    card: { notes: CARD.md }" }),
    values: { path: "CARD.md" },
    needle: "CARD.md",
  },
  {
    rule: "`card.notes` lies inside the local source directory",
    // Compared as written: the second project's source, a path of the workspace, need not exist
    // (its own issue, on a later line, follows this one).
    name: "owner notes inside the local source directory of another project",
    yaml: () =>
      base({
        project: [
          "    card: { notes: repos/lib/NOTES.md }",
          "  - id: lib",
          "    title: Lib",
          "    source: repos/lib",
          "    tier: public",
        ].join("\n"),
      }),
    values: { path: "repos/lib/NOTES.md", id: "app", other: "lib" },
    needle: "repos/lib/NOTES.md",
  },
  {
    rule: "A local source holds the whole workspace",
    // The workspace is the source of `site`, so every notes path lies inside it; the
    // message names the remedies that work. `site`'s own issue (no git work tree here) follows.
    name: "owner notes in a workspace that is the local source of a project",
    yaml: () =>
      base({
        project: [
          "    card: { notes: notes/app.md }",
          "  - id: site",
          "    title: Site",
          "    source: .",
          "    tier: public",
        ].join("\n"),
      }),
    values: { path: "notes/app.md", id: "app", other: "site", source: "." },
    needle: "notes/app.md",
  },
  {
    rule: "`profile` names `askfolio.yaml`",
    // The manifest holds every project's owner's limit; the profile is published whole.
    name: "a profile that is the manifest itself",
    // Whatever askfolio.yaml declares: the one rule of the owner's limit that applies without one.
    yaml: () => base().replace("profile: profile/PROFILE.md", "profile: askfolio.yaml"),
    values: { path: "askfolio.yaml" },
    needle: "askfolio.yaml",
  },
  {
    rule: "An entry of `card.forbiddenPatterns` is not a valid regular expression",
    // D6: the message never repeats the entry.
    name: "an invalid forbidden pattern",
    yaml: () => base({ project: '    card: { forbiddenPatterns: ["\\\\bok\\\\w*", "vexil("] }' }),
    values: { field: "projects[0].card.forbiddenPatterns[1]" },
    needle: '"vexil("',
  },
  {
    rule: "An entry of `card.forbiddenPatterns` is not a valid regular expression",
    name: "a forbidden pattern that matches the empty text",
    yaml: () => base({ project: '    card: { forbiddenPatterns: ["(?:vexil)*"] }' }),
    variant: 1,
    values: { field: "projects[0].card.forbiddenPatterns[0]" },
    needle: '"(?:vexil)*"',
  },
  {
    rule: "An entry of `card.restrictions` or `card.forbiddenTerms` is empty",
    // D6: an empty term would match every card; the message names the entry, never a term.
    name: "a blank restriction",
    yaml: () => base({ project: '    card: { restrictions: ["Name no client.", "  "] }' }),
    values: { field: "projects[0].card.restrictions[1]" },
    needle: '"  "',
  },
  {
    rule: "An entry of `card.restrictions` or `card.forbiddenTerms` is empty",
    name: "an empty forbidden term",
    yaml: () => base({ project: '    card: { forbiddenTerms: [Zorblax, ""] }' }),
    variant: 1,
    values: { field: "projects[0].card.forbiddenTerms[1]" },
    needle: '""',
  },
  {
    rule: "An entry of `card.restrictions` or `card.forbiddenTerms` is empty",
    name: "a forbidden term of invisible characters only",
    yaml: () => base({ project: '    card: { forbiddenTerms: ["\\u200B "] }' }),
    variant: 1,
    values: { field: "projects[0].card.forbiddenTerms[0]" },
    needle: '"\\u200B "',
  },
  {
    rule: "`card.notes` names the `profile` file",
    name: "owner notes that are the profile file",
    yaml: () => base({ project: "    card: { notes: profile/PROFILE.md }" }),
    values: { path: "profile/PROFILE.md", id: "app", profile: "profile/PROFILE.md" },
    needle: "profile/PROFILE.md",
    occurrence: 2,
  },
];

async function check(yaml: string) {
  const ws = await tempDir("askfolio-ws-");
  await writeFile(join(ws, "askfolio.yaml"), yaml);
  await mkdir(join(ws, "profile"));
  await writeFile(join(ws, "profile", "PROFILE.md"), "# Test Owner\n");
  return cli(["project", "update", "--all"], { cwd: ws });
}

describe("docs/04 §1.3 validation table", () => {
  test("every row has at least one case", () => {
    for (const row of rows) {
      const rule = row[0] ?? "";
      expect(
        CASES.some((c) => rule.includes(c.rule)),
        rule,
      ).toBe(true);
    }
  });

  for (const c of CASES) {
    test(`${c.name}: exact message at line:col, exit 3`, async () => {
      const yaml = c.yaml();
      const template = documented(c.rule)[c.variant ?? 0] ?? "";
      const message = fill(template, c.values);
      expect(message).not.toMatch(/<\w+>/);
      const result = await check(yaml);
      expect(result.code, result.stderr).toBe(3);
      expect(result.stderr.split("\n")[0]).toBe(
        `askfolio.yaml:${at(yaml, c.needle, c.occurrence)}: ${message}`,
      );
      expect(result.stdout).toBe("");
    });
  }

  test("issues are reported together, in file order", async () => {
    const yaml = base({ owner: "  nickname: Jane" }).replace("tier: public", "tier: secret");
    const result = await check(yaml);
    expect(result.code).toBe(3);
    expect(result.stderr.split("\n").slice(0, 2)).toEqual([
      `askfolio.yaml:${at(yaml, "nickname")}: unknown key "nickname"`,
      `askfolio.yaml:${at(yaml, "secret")}: invalid tier "secret": expected public, private or summary-only`,
    ]);
  });

  test("YAML syntax errors and missing keys carry a position", async () => {
    const broken = await check("version: 1\nversion: 1\n");
    expect(broken.code).toBe(3);
    expect(broken.stderr).toMatch(/^askfolio\.yaml:2:1: /);

    const missing = base().replace("    title: App\n", "");
    const result = await check(missing);
    expect(result.code).toBe(3);
    expect(result.stderr.split("\n")[0]).toBe(
      `askfolio.yaml:${at(missing, "id: app")}: missing key "title"`,
    );
  });

  test("credentials are never printed", async () => {
    const result = await check(
      base().replace(JSON.stringify(repo), "https://jane:hunter2@example.com/app.git"),
    );
    expect(result.stderr).not.toContain("hunter2");
    const json = await check(
      base().replace(JSON.stringify(repo), "git://jane:hunter2@example.com/app.git"),
    );
    expect(json.code).toBe(3);
    expect(json.stderr).not.toContain("hunter2");
  });
});
