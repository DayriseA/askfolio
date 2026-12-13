// Segment 2, the scope block (docs/05 §1.2, §1.3, rule 10): exact
// wrappers, the `## Project` summary from meta.json (no timestamp, `source` only for public
// projects), files embedded as read, memoised per scope.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FIXTURE_BUILT_AT,
  FIXTURE_PROJECTS,
  type FixtureProject,
  fixtureProjects,
} from "@askfolio/shared/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildScopeBlock, projectSummary } from "../../src/agent/scope-block.js";
import { toolSnapshot, useFixtureSnapshot } from "../tools/helpers.js";

const LOCAL_PUBLIC: FixtureProject = {
  id: "local-public",
  title: "Local public",
  tier: "public",
  oneLiner: "A public project built from a local path.",
  files: { "notes.md": "notes\n" },
};

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

afterEach(() => {
  vi.useRealTimers();
});

async function metaOf(dir: string, id: string) {
  return JSON.parse(await readFile(join(dir, "projects", id, "meta.json"), "utf8"));
}

describe("buildScopeBlock", () => {
  it("wraps profile/PROFILE.md for scope profile", async () => {
    const version = snapshot();
    const profile = (await readFile(join(version.dir, "profile/PROFILE.md"), "utf8")).trimEnd();
    expect(buildScopeBlock(version, "profile")).toBe(
      `<scope kind="profile">\n## profile/PROFILE.md\n\n${profile}\n</scope>`,
    );
  });

  it("wraps index.md, tiers included, for scope all", () => {
    const version = snapshot();
    const block = buildScopeBlock(version, "all");
    expect(block).toBe(`<scope kind="all">\n## index.md\n\n${version.index.trimEnd()}\n</scope>`);
    expect(block).toContain("`project:demo-private`, private)");
  });

  it("serialises the project summary in a fixed key order, source for public only", async () => {
    const version = snapshot();
    const meta = await metaOf(version.dir, "demo-public");
    const card = (
      await readFile(join(version.dir, "projects/demo-public/CARD.md"), "utf8")
    ).trimEnd();
    expect(buildScopeBlock(version, "project:demo-public")).toBe(
      [
        '<scope kind="project" id="demo-public">',
        "## Project",
        "",
        "id: demo-public",
        "title: Demo public project",
        "tier: public",
        `commit: ${meta.commit.slice(0, 12)}`,
        "source: https://example.com/fixtures/demo-public.git",
        "",
        "## projects/demo-public/CARD.md",
        "",
        card,
        "</scope>",
      ].join("\n"),
    );
  });

  it("never shows the source of a private or summary-only project", () => {
    const version = snapshot();
    for (const id of ["demo-private", "demo-summary"]) {
      const block = buildScopeBlock(version, `project:${id}`);
      expect(block).not.toMatch(/^source:/m);
      expect(block).toMatch(/^tier: (private|summary-only)$/m);
    }
  });

  it("omits the source of a public project without a repository URL", () => {
    const summary = projectSummary({
      id: "x",
      title: "X",
      tier: "public",
      source: { kind: "local", url: null },
      commit: "a".repeat(40),
    } as Parameters<typeof projectSummary>[0]);
    expect(summary).toBe(`id: x\ntitle: X\ntier: public\ncommit: ${"a".repeat(12)}`);
  });

  it("holds no date, builtAt, version name or other timestamp of meta.json", async () => {
    const version = snapshot();
    for (const scope of [
      "profile",
      "all",
      "project:demo-public",
      "project:demo-private",
    ] as const) {
      const block = buildScopeBlock(version, scope);
      expect(block).not.toContain(FIXTURE_BUILT_AT);
      expect(block).not.toContain(version.name);
      expect(block).not.toMatch(/builtAt|committedAt|cardPromptVersion/);
      expect(block).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    }
  });

  it("is byte-identical whatever the clock, and memoised per scope", async () => {
    const fresh = await toolSnapshot({
      readOnly: true,
      projects: fixtureProjects({ withPrivate: true }),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2031, 0, 2, 3, 4, 5));
    const first = buildScopeBlock(fresh, "project:demo-private");
    expect(fresh.scopeBlockCache.get("project:demo-private")).toBe(first);
    vi.setSystemTime(Date.UTC(2032, 6, 8, 9, 10, 11));
    fresh.scopeBlockCache.clear();
    const rebuilt = buildScopeBlock(fresh, "project:demo-private");
    expect(rebuilt).toBe(first);
    expect(first).not.toContain("2031");
    expect(buildScopeBlock(fresh, "project:demo-private")).toBe(rebuilt);
  });

  it("normalises CRLF line endings and trims the trailing whitespace of embedded files", async () => {
    const crlf: FixtureProject = {
      ...FIXTURE_PROJECTS.demoPublic,
      id: "crlf",
      title: "CRLF",
    };
    const version = await toolSnapshot({ projects: [crlf, LOCAL_PUBLIC] });
    const card = await readFile(join(version.dir, "projects/crlf/CARD.md"), "utf8");
    const { writeFile, chmod } = await import("node:fs/promises");
    const path = join(version.dir, "projects/crlf/CARD.md");
    await chmod(path, 0o644);
    await writeFile(path, `${card.replace(/\n/g, "\r\n")}  \r\n\r\n`);
    const block = buildScopeBlock(version, "project:crlf");
    expect(block).not.toContain("\r");
    expect(block.endsWith(`${card.trimEnd()}\n</scope>`)).toBe(true);
  });

  it("refuses a scope the snapshot does not have", () => {
    expect(() => buildScopeBlock(snapshot(), "project:missing")).toThrow(/unknown project/);
  });
});
