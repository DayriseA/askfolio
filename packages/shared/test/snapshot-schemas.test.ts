import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  type AskfolioConfigInput,
  AskfolioConfigSchema,
  CARD_PROMPT_VERSIONS,
  CONFIG_LIMIT_DEFAULTS,
  LockFileSchema,
  LockProjectSchema,
  ManifestProjectSchema,
  ProjectMetaSchema,
  PUSH_ID_PATTERN,
  PushDescriptorSchema,
  ResolvedManifestSchema,
  SNAPSHOT_LIMIT_DEFAULTS,
  SNAPSHOT_VERSION_PATTERN,
  schemaIssues,
  snapshotVersionOf,
} from "../src/index.js";
import { fencedBlocks, readDoc, section, tableRows } from "./docs.js";

// biome-ignore lint/suspicious/noExplicitAny: the tests mutate arbitrary levels of parsed JSON and YAML.
type Loose = Record<string, any>;

const doc04 = readDoc("04-snapshot-and-manifest.md");
const exampleYaml = readFileSync(
  new URL("../../../examples/askfolio.example.yaml", import.meta.url),
  "utf8",
);

function example(): Record<string, unknown> {
  return parseYaml(exampleYaml) as Record<string, unknown>;
}

function issues(input: unknown) {
  const result = AskfolioConfigSchema.safeParse(input);
  expect(result.success, JSON.stringify(input)).toBe(false);
  return result.success ? [] : schemaIssues(result.error);
}

function messages(input: unknown): string[] {
  return issues(input).map((issue) => issue.message);
}

/** The message column of the docs/04 §1.3 row whose rule cell contains `rule`. */
function docMessage(rule: string): string {
  const row = tableRows(section(doc04, "### 1.3")).find((cells) => cells[0]?.includes(rule));
  if (row === undefined) throw new Error(`no §1.3 row for ${rule}`);
  return row[1] ?? "";
}

/** Fills `<name>` placeholders of a documented message (one-sided `/` variants not handled). */
function fill(template: string, values: Record<string, string>): string {
  return template
    .replace(/^`|`$/g, "")
    .replace(/<(\w+)>/g, (_, name: string) => values[name] ?? `<${name}>`);
}

function minimal(overrides: Partial<AskfolioConfigInput> = {}): AskfolioConfigInput {
  return {
    version: 1,
    owner: { name: "Jane Doe", emails: [] },
    projects: [{ id: "app", title: "App", source: "https://example.com/app.git", tier: "public" }],
    ...overrides,
  };
}

function project(overrides: Record<string, unknown>) {
  return minimal({
    projects: [
      {
        id: "app",
        title: "App",
        source: "https://example.com/app.git",
        tier: "public",
        ...overrides,
      },
    ] as AskfolioConfigInput["projects"],
  });
}

