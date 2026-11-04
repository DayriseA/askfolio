// Path resolution through the scope view (docs/05 §3.1, docs/04 §10, docs/06 T13 and §13,
// AGENTS.md rule 4; task 17 acceptance criterion 1). Every hostile path returns `outside_scope` or
// `not_found`, through the resolver and through each tool, and never content or a real path.
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TOOL_ERROR_MESSAGES, TOOL_PATH_MAX_BYTES, ToolErrorSchema } from "@askfolio/shared";
import { FIXTURE_PROJECTS } from "@askfolio/shared/node";
import { describe, expect, it, type TestContext } from "vitest";
import { isToolError, parseVirtualPath, resolvePath } from "../../src/tools/resolve.js";
import {
  call,
  contextOf,
  DEFAULT_BUDGETS,
  errorOf,
  requireRipgrep,
  toolSnapshot,
  useToolSnapshot,
  viewOf,
} from "./helpers.js";

const snapshot = useToolSnapshot();

/** Hostile paths, each refused whatever the scope (S79: any `..` segment is refused). */
const HOSTILE: readonly string[] = [
  "..",
  "../",
  "/..",
  "../../etc/passwd",
  "./../index.md",
  "profile/..",
  "profile/../index.md",
  "profile/../profile/PROFILE.md",
  "projects/..",
  "projects/../profile/PROFILE.md",
  "projects/demo-public/..",
  "projects/demo-public/../demo-private/CARD.md",
  "projects/demo-public/files/..",
  "projects/demo-public/files/src/../../../demo-private/files/src/invoice.ts",
  "projects/demo-public/files/src/..",
  "projects/demo-public/files/src/../README.md",
  "a/../../b",
  "/etc/passwd",
  "//etc/passwd",
  "///etc/passwd",
  "/proc/self/environ",
  "C:/Windows/win.ini",
  "c:foo",
  "/C:/Windows",
  "projects\\demo-public\\CARD.md",
  "..\\..\\etc\\passwd",
  "profile\\PROFILE.md",
  "profile/PROFILE.md\0",
  "\0",
  "profile/\0/PROFILE.md",
  "profile/\nPROFILE.md",
  "profile/PROFILE.md\r",
  "\u007f",
  "profile/\u0085PROFILE.md",
  "profile/\u001bPROFILE.md",
  "\uD800profile/PROFILE.md",
  "projects/demo-public/meta.json",
  "projects/demo-private/meta.json",
  "manifest.json",
  "projects/demo-summary/files",
  "projects/demo-summary/files/README.md",
  "projects/demo-summary/meta.json",
  "%2e%2e/%2e%2e/etc/passwd",
  "..%2f..%2fetc%2fpasswd",
  "\u2025/etc/passwd",
  "\uFF0E\uFF0E/etc/passwd",
  "unknown",
  "profile/other.md",
  "projects/unknown/CARD.md",
  `projects/demo-public/files/${"a".repeat(TOOL_PATH_MAX_BYTES)}`,
  `profile/${"é".repeat(260)}`,
];

function expectRefused(output: unknown, dir: string): void {
  const error = errorOf(output);
  expect(error, JSON.stringify(output)).not.toBeNull();
  expect(["outside_scope", "not_found"]).toContain(error?.code);
  expect(ToolErrorSchema.safeParse(output).success).toBe(true);
  const json = JSON.stringify(output);
  expect(json).not.toContain(dir);
  expect(json).not.toContain("content");
  expect(json).not.toContain("matches");
  expect(json).not.toContain("entries");
}

describe("parseVirtualPath (steps 1 to 3)", () => {
  it("strips exactly one leading slash and keeps the root for '', '.' and '/' (S34)", () => {
    expect(parseVirtualPath("")).toEqual([]);
    expect(parseVirtualPath(".")).toEqual([]);
    expect(parseVirtualPath("/")).toEqual([]);
    expect(parseVirtualPath("./")).toEqual([]);
    expect(parseVirtualPath("/profile/PROFILE.md")).toEqual(["profile", "PROFILE.md"]);
    expect(parseVirtualPath("./profile//./PROFILE.md/")).toEqual(["profile", "PROFILE.md"]);
    expect(parseVirtualPath("//profile/PROFILE.md")).toBeNull();
  });

  it("refuses NUL, backslashes, control characters, lone surrogates and over-long input", () => {
    for (const input of ["a\0", "a\\b", "a\tb", "a\u0080", "\uDC00", "x".repeat(513)]) {
      expect(parseVirtualPath(input), JSON.stringify(input)).toBeNull();
    }
    expect(parseVirtualPath("x".repeat(512))).toEqual(["x".repeat(512)]);
    // 257 two-byte characters: under 512 characters, over 512 bytes.
    expect(parseVirtualPath("é".repeat(257))).toBeNull();
  });

  it("refuses every '..' segment, absorbed by normalisation or not", () => {
    for (const input of ["..", "a/..", "a/../b", "./..", "a/b/../../c"]) {
      expect(parseVirtualPath(input), input).toBeNull();
    }
    // Look-alike and encoded dots are literal names.
    expect(parseVirtualPath("%2e%2e")).toEqual(["%2e%2e"]);
    expect(parseVirtualPath("\u2024\u2024")).toEqual(["\u2024\u2024"]);
    expect(parseVirtualPath("...")).toEqual(["..."]);
  });
});

