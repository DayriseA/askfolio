// `list_files` (docs/05 §3.2).
import { LIMIT_DEFAULTS, ListFilesOutputSchema } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { call, contextOf, errorOf, TOOL_FIXTURE_PROJECTS, useFixtureSnapshot } from "./helpers.js";

const snapshot = useFixtureSnapshot(TOOL_FIXTURE_PROJECTS);

type Listing = {
  path: string;
  entries: { path: string; type: string; size?: number; project?: string; tier?: string }[];
  total: number;
  nextOffset: number | null;
};

async function list(scope: Parameters<typeof contextOf>[1], input: unknown, maxEntries?: number) {
  const context = contextOf(
    snapshot(),
    scope,
    maxEntries === undefined ? {} : { budgets: { toolListMaxEntries: maxEntries } },
  );
  const output = await call("list_files", input, context);
  return { output: output as Listing, context };
}

const paths = (listing: Listing) => listing.entries.map((entry) => entry.path);

describe("list_files", () => {
  it('lists index.md, profile/ and projects/ for "" in scope all', async () => {
    const { output } = await list("all", { path: "" });
    expect(ListFilesOutputSchema.parse(output)).toEqual(output);
    expect(output.path).toBe("");
    expect(paths(output)).toEqual(["index.md", "profile/", "projects/"]);
    expect(output.entries[0]).toEqual({ path: "index.md", type: "file", size: expect.any(Number) });
    expect(output.entries[1]).toEqual({ path: "profile/", type: "dir" });
    expect(output).toMatchObject({ total: 3, nextOffset: null });
    // The default path is the root.
    expect((await list("all", {})).output).toEqual(output);
  });

  it("lists only what each scope's view holds at the root", async () => {
    expect(paths((await list("profile", {})).output)).toEqual(["profile/"]);
    expect(paths((await list("project:demo-public", {})).output)).toEqual([
      "profile/",
      "projects/",
    ]);
    expect(paths((await list("profile", { path: "profile", depth: 2 })).output)).toEqual([
      "profile/PROFILE.md",
    ]);
  });

  it("lists only the ids of the view under projects/", async () => {
    expect(paths((await list("project:app", { path: "projects/" })).output)).toEqual([
      "projects/app/",
    ]);
    // Byte order of the listed paths: "-" (0x2D) sorts before "/" (0x2F).
    expect(paths((await list("all", { path: "projects" })).output)).toEqual([
      "projects/app-secret/",
      "projects/app/",
      "projects/big/",
      "projects/demo-private/",
      "projects/demo-public/",
      "projects/demo-summary/",
    ]);
  });

  it("hides meta.json and gives a summary-only project its card only", async () => {
    const { output } = await list("all", { path: "projects/demo-public" });
    expect(output.entries).toEqual([
      {
        path: "projects/demo-public/CARD.md",
        project: "demo-public",
        tier: "public",
        type: "file",
        size: expect.any(Number),
      },
      { path: "projects/demo-public/files/", project: "demo-public", tier: "public", type: "dir" },
    ]);
    expect(paths((await list("all", { path: "projects/demo-summary/", depth: 3 })).output)).toEqual(
      ["projects/demo-summary/CARD.md"],
    );
  });

  it("sorts depth first by virtual path in byte order, with sizes for files", async () => {
    const { output } = await list("project:demo-public", {
      path: "projects/demo-public/files",
      depth: 3,
    });
    expect(output.path).toBe("projects/demo-public/files/");
    expect(paths(output)).toEqual([
      "projects/demo-public/files/README.md",
      "projects/demo-public/files/package.json",
      "projects/demo-public/files/src/",
      "projects/demo-public/files/src/farewell.ts",
      "projects/demo-public/files/src/greet.ts",
      "projects/demo-public/files/src/index.ts",
      "projects/demo-public/files/test/",
      "projects/demo-public/files/test/greet.test.ts",
    ]);
    const readme = output.entries[0];
    expect(readme?.size).toBe(
      Buffer.byteLength(
        "# Demo public project\n\nA small TypeScript library that formats greetings.\n",
      ),
    );
    for (const entry of output.entries) {
      expect(entry.size === undefined).toBe(entry.type === "dir");
    }
  });

  it("goes depth levels down, at most 3", async () => {
    const depth1 = (await list("all", { depth: 1 })).output;
    const depth3 = (await list("all", { depth: 3 })).output;
    expect(depth1.total).toBe(3);
    expect(paths(depth3)).toContain("projects/demo-public/files/");
    expect(paths(depth3)).not.toContain("projects/demo-public/files/README.md");
    expect(errorOf((await list("all", { depth: 4 })).output)?.code).toBe("invalid_input");
    expect(errorOf((await list("all", { depth: 0 })).output)?.code).toBe("invalid_input");
  });

  it("pages every entry exactly once", async () => {
    const all = (await list("all", { depth: 3 }, 2000)).output;
    expect(all.nextOffset).toBeNull();
    expect(all.total).toBeGreaterThan(15);
    const seen: string[] = [];
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const page: Listing = (await list("all", { depth: 3, offset }, 10)).output;
      expect(page.total).toBe(all.total);
      expect(page.entries.length).toBeLessThanOrEqual(10);
      seen.push(...paths(page));
      offset = page.nextOffset;
      pages += 1;
    }
    expect(pages).toBe(Math.ceil(all.total / 10));
    expect(seen).toEqual(paths(all));
    expect(new Set(seen).size).toBe(seen.length);
    const past = (await list("all", { offset: 50 })).output;
    expect(past).toEqual({ path: "", entries: [], total: 3, nextOffset: null });
  });

  it("caps a page at ASKFOLIO_TOOL_LIST_MAX_ENTRIES", async () => {
    const { output } = await list("all", { path: "projects/big/files/data" }, 200);
    expect(output.entries).toHaveLength(200);
    expect(output.total).toBe(400);
    expect(output.nextOffset).toBe(200);
  });

  it("lists 400 entries in one page at the default of 1000 (D9)", async () => {
    expect(LIMIT_DEFAULTS.ASKFOLIO_TOOL_LIST_MAX_ENTRIES).toBe(1000);
    const { output } = await list("all", { path: "projects/big/files/data" });
    expect(output.entries).toHaveLength(400);
    expect(output).toMatchObject({ total: 400, nextOffset: null });
  });

  it("answers not_a_directory for a file and not_found for a missing directory", async () => {
    expect((await list("all", { path: "index.md" })).output).toEqual({
      error: { code: "not_a_directory", message: "This path is a file. Use read_file to read it." },
      path: "index.md",
    });
    expect((await list("all", { path: "projects/app/files/nope" })).output).toMatchObject({
      error: { code: "not_found" },
      path: "projects/app/files/nope",
      project: "app",
      tier: "public",
    });
  });

  it("lists hidden files", async () => {
    const { output } = await list("all", { path: "projects/app/files/.hidden" });
    expect(paths(output)).toEqual(["projects/app/files/.hidden/config"]);
  });
});