describe("AskfolioConfigSchema (docs/04 §1)", () => {
  test("the example askfolio.yaml passes", () => {
    const result = AskfolioConfigSchema.safeParse(example());
    expect(result.error?.issues).toBeUndefined();
    expect(result.data?.projects.map((p) => p.id)).toEqual([
      "askfolio",
      "billing-engine",
      "client-x-platform",
    ]);
  });

  test("the annotated example of §1.1 equals examples/askfolio.example.yaml in content", () => {
    const [block] = fencedBlocks(section(doc04, "### 1.1"), "yaml");
    const fromDoc = AskfolioConfigSchema.parse(parseYaml(block ?? ""));
    const fromFile = AskfolioConfigSchema.parse(example());
    // The example file may differ in prose (hints); the structure is the same.
    expect(Object.keys(fromFile)).toEqual(Object.keys(fromDoc));
    expect(fromFile.projects.map((p) => [p.id, p.tier])).toEqual(
      fromDoc.projects.map((p) => [p.id, p.tier]),
    );
  });

  test("defaults of §1.2 and §4.2 are filled in", () => {
    const config = AskfolioConfigSchema.parse(minimal());
    expect(config.profile).toBe("profile/PROFILE.md");
    expect(config.defaults).toEqual({ ref: "main", exclude: [], limits: CONFIG_LIMIT_DEFAULTS });
    expect(CONFIG_LIMIT_DEFAULTS).toEqual({
      ...SNAPSHOT_LIMIT_DEFAULTS,
      maxCardChars: 40_000,
      maxNotesChars: 40_000,
    });
    expect(config.scan).toEqual({ tools: { gitleaks: "auto", trufflehog: "auto" }, allow: [] });
    expect(config.projects[0]).toMatchObject({ include: ["**"], exclude: [], keep: [] });
    expect(config.projects[0]?.ref).toBeUndefined();
    const partial = AskfolioConfigSchema.parse(
      minimal({
        defaults: { limits: { maxFileBytes: 1000 } },
        scan: { tools: { gitleaks: "off" } },
      }),
    );
    expect(partial.defaults.limits).toEqual({ ...CONFIG_LIMIT_DEFAULTS, maxFileBytes: 1000 });
    expect(partial.scan.tools).toEqual({ gitleaks: "off", trufflehog: "auto" });
  });

  test("the limit defaults are those of §1.1 and §4.2", () => {
    const limits = AskfolioConfigSchema.parse(example()).defaults.limits;
    expect(limits).toEqual(CONFIG_LIMIT_DEFAULTS);
    expect(section(doc04, "### 4.2")).toContain("default 524,288 bytes");
    expect(section(doc04, "### 4.2")).toContain("default 20 MiB");
    expect(section(doc04, "### 4.2")).toContain("default 5,000");
  });

  describe("an unknown key fails at any level, with the key name in the issue path", () => {
    const cases: [string, (config: Loose) => void, (string | number)[]][] = [
      ["top level", (c) => (c.extra = 1), ["extra"]],
      ["owner", (c) => (c.owner.phone = "x"), ["owner", "phone"]],
      ["defaults", (c) => (c.defaults.refs = "x"), ["defaults", "refs"]],
      [
        "defaults.limits",
        (c) => (c.defaults.limits.maxFiles = 1),
        ["defaults", "limits", "maxFiles"],
      ],
      ["scan", (c) => (c.scan.extra = true), ["scan", "extra"]],
      ["scan.tools", (c) => (c.scan.tools.semgrep = "auto"), ["scan", "tools", "semgrep"]],
      ["scan.allow[]", (c) => (c.scan.allow[0].note = "x"), ["scan", "allow", 0, "note"]],
      ["projects[]", (c) => (c.projects[1].private = true), ["projects", 1, "private"]],
      [
        "hints",
        (c) => (c.projects[0].hints.frameworks = []),
        ["projects", 0, "hints", "frameworks"],
      ],
      ["card", (c) => (c.projects[0].card.summary = "x"), ["projects", 0, "card", "summary"]],
      [
        "card.links[]",
        (c) => (c.projects[0].card.links[0].title = "x"),
        ["projects", 0, "card", "links", 0, "title"],
      ],
    ];
    test.each(cases)("%s", (_, mutate, path) => {
      const config = example() as Loose;
      mutate(config);
      const found = issues(config);
      expect(found).toContainEqual({ path, message: `unknown key "${path.at(-1)}"` });
    });
  });

  test("keep is an optional list of globs, default [], and refuses a key it does not know (§1.2, §4.2)", () => {
    const parsed = (overrides: Record<string, unknown>) =>
      AskfolioConfigSchema.parse(project(overrides)).projects[0];
    expect(parsed({})?.keep).toEqual([]);
    expect(parsed({ keep: ["src/build/**", "fixtures/*.json"] })?.keep).toEqual([
      "src/build/**",
      "fixtures/*.json",
    ]);
    expect(AskfolioConfigSchema.safeParse(project({ keep: "src/build/**" })).success).toBe(false);
    expect(issues(project({ keeps: ["src/build/**"] }))).toContainEqual({
      path: ["projects", 0, "keeps"],
      message: 'unknown key "keeps"',
    });
    expect(AskfolioConfigSchema.parse(example()).projects[0]?.keep).toEqual([
      "packages/cli/src/build/**",
    ]);
  });

  test("the reserved project id profile is refused", () => {
    expect(messages(project({ id: "profile" }))).toEqual([fill(docMessage("reserved"), {})]);
    expect(docMessage("reserved")).toBe('`reserved project id "profile": choose another id`');
  });

  test("messages follow the table of §1.3", () => {
    expect(messages({ ...minimal(), version: 2 })).toEqual([
      fill(docMessage("`version`"), { v: "2" }),
    ]);
    expect(messages(project({ id: "My_App" }))).toEqual([
      fill(docMessage("scope grammar"), { id: "My_App" }),
    ]);
    expect(messages(project({ ref: "a1b2c3d" }))).toEqual([
      fill(docMessage("abbreviated hash"), { ref: "a1b2c3d" }),
    ]);
    expect(messages(project({ tier: "secret" }))).toEqual([
      fill(docMessage("`tier`"), { t: "secret" }),
    ]);
    const duplicate = minimal({
      projects: [
        { id: "app", title: "App", source: "../app", tier: "public" },
        { id: "app", title: "App 2", source: "../app2", tier: "private" },
      ],
    });
    expect(issues(duplicate)).toEqual([
      { path: ["projects", 1, "id"], message: fill(docMessage("Duplicate"), { id: "app" }) },
    ]);
    const [limitMessage, linkMessage] = docMessage("positive integer").split(" / ");
    expect(messages(minimal({ defaults: { limits: { maxProjectFiles: 0 } } }))).toEqual([
      fill(limitMessage ?? "", { name: "maxProjectFiles", value: "0" }),
    ]);
    expect(
      messages(project({ card: { links: [{ label: "x", url: "ftp://example.com" }] } })),
    ).toEqual([fill(linkMessage ?? "", { url: "ftp://example.com" })]);
    const allow = minimal({
      scan: {
        allow: [
          { target: "nope", path: "a", rule: "builtin:jwt", fingerprint: "*", reason: "test" },
        ],
      },
    });
    expect(messages(allow)).toEqual(['invalid allow entry #1: unknown target "nope"']);
    expect(docMessage("scan.allow")).toBe("`invalid allow entry #<n>: <detail>`");
  });

  test("version must be the literal 1", () => {
    const { version: _, ...missing } = minimal();
    expect(messages(missing)).toEqual(["unsupported config version (missing); expected 1"]);
    expect(messages({ ...minimal(), version: "1" })).toEqual([
      'unsupported config version "1"; expected 1',
    ]);
  });

  test("project ids follow the scope grammar", () => {
    for (const id of ["a", "app-2", "0x", "a".repeat(64)]) {
      expect(AskfolioConfigSchema.safeParse(project({ id })).success, id).toBe(true);
    }
    for (const id of ["", "-a", "App", "a_b", "a".repeat(65), "a b"]) {
      expect(AskfolioConfigSchema.safeParse(project({ id })).success, id).toBe(false);
    }
  });

  test("projects: 0 to 50 entries", () => {
    expect(AskfolioConfigSchema.safeParse(minimal({ projects: [] })).success).toBe(true);
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        title: `P${i}`,
        source: `../p${i}`,
        tier: "public" as const,
      }));
    expect(AskfolioConfigSchema.safeParse(minimal({ projects: many(50) })).success).toBe(true);
    expect(AskfolioConfigSchema.safeParse(minimal({ projects: many(51) })).success).toBe(false);
  });

  test("title 1..80 characters, counted in code points", () => {
    expect(AskfolioConfigSchema.safeParse(project({ title: "" })).success).toBe(false);
    expect(AskfolioConfigSchema.safeParse(project({ title: "x".repeat(80) })).success).toBe(true);
    expect(AskfolioConfigSchema.safeParse(project({ title: "x".repeat(81) })).success).toBe(false);
    expect(AskfolioConfigSchema.safeParse(project({ title: "\u{1F600}".repeat(80) })).success).toBe(
      true,
    );
  });

  test("refs: branches, tags and full hashes pass; 7 to 39 hex characters fail", () => {
    for (const ref of ["main", "v2.3.0", "heads/main", "a".repeat(40), "f".repeat(64), "abcdef"]) {
      expect(AskfolioConfigSchema.safeParse(project({ ref })).success, ref).toBe(true);
    }
    for (const ref of ["abcdef0", "ABCDEF0", "a".repeat(39), "deadbeef"]) {
      expect(AskfolioConfigSchema.safeParse(project({ ref })).success, ref).toBe(false);
    }
    expect(AskfolioConfigSchema.safeParse(minimal({ defaults: { ref: "1234567" } })).success).toBe(
      false,
    );
  });

  test("hints: items of 1 to 40 characters, at most 20", () => {
    const ok = (hints: unknown) => AskfolioConfigSchema.safeParse(project({ hints })).success;
    expect(ok({ languages: ["x".repeat(40)], stack: Array(20).fill("x") })).toBe(true);
    expect(ok({ languages: ["x".repeat(41)] })).toBe(false);
    expect(ok({ stack: [""] })).toBe(false);
    expect(ok({ stack: Array(21).fill("x") })).toBe(false);
  });

  test("card: role, context and facts without length or count limit (D6), 10 http(s) links", () => {
    const ok = (card: unknown) => AskfolioConfigSchema.safeParse(project({ card })).success;
    const link = { label: "Demo", url: "https://example.com" };
    expect(
      ok({
        role: "x".repeat(5000),
        context: "x".repeat(5000),
        facts: Array(100).fill("x".repeat(2000)),
        links: Array(10).fill(link),
      }),
    ).toBe(true);
    expect(ok({ links: [{ label: "Demo", url: "http://example.com" }] })).toBe(true);
    expect(ok({ facts: [""] })).toBe(false);
    expect(ok({ links: Array(11).fill(link) })).toBe(false);
    expect(ok({ links: [{ label: "x", url: "javascript:alert(1)" }] })).toBe(false);
    expect(ok({ links: [{ label: "x", url: "not a url" }] })).toBe(false);
  });

  test("limits are positive integers, maxFileBytes at most 4194304", () => {
    const ok = (limits: unknown) =>
      AskfolioConfigSchema.safeParse(minimal({ defaults: { limits } as never })).success;
    expect(ok({ maxFileBytes: 4_194_304, maxProjectBytes: 1, maxProjectFiles: 1 })).toBe(true);
    expect(ok({ maxFileBytes: 4_194_305 })).toBe(false);
    expect(ok({ maxFileBytes: 0 })).toBe(false);
    expect(ok({ maxProjectBytes: -1 })).toBe(false);
    expect(ok({ maxProjectFiles: 1.5 })).toBe(false);
    expect(ok({ maxProjectFiles: "5000" })).toBe(false);
    expect(ok({ maxCardChars: 100_000, maxNotesChars: 1 })).toBe(true);
    expect(ok({ maxCardChars: 0 })).toBe(false);
    expect(ok({ maxNotesChars: 1.5 })).toBe(false);
  });

  test("card.restrictions and card.forbiddenTerms are optional lists of non-blank entries (D6)", () => {
    const ok = (card: Record<string, unknown>) =>
      AskfolioConfigSchema.safeParse(project({ card })).success;
    expect(ok({ restrictions: ["Name no client."], forbiddenTerms: ["Zorblax", "Z"] })).toBe(true);
    expect(ok({ restrictions: [], forbiddenTerms: [] })).toBe(true);
    for (const blank of ["", "  ", "\n\t", "\u200B", "\u00A0\uFEFF", "\u0085"]) {
      expect(ok({ forbiddenTerms: ["Zorblax", blank] }), JSON.stringify(blank)).toBe(false);
    }
    for (const blank of ["", " \n ", "\u0085", " \u0085\u2028"]) {
      expect(ok({ restrictions: [blank] }), JSON.stringify(blank)).toBe(false);
    }
    expect(ok({ forbiddenTerms: "Zorblax" })).toBe(false);
    expect(ok({ forbiddenTerms: [3] })).toBe(false);
    // The message never repeats an entry.
    for (const message of messages(project({ card: { forbiddenTerms: ["Zorblax", " "] } }))) {
      expect(message).not.toContain("Zorblax");
    }
  });

  test("card.forbiddenPatterns: valid regular expressions that do not match the empty text (D6)", () => {
    const ok = (forbiddenPatterns: unknown) =>
      AskfolioConfigSchema.safeParse(project({ card: { forbiddenPatterns } })).success;
    expect(ok(["\\bnova\\w*", "(?<=zorblax\\.)co\\b", "\\p{Lu}"])).toBe(true);
    expect(ok([])).toBe(true);
    for (const bad of ["nova(", "[a-", "\\p{NoSuchClass}", "", "x*", "(?:)", "a|"]) {
      expect(ok([bad]), bad).toBe(false);
    }
    const messages_ = messages(project({ card: { forbiddenPatterns: ["novax(", "(?:novay)*"] } }));
    expect(messages_).toHaveLength(2);
    for (const message of messages_) expect(message).not.toContain("nova");
  });

  test("card.notes is a path relative to the workspace, inside it", () => {
    const ok = (notes: string) =>
      AskfolioConfigSchema.safeParse(project({ card: { notes } })).success;
    for (const path of ["notes/app.md", "app-notes.txt", "a/b/c.md"])
      expect(ok(path), path).toBe(true);
    for (const path of [
      "",
      "/abs/notes.md",
      "../notes.md",
      "notes/../x.md",
      "./notes.md",
      "notes//x.md",
      "notes\\x.md",
      "C:/notes.md",
    ]) {
      expect(ok(path), path).toBe(false);
    }
    expect(ok("CARD.md")).toBe(false);
    expect(ok("docs/CARD.md")).toBe(true);
    expect(messages(project({ card: { notes: "CARD.md" } }))).toEqual([
      fill(docMessage("`card.notes` is `CARD.md`"), { path: "CARD.md" }),
    ]);
    expect(messages(project({ card: { notes: "../x.md" } }))).toEqual([
      fill(docMessage("`card.notes` is not"), { path: "../x.md" }),
    ]);
  });

  test("tool modes: auto, required or off", () => {
    const ok = (tools: unknown) =>
      AskfolioConfigSchema.safeParse(minimal({ scan: { tools } as never })).success;
    expect(ok({ gitleaks: "required", trufflehog: "off" })).toBe(true);
    expect(ok({ gitleaks: "on" })).toBe(false);
  });

  test("allow entries (§5.4): fingerprint, rule, reason and target", () => {
    const entry = {
      target: "app",
      path: "src/a.ts",
      rule: "gitleaks:generic-api-key",
      fingerprint: "b07e55d1a9c3f240",
      reason: "Fixture",
    };
    const ok = (overrides: Record<string, unknown>) =>
      AskfolioConfigSchema.safeParse(minimal({ scan: { allow: [{ ...entry, ...overrides }] } }))
        .success;
    expect(ok({})).toBe(true);
    expect(ok({ target: "profile", fingerprint: "*", rule: "trufflehog:AWS" })).toBe(true);
    expect(ok({ rule: "builtin:aws-access-key-id" })).toBe(true);
    expect(ok({ fingerprint: "B07E55D1A9C3F240" })).toBe(false);
    expect(ok({ fingerprint: "b07e55d1a9c3f24" })).toBe(false);
    expect(ok({ fingerprint: "**" })).toBe(false);
    expect(ok({ rule: "semgrep:x" })).toBe(false);
    expect(ok({ reason: "" })).toBe(false);
    expect(ok({ reason: "x".repeat(200) })).toBe(true);
    expect(ok({ reason: "x".repeat(201) })).toBe(false);
    expect(ok({ target: "other" })).toBe(false);
  });
});

