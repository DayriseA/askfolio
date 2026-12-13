// `search_files` over ripgrep (docs/05 §3.3, docs/06 T13 and §13). `rg` must be on PATH: these tests fail with a clear message when it is missing.
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SEARCH_MAX_COUNT_PER_FILE,
  SearchFilesOutputSchema,
  TOOL_ERROR_MESSAGES,
} from "@askfolio/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_CAP_NOTE, ripgrepArgs } from "../../src/tools/search-files.js";
import {
  call,
  contextOf,
  errorOf,
  requireRipgrep,
  TOOL_FIXTURE_PROJECTS,
  useFixtureSnapshot,
} from "./helpers.js";

type Spawned = { command: string; args: string[]; options: SpawnOptions; child: ChildProcess };
const spawned: Spawned[] = [];
/** When set, the next spawns run this program instead of `rg` (a fake or a missing ripgrep). */
let commandOverride: string | null = null;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = (command: string, args: string[], options: SpawnOptions) => {
    const child = actual.spawn(commandOverride ?? command, args, options);
    spawned.push({ command, args, options, child });
    return child;
  };
  return { ...actual, spawn, default: { ...actual, spawn } };
});

const snapshot = useFixtureSnapshot(TOOL_FIXTURE_PROJECTS);

beforeAll(() => requireRipgrep());
beforeEach(() => {
  spawned.length = 0;
  commandOverride = null;
});

type Found = {
  matches: { path: string; line: number; text: string; project?: string; tier?: string }[];
  truncated: boolean;
  note?: string;
};

async function search(
  input: unknown,
  scope: Parameters<typeof contextOf>[1] = "all",
  options: Parameters<typeof contextOf>[2] = {},
) {
  return (await call("search_files", input, contextOf(snapshot(), scope, options))) as Found;
}

/** The single ripgrep process the last search spawned, with its arguments. */
function lastSpawn(): Spawned {
  expect(spawned).toHaveLength(1);
  return spawned[0] as Spawned;
}

/** A path of the `big` fixture project, reported by the slow fake ripgrep. */
const SLOW_MATCH_PATH = "projects/big/files/data/f0000.txt";

/**
 * Runs `body` with a fake `rg` that prints one `--json` match line, then sleeps 30 s (`exec`, so
 * the kill reaches the sleeping process itself and the pipes close at once).
 */
async function withSlowRipgrep(body: () => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "askfolio-slow-rg-"));
  try {
    const fake = join(dir, "rg");
    const match = JSON.stringify({
      type: "match",
      data: {
        path: { text: SLOW_MATCH_PATH },
        lines: { text: "needle-big\n" },
        line_number: 1,
        submatches: [],
      },
    });
    const script = ["#!/bin/sh", `printf '%s\\n' '${match}'`, "exec /bin/sleep 30", ""];
    await writeFile(fake, script.join("\n"), { mode: 0o755 });
    commandOverride = fake;
    await body();
  } finally {
    commandOverride = null;
    await rm(dir, { recursive: true, force: true });
  }
}