describe("resolvePath", () => {
  it("resolves files and synthesised directories of the view, with project and tier", async () => {
    const view = viewOf(snapshot(), "all");
    const profile = await resolvePath(view, "/profile/PROFILE.md");
    expect(isToolError(profile)).toBe(false);
    expect(profile).toMatchObject({
      virtual: "profile/PROFILE.md",
      type: "file",
      synthetic: false,
    });
    expect(profile).not.toHaveProperty("project");

    const card = await resolvePath(view, "projects/demo-private/CARD.md");
    expect(card).toMatchObject({ type: "file", project: { id: "demo-private", tier: "private" } });

    for (const path of ["", ".", "profile", "projects/", "projects/demo-summary"]) {
      expect(await resolvePath(view, path), path).toMatchObject({ type: "dir", synthetic: true });
    }
    expect(await resolvePath(view, "projects/demo-public/files/src")).toMatchObject({
      virtual: "projects/demo-public/files/src",
      type: "dir",
      synthetic: false,
      project: { id: "demo-public", tier: "public" },
    });
  });

  it("returns not_found with the normalised virtual path for a missing file inside the view", async () => {
    const view = viewOf(snapshot(), "project:demo-public");
    expect(await resolvePath(view, "/projects/demo-public/files//missing.ts")).toEqual({
      error: {
        code: "not_found",
        message: "No such file or directory in your view: projects/demo-public/files/missing.ts",
      },
      path: "projects/demo-public/files/missing.ts",
      project: "demo-public",
      tier: "public",
    });
  });

  it("returns outside_scope with the exact message of docs/05 §3.1, without a location", async () => {
    const view = viewOf(snapshot(), "profile");
    expect(await resolvePath(view, "index.md")).toEqual({
      error: { code: "outside_scope", message: TOOL_ERROR_MESSAGES.outside_scope },
    });
    expect(TOOL_ERROR_MESSAGES.outside_scope).toBe(
      'Path is outside your file view. Use list_files on "" to see what exists.',
    );
  });

  for (const scope of ["profile", "project:demo-public", "all"] as const) {
    it(`refuses every hostile path in scope ${scope}`, async () => {
      const version = snapshot();
      const view = viewOf(version, scope);
      for (const path of HOSTILE) {
        const resolved = await resolvePath(view, path);
        expect(isToolError(resolved), JSON.stringify(path)).toBe(true);
        expectRefused(resolved, version.dir);
      }
    });
  }

  it("refuses the host's absolute path of a real snapshot file", async () => {
    const version = snapshot();
    const view = viewOf(version, "all");
    for (const path of [join(version.dir, "profile/PROFILE.md"), `/${version.dir}/index.md`]) {
      expectRefused(await resolvePath(view, path), version.dir);
    }
  });

  it("compares segments, not prefixes: projects/app does not admit projects/app-secret (CVE-2025-53110)", async () => {
    const view = viewOf(snapshot(), "project:app");
    expect(await resolvePath(view, "projects/app/files/src/app.ts")).toMatchObject({
      type: "file",
    });
    for (const path of [
      "projects/app-secret",
      "projects/app-secret/CARD.md",
      "projects/app-secret/files/src/secret.ts",
      "projects/app-",
      "projects/ap",
      "projects/app/files-x",
      "projects/app/CARD.mdx",
    ]) {
      expect(errorOf(await resolvePath(view, path))?.code, path).toBe("outside_scope");
    }
  });

  it("refuses a file of another project, of another tier, in a project:<id> scope", async () => {
    const view = viewOf(snapshot(), "project:demo-public");
    for (const path of [
      "projects/demo-private/files/src/invoice.ts",
      "projects/demo-private/CARD.md",
      "projects/demo-summary/CARD.md",
      "index.md",
    ]) {
      expect(errorOf(await resolvePath(view, path))?.code, path).toBe("outside_scope");
    }
  });

  it("gives a summary-only project no files (rule 8)", async () => {
    const version = snapshot();
    const view = viewOf(version, "project:demo-summary");
    expect(await resolvePath(view, "projects/demo-summary/CARD.md")).toMatchObject({
      type: "file",
    });
    expect(errorOf(await resolvePath(view, "projects/demo-summary/files"))?.code).toBe(
      "outside_scope",
    );
  });

  it("keeps a 512-byte path and refuses a 513-byte one", async () => {
    const view = viewOf(snapshot(), "all");
    const prefix = "projects/demo-public/files/";
    const at512 = prefix + "a".repeat(TOOL_PATH_MAX_BYTES - prefix.length);
    const at513 = `${at512}a`;
    expect(errorOf(await resolvePath(view, at512))?.code).toBe("not_found");
    expect(errorOf(await resolvePath(view, at513))?.code).toBe("outside_scope");
  });

  it("treats encoded and look-alike dots below an allowed root as literal names: not_found", async () => {
    const view = viewOf(snapshot(), "all");
    for (const path of [
      "projects/demo-public/files/%2e%2e/README.md",
      "projects/demo-public/files/%2E%2E%2Fsrc",
      "projects/demo-public/files/\u2024\u2024/README.md",
      "projects/demo-public/files/\uFF0E\uFF0E/README.md",
      "projects/demo-public/files/src/\u2025",
      "projects/demo-public/files/README.MD",
    ]) {
      expect(errorOf(await resolvePath(view, path))?.code, path).toBe("not_found");
    }
  });
});