/** Replaces the `…` placeholders of the §3.2 examples with valid hex of the right length. */
function completePlaceholders(json: string): string {
  return json.replace(/"(\w+)": "([0-9a-f]*)…"/g, (_, key: string, prefix: string) => {
    const length = key === "commit" ? 40 : 64;
    return `"${key}": "${prefix.padEnd(length, "0")}"`;
  });
}

describe("manifest.json and meta.json (docs/04 §3)", () => {
  const [manifestJson, metaJson] = fencedBlocks(section(doc04, "### 3.2"), "json");

  test("the two examples of §3.2 pass once their placeholders are valid hex", () => {
    const manifest = ResolvedManifestSchema.safeParse(
      JSON.parse(completePlaceholders(manifestJson ?? "")),
    );
    expect(manifest.error?.issues).toBeUndefined();
    const meta = ProjectMetaSchema.safeParse(JSON.parse(completePlaceholders(metaJson ?? "")));
    expect(meta.error?.issues).toBeUndefined();
  });

  test("placeholders left as they are fail", () => {
    expect(ResolvedManifestSchema.safeParse(JSON.parse(manifestJson ?? "")).success).toBe(false);
  });

  const manifest = () => JSON.parse(completePlaceholders(manifestJson ?? ""));
  const meta = () => JSON.parse(completePlaceholders(metaJson ?? ""));

  test("strict objects, fixed paths and formatVersion 1", () => {
    expect(ResolvedManifestSchema.safeParse({ ...manifest(), extra: 1 }).success).toBe(false);
    expect(ResolvedManifestSchema.safeParse({ ...manifest(), formatVersion: 2 }).success).toBe(
      false,
    );
    const wrongPath = manifest();
    wrongPath.index.path = "INDEX.md";
    expect(ResolvedManifestSchema.safeParse(wrongPath).success).toBe(false);
    expect(ProjectMetaSchema.safeParse({ ...meta(), extra: 1 }).success).toBe(false);
  });

  test("duplicate or reserved project ids fail", () => {
    const duplicate = manifest();
    duplicate.projects[1].id = duplicate.projects[0].id;
    expect(ResolvedManifestSchema.safeParse(duplicate).success).toBe(false);
    const reserved = manifest();
    reserved.projects[0].id = "profile";
    expect(ResolvedManifestSchema.safeParse(reserved).success).toBe(false);
  });

  test("a manifest project: card prompt of its tier, no files when summary-only", () => {
    const [publicProject, summaryProject] = manifest().projects;
    expect(ManifestProjectSchema.safeParse(publicProject).success).toBe(true);
    expect(
      ManifestProjectSchema.safeParse({ ...publicProject, cardPromptVersion: "card-private@1" })
        .success,
    ).toBe(false);
    expect(ManifestProjectSchema.safeParse({ ...summaryProject, fileCount: 1 }).success).toBe(
      false,
    );
    expect(ManifestProjectSchema.safeParse({ ...publicProject, commit: "a1b2c3d" }).success).toBe(
      false,
    );
    expect(
      ManifestProjectSchema.safeParse({ ...publicProject, builtAt: "2026-10-20T17:11:40+02:00" })
        .success,
    ).toBe(false);
  });

  test("meta.json exposes the repository URL for public git projects only (§3.1)", () => {
    expect(
      ProjectMetaSchema.safeParse({
        ...meta(),
        tier: "private",
        cardPromptVersion: "card-private@1",
      }).success,
    ).toBe(false);
    expect(
      ProjectMetaSchema.safeParse({
        ...meta(),
        tier: "private",
        cardPromptVersion: CARD_PROMPT_VERSIONS.private,
        source: { kind: "git", url: null },
      }).success,
    ).toBe(true);
    expect(
      ProjectMetaSchema.safeParse({ ...meta(), source: { kind: "local", url: "../work/x" } })
        .success,
    ).toBe(false);
  });

  test("meta.json requires cardSource, the writer of the card: local or none (§3.1)", () => {
    expect(meta().cardSource).toBe("local");
    const { cardSource: _, ...without } = meta();
    const missing = ProjectMetaSchema.safeParse(without);
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.map((issue) => issue.path)).toEqual([["cardSource"]]);
    expect(ProjectMetaSchema.safeParse({ ...meta(), cardSource: "none" }).success).toBe(true);
    for (const cardSource of ["owner", null]) {
      expect(ProjectMetaSchema.safeParse({ ...meta(), cardSource }).success).toBe(false);
    }
  });

  test("meta.json languages are sorted by lines, descending; at most 40 dependencies", () => {
    const languages = [
      { name: "CSS", files: 1, lines: 10 },
      { name: "TypeScript", files: 2, lines: 20 },
    ];
    const base = meta();
    expect(
      ProjectMetaSchema.safeParse({ ...base, stack: { ...base.stack, languages } }).success,
    ).toBe(false);
    const dependencies = Array.from({ length: 41 }, (_, i) => ({
      ecosystem: "npm",
      name: `d${i}`,
      version: null,
    }));
    expect(
      ProjectMetaSchema.safeParse({ ...base, stack: { ...base.stack, dependencies } }).success,
    ).toBe(false);
  });
});