describe("search_files", () => {
  it("spawns rg without a shell, in the version directory, with exactly the flags of docs/05 §3.3", async () => {
    const found = await search({ query: "needle-app" }, "project:app");
    expect(SearchFilesOutputSchema.parse(found)).toEqual(found);
    expect(found).toEqual({
      matches: [
        {
          path: "projects/app/files/src/app.ts",
          project: "app",
          tier: "public",
          line: 1,
          text: 'export const app = "needle-app";',
        },
      ],
      truncated: false,
    });
    const { command, args, options } = lastSpawn();
    expect(command).toBe("rg");
    expect(options.shell).toBe(false);
    expect(options.cwd).toBe(snapshot().dir);
    // No environment reaches ripgrep: no secret, and no variable read outside the config module.
    expect(options.env).toEqual({});
    expect(args).toEqual([
      "--json",
      "--no-config",
      "--no-messages",
      "--no-ignore",
      "--hidden",
      "--line-number",
      "--max-count",
      "50",
      "--max-filesize",
      "1M",
      "--threads",
      "2",
      "--regex-size-limit",
      "1M",
      "--dfa-size-limit",
      "10M",
      "--fixed-strings",
      "--ignore-case",
      "-e",
      "needle-app",
      "--",
      "profile/PROFILE.md",
      "projects/app/CARD.md",
      "projects/app/files",
    ]);
    for (const forbidden of ["--pcre2", "--engine", "--follow", "-L", "--search-zip", "--pre"]) {
      expect(args).not.toContain(forbidden);
    }
  });

  it("drops --fixed-strings and --ignore-case on request and passes the glob as one value", async () => {
    await search(
      { query: "need.e-app", regex: true, caseSensitive: true, glob: "*.ts" },
      "project:app",
    );
    const { args } = lastSpawn();
    expect(args).not.toContain("--fixed-strings");
    expect(args).not.toContain("--ignore-case");
    expect(args.slice(args.indexOf("--glob"), args.indexOf("--glob") + 2)).toEqual([
      "--glob",
      "*.ts",
    ]);
  });

  it("builds an argument array where the query, the glob and the roots are values, never flags", () => {
    const args = ripgrepArgs({ query: "--pcre2", glob: "-x*", regex: true }, ["-rf", "a"]);
    expect(args.slice(-7)).toEqual(["--glob", "-x*", "-e", "--pcre2", "--", "-rf", "a"]);
    expect(args[args.indexOf("--glob") + 1]).toBe("-x*");
    expect(args[args.indexOf("-e") + 1]).toBe("--pcre2");
    expect(args.indexOf("--")).toBe(args.length - 3);
    expect(args.indexOf("--pcre2")).toBe(args.indexOf("-e") + 1);
  });

  it("searches queries that look like flags literally", async () => {
    for (const [query, line] of [
      ["--pcre2", "use --pcre2 here"],
      ["-v", "-v starts this line"],
      ["--files", "--files too"],
    ] as const) {
      spawned.length = 0;
      const found = await search({ query, path: "projects/app/files/flags.txt" });
      expect(
        found.matches.map((match) => match.text),
        query,
      ).toEqual([line]);
      const { args } = lastSpawn();
      // The query is the value of -e, and nothing after `--` but the root.
      expect(args[args.indexOf("-e") + 1]).toBe(query);
      expect(args.indexOf("-e") + 2).toBe(args.indexOf("--"));
      expect(args.slice(args.indexOf("--") + 1)).toEqual(["projects/app/files/flags.txt"]);
      expect(args.filter((arg) => arg === query)).toHaveLength(1);
    }
  });

  it("refuses a glob with '..' or an absolute path, and bad queries, before spawning", async () => {
    for (const input of [
      { query: "x", glob: "../*" },
      { query: "x", glob: "**/../../etc/*" },
      { query: "x", glob: "/etc/*" },
      { query: "x", glob: "!/etc/**" },
      { query: "x", glob: "*.ts;rm" },
      { query: "x", glob: "$(id)" },
      { query: "x", glob: "a b" },
      { query: "x", glob: "x".repeat(101) },
      { query: "x", glob: "" },
      { query: "x", glob: "*.{ts" },
      { query: "x", glob: "{a,{b,c}}" },
      { query: "x", glob: "{[}]" },
      { query: "x", glob: "src/[a-z" },
      { query: "x", glob: "[]" },
      { query: "x", glob: "[!" },
      { query: "" },
      { query: "a\nb" },
      { query: "a\rb" },
      { query: "a\0b" },
      { query: "x".repeat(201) },
      { query: 42 },
      { query: "x", regex: "yes" },
      {},
    ]) {
      expect(errorOf(await search(input))?.code, JSON.stringify(input)).toBe("invalid_input");
    }
    expect(spawned).toHaveLength(0);
    expect(errorOf(await search({ query: "x".repeat(200), glob: "x".repeat(100) }))).toBeNull();
  });

  it("answers invalid_pattern with the exact message for a regex ripgrep cannot compile", async () => {
    for (const query of ["foo(", "(?=x)", "(a)\\1", "[z-a]"]) {
      expect(await search({ query, regex: true }), query).toEqual({
        error: { code: "invalid_pattern", message: TOOL_ERROR_MESSAGES.invalid_pattern },
      });
    }
    expect(TOOL_ERROR_MESSAGES.invalid_pattern).toBe(
      "The pattern is not a supported regular expression. Retry with regex=false for a literal search.",
    );
    // The same text, literal, is a valid search.
    expect(errorOf(await search({ query: "foo(" }))).toBeNull();
  });

  it("stops at the match cap and kills the process", async () => {
    const found = await search({ query: "needle-big" }, "project:big");
    expect(found.matches).toHaveLength(200);
    expect(found.truncated).toBe(true);
    expect(found.note).toBe(
      "Search stopped after 200 matches; results are partial. Narrow the query, path or glob.",
    );
    const { child } = lastSpawn();
    expect(child.signalCode).toBe("SIGKILL");
    // At most SEARCH_MAX_COUNT_PER_FILE matches per file.
    const perFile = new Map<string, number>();
    for (const match of found.matches) perFile.set(match.path, (perFile.get(match.path) ?? 0) + 1);
    expect(Math.max(...perFile.values())).toBeLessThanOrEqual(SEARCH_MAX_COUNT_PER_FILE);
  });

  it("returns at most 50 matches of one file, reported as partial (D9)", async () => {
    expect(SEARCH_MAX_COUNT_PER_FILE).toBe(50);
    // wide.txt has 2 000 matching lines, more than the per-file cap.
    const found = await search(
      { query: "wwwww", path: "projects/big/files/wide.txt" },
      "project:big",
    );
    expect(found.matches).toHaveLength(50);
    expect(found.matches.every((match) => match.path === "projects/big/files/wide.txt")).toBe(true);
    expect(found.matches.map((match) => match.line)).toEqual(
      Array.from({ length: 50 }, (_, n) => n + 1),
    );
    expect(found.truncated).toBe(true);
    expect(found.note).toBe(FILE_CAP_NOTE);
    expect(FILE_CAP_NOTE).toBe(
      "At most 50 matches per file are returned, and a file reached that number: it may hold more. Narrow the query, or read the file.",
    );
  });

  it("is not partial when no file reached the per-file cap", async () => {
    // Every file of data/ has 10 matching lines; one file is searched.
    const found = await search(
      { query: "needle-big", path: "projects/big/files/data/f0000.txt" },
      "project:big",
    );
    expect(found.matches).toHaveLength(10);
    expect(found.truncated).toBe(false);
    expect(found).not.toHaveProperty("note");
  });

  it("stops at the timeout with partial results, truncated and a note", async () => {
    // A fake ripgrep that prints one match, then sleeps: the timer always wins the race.
    await withSlowRipgrep(async () => {
      const found = await search({ query: "needle-big" }, "project:big", {
        budgets: { toolSearchTimeoutMs: 200 },
      });
      expect(found.matches).toEqual([
        expect.objectContaining({ path: SLOW_MATCH_PATH, line: 1, text: "needle-big" }),
      ]);
      expect(found.truncated).toBe(true);
      expect(found.note).toBe("Search stopped after 200 ms; results are partial.");
      expect(lastSpawn().child.signalCode).toBe("SIGKILL");
    });
  });

  it("kills the process when the turn is aborted", async () => {
    await withSlowRipgrep(async () => {
      const controller = new AbortController();
      const pending = search({ query: "needle-big", regex: true }, "project:big", {
        abortSignal: controller.signal,
        budgets: { toolSearchMaxMatches: 500, toolSearchTimeoutMs: 30_000 },
      });
      // Abort once ripgrep runs, so the abort, not an early exit, ends it.
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      controller.abort();
      const found = await pending;
      expect(found).toMatchObject({
        truncated: true,
        note: "Search cancelled; results are partial.",
      });
      expect(lastSpawn().child.signalCode).toBe("SIGKILL");
    });
  });

  it("truncates match text to 300 characters with …", async () => {
    const found = await search({ query: "needle-long" }, "project:app");
    expect(found.matches).toHaveLength(1);
    const text = found.matches[0]?.text ?? "";
    expect(text).toHaveLength(301);
    expect(text.endsWith("…")).toBe(true);
  });

  it("searches only the view: never meta.json, manifest.json or another project", async () => {
    // Every meta.json and manifest.json holds "formatVersion"; none is searched.
    expect((await search({ query: "formatVersion" })).matches).toEqual([]);
    expect((await search({ query: '"tier"' })).matches).toEqual([]);
    spawned.length = 0;
    await search({ query: "needle" }, "all");
    const { args } = lastSpawn();
    const searched = args.slice(args.indexOf("--") + 1);
    for (const root of searched) {
      expect(root).toMatch(
        /^(?:index\.md|profile\/PROFILE\.md|projects\/[a-z0-9-]+\/(?:CARD\.md|files))$/,
      );
    }
    expect(searched).not.toContain("projects/demo-summary/files");
    const scoped = await search({ query: "needle" }, "project:app");
    expect(scoped.matches.map((match) => match.path)).not.toContain(
      "projects/app-secret/files/src/secret.ts",
    );
    expect(
      scoped.matches.every(
        (match) => match.path.startsWith("projects/app/") || match.path.startsWith("profile/"),
      ),
    ).toBe(true);
  });

  it("narrows the roots to the path, a directory or a file", async () => {
    await search({ query: "x", path: "projects/demo-public" });
    expect(lastSpawn().args.slice(-2)).toEqual([
      "projects/demo-public/CARD.md",
      "projects/demo-public/files",
    ]);
    spawned.length = 0;
    await search({ query: "x", path: "projects/demo-summary" });
    expect(lastSpawn().args.slice(-2)).toEqual(["--", "projects/demo-summary/CARD.md"]);
    spawned.length = 0;
    await search({ query: "x", path: "profile" }, "profile");
    expect(lastSpawn().args.slice(-2)).toEqual(["--", "profile/PROFILE.md"]);
  });

  it("finds hidden files and reports each match with project and tier", async () => {
    const found = await search({ query: "needle-hidden" });
    expect(found.matches).toEqual([
      {
        path: "projects/app/files/.hidden/config",
        project: "app",
        tier: "public",
        line: 1,
        text: "hidden needle-hidden",
      },
    ]);
  });

  it("refuses a path outside the view before spawning", async () => {
    expect(errorOf(await search({ query: "x", path: "../" }))?.code).toBe("outside_scope");
    expect(
      errorOf(await search({ query: "x", path: "projects/demo-public/meta.json" }))?.code,
    ).toBe("outside_scope");
    expect(spawned).toHaveLength(0);
  });

  it("answers search_timeout, and logs it, when ripgrep cannot run", async () => {
    commandOverride = "/nonexistent/rg";
    const warnings: unknown[] = [];
    const context = contextOf(snapshot(), "all");
    const output = await call("search_files", { query: "x" }, {
      ...context,
      logger: { warn: (fields: unknown) => warnings.push(fields) },
    } as typeof context);
    expect(output).toEqual({
      error: { code: "search_timeout", message: TOOL_ERROR_MESSAGES.search_failed },
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ event: "tool_search_failed", errorCode: "ENOENT" });
  });

  it("answers search_timeout, and logs the signal only, when ripgrep is killed by another signal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "askfolio-fake-rg-"));
    try {
      const fake = join(dir, "rg");
      await writeFile(fake, "#!/bin/sh\nkill -KILL $$\n", { mode: 0o755 });
      commandOverride = fake;
      const warnings: unknown[] = [];
      const context = contextOf(snapshot(), "all");
      const output = await call("search_files", { query: "x" }, {
        ...context,
        logger: { warn: (fields: unknown) => warnings.push(fields) },
      } as typeof context);
      expect(output).toEqual({
        error: { code: "search_timeout", message: TOOL_ERROR_MESSAGES.search_failed },
      });
      expect(lastSpawn().child.signalCode).toBe("SIGKILL");
      expect(warnings).toEqual([{ event: "tool_search_failed", signal: "SIGKILL" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("accepts brackets ripgrep accepts, literal or balanced", async () => {
    for (const glob of ["}", "a]", "[]]", "[!]]", "[{]", "{a,b}}", "*.{ts,js}", "x[a-z]"]) {
      spawned.length = 0;
      expect(errorOf(await search({ query: "x", glob })), glob).toBeNull();
      expect(spawned, glob).toHaveLength(1);
    }
  });
});