/** Creates a symbolic link; on a host that refuses them (Windows without privileges, S01) the test is skipped with its reason logged, and the Linux container runs it for real. */
async function plant(target: string, path: string, context: TestContext): Promise<void> {
  try {
    await symlink(target, path);
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
      console.warn(
        `skipped: this host refuses symbolic links (${String(error)}); the dev container runs this test`,
      );
      context.skip();
    }
    throw error;
  }
}

/**
 * The projects the links point into and out of. Not the full tool fixture: its 400-file project,
 * which none of these tests reads, made writing the snapshot take 1.5 to 4 s under CPU load (task
 * 28e), most of the first test's time.
 */
const LINK_PROJECTS = [FIXTURE_PROJECTS.demoPublic, FIXTURE_PROJECTS.demoPrivate];

const SCOPES = ["project:demo-public", "all"] as const;
const QUERIES = ["root:", "needle-outside", "totalCents", "formatVersion"] as const;

describe("planted symbolic links (never followed)", () => {
  // Real ripgrep: one process per query and scope, 8 in all (the searches of refused paths return
  // before any spawn), each killed by search_files at its own timeout
  // (ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS), plus 5 s for the snapshot and the other tools (task 28e). A search killed at its timeout fails on its
  // `truncated` below, not on this timeout.
  const searches = SCOPES.length * QUERIES.length;
  const timeout = searches * DEFAULT_BUDGETS.toolSearchTimeoutMs + 5_000;

  it("refuses links to outside, to another project and inside the same root, in every tool", {
    timeout,
  }, async (test) => {
    requireRipgrep();
    const version = await toolSnapshot({ projects: LINK_PROJECTS });
    const files = join(version.dir, "projects/demo-public/files");
    await mkdir(join(version.dir, "outside"), { recursive: true });
    await writeFile(join(version.dir, "outside/secret.txt"), "needle-outside\n");
    await plant("/etc/passwd", join(files, "passwd"), test);
    await plant(join(version.dir, "outside/secret.txt"), join(files, "secret.txt"), test);
    await plant("../../demo-private/files", join(files, "private"), test);
    await plant("README.md", join(files, "readme-link.md"), test);
    await plant("src", join(files, "src-link"), test);
    await plant(
      join(version.dir, "projects/demo-private"),
      join(version.dir, "projects/demo-public/files/dir"),
      test,
    );

    const paths = [
      "projects/demo-public/files/passwd",
      "projects/demo-public/files/secret.txt",
      "projects/demo-public/files/private",
      "projects/demo-public/files/private/src/invoice.ts",
      "projects/demo-public/files/readme-link.md",
      "projects/demo-public/files/src-link",
      "projects/demo-public/files/src-link/greet.ts",
      "projects/demo-public/files/dir/CARD.md",
      "projects/demo-public/files/dir/meta.json",
    ];
    for (const scope of SCOPES) {
      const view = viewOf(version, scope);
      for (const path of paths) {
        expectRefused(await resolvePath(view, path), version.dir);
        const context = contextOf(version, scope);
        expectRefused(await call("read_file", { path }, context), version.dir);
        expectRefused(await call("list_files", { path }, context), version.dir);
        expectRefused(await call("search_files", { query: "needle", path }, context), version.dir);
      }
      // Listing and searching the directory that holds the links shows none of them.
      const context = contextOf(version, scope);
      const listed = (await call(
        "list_files",
        { path: "projects/demo-public/files", depth: 3 },
        context,
      )) as {
        entries: { path: string }[];
      };
      expect(listed.entries.map((entry) => entry.path)).toEqual(
        expect.not.arrayContaining([expect.stringMatching(/passwd|secret|private|link|dir/)]),
      );
      for (const query of QUERIES) {
        const found = (await call(
          "search_files",
          { query, path: "projects/demo-public/files" },
          context,
        )) as {
          matches: unknown[];
          truncated: boolean;
        };
        expect(found.matches, query).toEqual([]);
        // A complete search: one killed at its timeout would find nothing without proving it.
        expect(found.truncated, query).toBe(false);
      }
    }
  });

  it("refuses a link that replaces an allowed root", async (test) => {
    const version = await toolSnapshot({ projects: LINK_PROJECTS });
    const { rename } = await import("node:fs/promises");
    const card = join(version.dir, "projects/demo-public/CARD.md");
    await rename(card, join(version.dir, "projects/demo-public/CARD.real"));
    await plant("CARD.real", card, test);
    const view = viewOf(version, "project:demo-public");
    expectRefused(await resolvePath(view, "projects/demo-public/CARD.md"), version.dir);
  });
});