/** The top-level field names of `interface <name> { … }` in a TypeScript block of docs/04. */
function interfaceFields(name: string): string[] {
  const start = doc04.indexOf(`interface ${name} {`);
  if (start === -1) throw new Error(`interface ${name} not found`);
  const fields: string[] = [];
  let depth = 0;
  let i = doc04.indexOf("{", start);
  for (; i < doc04.length; i += 1) {
    const char = doc04[i];
    if (char === "/" && doc04[i + 1] === "/") {
      i = doc04.indexOf("\n", i);
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth === 1) {
      const match = /^(\w+)\??:/.exec(doc04.slice(i));
      const before = doc04[i - 1] ?? "";
      if (match?.[1] !== undefined && !/\w/.test(before)) {
        fields.push(match[1]);
        i += match[1].length;
      }
    }
  }
  return fields;
}

describe("field names match the TypeScript types of docs/04", () => {
  test.each([
    ["AskfolioConfig", AskfolioConfigSchema],
    ["LockFile", LockFileSchema],
    ["LockProject", LockProjectSchema],
    ["ResolvedManifest", ResolvedManifestSchema],
    ["ManifestProject", ManifestProjectSchema],
    ["ProjectMeta", ProjectMetaSchema],
    ["PushDescriptor", PushDescriptorSchema],
  ] as const)("%s", (name, schema) => {
    expect(Object.keys(schema.shape).sort()).toEqual(interfaceFields(name).sort());
  });
});

