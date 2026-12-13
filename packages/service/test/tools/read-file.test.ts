// `read_file` (docs/05 §3.4).
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  READ_FILE_DEFAULT_LIMIT,
  READ_FILE_LINE_MAX_CHARS,
  READ_FILE_MAX_CONTENT_BYTES,
  ReadFileOutputSchema,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { cutCodePoints, splitLines } from "../../src/tools/read-file.js";
import {
  call,
  contextOf,
  errorOf,
  LONG_LINE,
  TOOL_FIXTURE_PROJECTS,
  toolSnapshot,
  useFixtureSnapshot,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(TOOL_FIXTURE_PROJECTS);

type Window = {
  path: string;
  project?: string;
  tier?: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  content: string;
  truncatedLines: number;
  nextOffset: number | null;
};

async function read(
  input: unknown,
  scope: Parameters<typeof contextOf>[1] = "all",
  maxLines?: number,
) {
  const context = contextOf(
    snapshot(),
    scope,
    maxLines === undefined ? {} : { budgets: { toolReadMaxLines: maxLines } },
  );
  return (await call("read_file", input, context)) as Window;
}

describe("read_file", () => {
  it("matches the golden output for a whole file", async () => {
    const output = await read({ path: "projects/demo-public/files/src/greet.ts" });
    expect(ReadFileOutputSchema.parse(output)).toEqual(output);
    expect(output).toEqual({
      path: "projects/demo-public/files/src/greet.ts",
      project: "demo-public",
      tier: "public",
      startLine: 1,
      endLine: 4,
      totalLines: 4,
      content: [
        "1| /** Returns a greeting for `name`. */",
        "2| export function greet(name: string): string {",
        '3|   return "Hello, " + name + "!";',
        "4| }",
      ].join("\n"),
      truncatedLines: 0,
      nextOffset: null,
    });
  });

  it("right-aligns line numbers to the width of totalLines and pages with nextOffset", async () => {
    const first = await read({ path: "projects/app/files/notes.txt", limit: 3, offset: 8 });
    expect(first).toEqual({
      path: "projects/app/files/notes.txt",
      project: "app",
      tier: "public",
      startLine: 8,
      endLine: 10,
      totalLines: 12,
      content: " 8| eight\n 9| nine\n10| ten",
      truncatedLines: 0,
      nextOffset: 11,
    });
    const last = await read({ path: "projects/app/files/notes.txt", offset: 11 });
    expect(last).toMatchObject({
      startLine: 11,
      endLine: 12,
      content: "11| eleven\n12| twelve",
      nextOffset: null,
    });
  });

  it("reads profile, index and card files without project fields except under projects/", async () => {
    const profile = await read({ path: "/profile/PROFILE.md" }, "profile");
    expect(profile.path).toBe("profile/PROFILE.md");
    expect(profile).not.toHaveProperty("project");
    expect(profile.content.startsWith(" 1| # Jane Doe\n")).toBe(true);
    const card = await read({ path: "projects/demo-summary/CARD.md" }, "project:demo-summary");
    expect(card).toMatchObject({ project: "demo-summary", tier: "summary-only", startLine: 1 });
  });

  it("cuts lines at 2000 characters with … and counts them", async () => {
    expect(READ_FILE_LINE_MAX_CHARS).toBe(2000);
    const output = await read({ path: "projects/app/files/long.txt" });
    expect(output.truncatedLines).toBe(1);
    expect(output.content).toBe(`1| ${LONG_LINE.slice(0, 2000)}…\n2| short`);
  });

  it("stops before content passes 256 KiB", async () => {
    expect(READ_FILE_MAX_CONTENT_BYTES).toBe(256 * 1024);
    const output = await read({ path: "projects/big/files/wide.txt", limit: 2000 });
    expect(output.totalLines).toBe(2000);
    expect(Buffer.byteLength(output.content)).toBeLessThanOrEqual(READ_FILE_MAX_CONTENT_BYTES);
    const rowBytes = Buffer.byteLength(`   0| 0 ${"w".repeat(195)}`) + 1;
    expect(Buffer.byteLength(output.content) + rowBytes).toBeGreaterThan(
      READ_FILE_MAX_CONTENT_BYTES,
    );
    expect(output.endLine).toBeLessThan(2000);
    expect(output.nextOffset).toBe(output.endLine + 1);
    expect(output.content.split("\n")).toHaveLength(output.endLine);
  });

  it("defaults limit to 2000 and caps it at ASKFOLIO_TOOL_READ_MAX_LINES", async () => {
    const big = await read({ path: "projects/big/files/data/f0000.txt", limit: 5 });
    expect(big).toMatchObject({ startLine: 1, endLine: 5, nextOffset: 6 });
    const capped = await read({ path: "projects/app/files/notes.txt", limit: 1000 }, "all", 3);
    expect(capped).toMatchObject({ endLine: 3, nextOffset: 4 });
    expect(READ_FILE_DEFAULT_LIMIT).toBe(2000);
    const defaulted = await read({ path: "projects/app/files/many.txt" });
    expect(defaulted).toMatchObject({
      startLine: 1,
      endLine: 2000,
      totalLines: 2500,
      nextOffset: 2001,
    });
  });

  it("reads an empty file as zero lines and refuses an offset past the end", async () => {
    expect(await read({ path: "projects/app/files/empty.txt" })).toMatchObject({
      startLine: 1,
      endLine: 0,
      totalLines: 0,
      content: "",
      nextOffset: null,
    });
    const past = await read({ path: "projects/app/files/notes.txt", offset: 13 });
    expect(errorOf(past)).toEqual({
      code: "invalid_input",
      message: "offset 13 is past the end of the file, which has 12 lines.",
    });
    expect(errorOf(await read({ path: "projects/app/files/notes.txt", offset: 0 }))?.code).toBe(
      "invalid_input",
    );
    expect(errorOf(await read({ path: "projects/app/files/notes.txt", limit: 0 }))?.code).toBe(
      "invalid_input",
    );
    expect(errorOf(await read({}))?.code).toBe("invalid_input");
  });

  it("answers not_a_file for directories, synthesised or real", async () => {
    for (const path of ["", "profile", "projects/app", "projects/app/files/src"]) {
      expect(errorOf(await read({ path }))?.code, path).toBe("not_a_file");
    }
    expect(await read({ path: "projects/app/files/src" })).toMatchObject({
      error: {
        code: "not_a_file",
        message: "This path is a directory. Use list_files to see its entries.",
      },
      path: "projects/app/files/src",
      project: "app",
      tier: "public",
    });
  });

  it("replaces invalid UTF-8 with U+FFFD and drops a CR before LF", async () => {
    const version = await toolSnapshot();
    const path = join(version.dir, "projects/app/files/notes.txt");
    await writeFile(path, Buffer.from([0x61, 0xff, 0x62, 0x0d, 0x0a, 0xc3, 0x28, 0x0a]));
    const output = (await call(
      "read_file",
      { path: "projects/app/files/notes.txt" },
      contextOf(version, "all"),
    )) as Window;
    expect(output.content).toBe("1| a�b\n2| �(");
  });

  it("reads at most limits.maxFileBytes of a file changed after validation", async () => {
    const version = await toolSnapshot();
    const limit = version.manifest.limits.maxFileBytes;
    await writeFile(join(version.dir, "projects/app/files/notes.txt"), "a\n".repeat(limit));
    const output = (await call(
      "read_file",
      { path: "projects/app/files/notes.txt", limit: 1 },
      contextOf(version, "all"),
    )) as Window;
    expect(output.totalLines).toBe(limit / 2);
  });

  it("answers not_found, never a throw, for a file it cannot open", async () => {
    const version = await toolSnapshot();
    const path = join(version.dir, "projects/app/files/notes.txt");
    await chmod(path, 0o000);
    const output = await call(
      "read_file",
      { path: "projects/app/files/notes.txt" },
      contextOf(version, "all"),
    );
    expect(output).toEqual({
      error: {
        code: "not_found",
        message: "No such file or directory in your view: projects/app/files/notes.txt",
      },
    });
  });
});

describe("helpers", () => {
  it("splitLines keeps the text after the last newline as a line", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a")).toEqual(["a"]);
    expect(splitLines("a\n")).toEqual(["a"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
  });

  it("cutCodePoints counts code points and never splits a surrogate pair", () => {
    expect(cutCodePoints("abc", 3)).toEqual({ text: "abc", cut: false });
    expect(cutCodePoints("abcd", 3)).toEqual({ text: "abc", cut: true });
    expect(cutCodePoints("😀😀", 2)).toEqual({ text: "😀😀", cut: false });
    expect(cutCodePoints("😀😀😀", 2)).toEqual({ text: "😀😀", cut: true });
  });
});