describe("lock.json (docs/04 §2)", () => {
  const hex = (n: number) => "ab".repeat(32).slice(0, n);
  const lockProject = {
    ref: "main",
    commit: hex(40),
    committedAt: "2026-10-20T14:58:31Z",
    source: {
      kind: "git",
      url: "https://github.com/jane/askfolio.git",
      resolvedRef: "refs/heads/main",
    },
    pinnedAt: "2026-10-20T15:00:00Z",
    tier: "public",
    filesKey: hex(64),
    filesHash: null,
    cardKey: hex(64),
    cardPromptVersion: "card-public@1",
    cardSource: "local",
    cardPending: false,
    dirHash: null,
    builtAt: null,
  };
  const lock = {
    lockVersion: 1,
    cliVersion: "1.0.0",
    configSha256: hex(64),
    profileSha256: null,
    projects: { askfolio: lockProject },
  };

  test("a lock file passes; a local source records a path", () => {
    expect(LockFileSchema.safeParse(lock).error?.issues).toBeUndefined();
    const local = {
      ...lockProject,
      source: { kind: "local", path: "../work/client-x", resolvedRef: "refs/tags/v2.3.0" },
    };
    expect(LockProjectSchema.safeParse(local).success).toBe(true);
    expect(
      LockProjectSchema.safeParse({ ...local, source: { ...local.source, url: "x" } }).success,
    ).toBe(false);
  });

  test("cardSource is required, local or none; another value fails (§2, D6)", () => {
    expect(section(doc04, "## 2.")).toContain("`cardSource`");
    expect(LockFileSchema.parse(lock).projects.askfolio?.cardSource).toBe("local");
    for (const cardSource of ["local", "none"] as const) {
      expect(LockProjectSchema.parse({ ...lockProject, cardSource }).cardSource).toBe(cardSource);
    }
    const { cardSource: _, ...without } = lockProject;
    expect(LockProjectSchema.safeParse(without).success).toBe(false);
    for (const cardSource of ["owner", null]) {
      expect(LockProjectSchema.safeParse({ ...lockProject, cardSource }).success).toBe(false);
    }
  });

  test("scans is optional: an entry without it passes; a record is strict and holds no matched text (§2, §5.4)", () => {
    expect(section(doc04, "## 2.")).toContain("scans?:");
    const finding = {
      path: "docs/contact.md",
      line: 3,
      rule: "builtin:email",
      fingerprint: "0123456789abcdef",
    };
    const record = { allowed: [finding], scanners: { gitleaks: "ran", trufflehog: "off" } };
    expect(LockProjectSchema.safeParse(lockProject).success).toBe(true);
    const scans = { files: record, card: null };
    expect(LockProjectSchema.parse({ ...lockProject, scans }).scans).toEqual(scans);
    expect(
      LockProjectSchema.safeParse({ ...lockProject, scans: { files: record, card: record } })
        .success,
    ).toBe(true);
    for (const bad of [
      { files: record },
      { files: { ...record, allowed: [{ ...finding, match: "x" }] }, card: null },
      // No preview: a short match would be whole in it.
      { files: { ...record, allowed: [{ ...finding, preview: "Zq9x…" }] }, card: null },
      { files: { ...record, allowed: [{ ...finding, fingerprint: "*" }] }, card: null },
      { files: { ...record, scanners: { gitleaks: "maybe", trufflehog: "off" } }, card: null },
    ]) {
      expect(LockProjectSchema.safeParse({ ...lockProject, scans: bad }).success).toBe(false);
    }
    // The record of the profile scan, optional too.
    expect(section(doc04, "## 2.")).toContain("profileScan?:");
    expect(LockFileSchema.safeParse({ ...lock, profileScan: record }).success).toBe(true);
    expect(
      LockFileSchema.safeParse({ ...lock, profileScan: { ...record, extra: 1 } }).success,
    ).toBe(false);
  });

  test("project keys follow the declared-id rules; abbreviated commits fail", () => {
    expect(LockFileSchema.safeParse({ ...lock, projects: { profile: lockProject } }).success).toBe(
      false,
    );
    expect(LockFileSchema.safeParse({ ...lock, projects: { Bad: lockProject } }).success).toBe(
      false,
    );
    expect(LockProjectSchema.safeParse({ ...lockProject, commit: "abc1234" }).success).toBe(false);
    expect(LockFileSchema.safeParse({ ...lock, lockVersion: 2 }).success).toBe(false);
  });
});

describe("push.json and the snapshot version (docs/04 §9.1)", () => {
  const descriptor = {
    formatVersion: 1,
    pushId: "20261020T151500Z-0a1b2c3d",
    createdAt: "2026-10-20T15:15:00Z",
    cliVersion: "1.0.0",
    snapshotVersion: "20261020T151200Z",
    manifestSha256: "1".repeat(64),
    tarSha256: "2".repeat(64),
    tarBytes: 1_400_000,
    baseImage: "ghcr.io/example/askfolio:1.0.0",
  };

  test("a descriptor with the fields of §9.1 passes; an extra archives field fails", () => {
    expect(PushDescriptorSchema.safeParse(descriptor).error?.issues).toBeUndefined();
    const extra = PushDescriptorSchema.safeParse({ ...descriptor, archives: [] });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(schemaIssues(extra.error)).toEqual([
        { path: ["archives"], message: 'unknown key "archives"' },
      ]);
    }
  });

  test("pushId and snapshotVersion formats", () => {
    expect(
      PushDescriptorSchema.safeParse({ ...descriptor, pushId: "20261020T151500Z" }).success,
    ).toBe(false);
    expect(
      PushDescriptorSchema.safeParse({ ...descriptor, pushId: "20261020T151500Z-0A1B2C3D" })
        .success,
    ).toBe(false);
    expect(
      PushDescriptorSchema.safeParse({ ...descriptor, snapshotVersion: "2026-10-20" }).success,
    ).toBe(false);
    expect(PUSH_ID_PATTERN.test("20261020T151500Z-0a1b2c3d")).toBe(true);
    expect(SNAPSHOT_VERSION_PATTERN.test("20261020T151200Z")).toBe(true);
  });

  test("snapshotVersionOf writes builtAt as YYYYMMDDTHHMMSSZ (§9.1 rule 5, docs/03 §9)", () => {
    expect(snapshotVersionOf("2026-10-20T15:12:00Z")).toBe("20261020T151200Z");
    expect(snapshotVersionOf("2026-01-02T03:04:05.999Z")).toBe("20260102T030405Z");
    expect(readDoc("03-api-contract.md")).toContain(
      "manifest builtAt as YYYYMMDDTHHMMSSZ, e.g. 20261020T151200Z",
    );
    for (const bad of [
      "2026-10-20",
      "2026-10-20T15:12:00+02:00",
      "yesterday",
      "2026-13-40T00:00:00Z",
    ]) {
      expect(() => snapshotVersionOf(bad), bad).toThrow(RangeError);
    }
  });
});
