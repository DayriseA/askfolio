// Contract tests of the agent tool shapes against docs/05-agent-runtime.md §3.
import { describe, expect, test } from "vitest";
import {
  ListFilesInputSchema,
  notFoundMessage,
  ReadFileInputSchema,
  SEARCH_GLOB_PATTERN,
  SearchFilesInputSchema,
  TOOL_ERROR_CODES,
  TOOL_ERROR_MESSAGES,
  ToolErrorSchema,
} from "../src/index.js";
import { fencedBlocks, readDoc, section } from "./docs.js";

const tools = section(readDoc("05-agent-runtime.md"), "## 3.");

/** Globs `search_files` accepts, and globs it refuses (the pattern, `..`, a leading `/`, brackets, length). */
const ACCEPTED_GLOBS = ["*.ts", "!**/test/**", "src/{a,b}/*.[jt]s", "file-?.md", "x".repeat(100)];
const REFUSED_GLOBS = [
  "",
  "../x",
  "a/../b",
  "/etc/*",
  "!/etc/*",
  "a b",
  "*.ts;x",
  "*.{ts",
  "{a,{b}}",
  "[a",
  "[]",
  "$x",
  "\\x",
  "x".repeat(101),
];

describe("tool contracts (docs/05 §3)", () => {
  test("the error codes are the ToolErrorCode union of §3", () => {
    const block = fencedBlocks(tools, "ts")[0] ?? "";
    const union = /type ToolErrorCode = ([^;]+);/.exec(block)?.[1] ?? "";
    const codes = [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
    expect(codes).toEqual([...TOOL_ERROR_CODES]);
  });

  test("the messages the document fixes are written in it", () => {
    // `not_a_file` and `not_a_directory` have messages the document leaves open (S79).
    const { not_a_file: _file, not_a_directory: _directory, ...documented } = TOOL_ERROR_MESSAGES;
    for (const message of Object.values(documented)) expect(tools, message).toContain(message);
    expect(tools).toContain(notFoundMessage("<path>"));
  });

  test("an error carries a location only as optional fields", () => {
    expect(
      ToolErrorSchema.safeParse({ error: { code: "outside_scope", message: "m" } }).success,
    ).toBe(true);
    expect(
      ToolErrorSchema.safeParse({
        error: { code: "not_found", message: "m" },
        path: "projects/a/files/x",
        project: "a",
        tier: "private",
      }).success,
    ).toBe(true);
    expect(ToolErrorSchema.safeParse({ error: { code: "nope", message: "m" } }).success).toBe(
      false,
    );
  });

  test("list_files: depth 1 to 3, offset from 0", () => {
    expect(ListFilesInputSchema.safeParse({}).success).toBe(true);
    for (const depth of [1, 2, 3])
      expect(ListFilesInputSchema.safeParse({ depth }).success).toBe(true);
    for (const input of [{ depth: 0 }, { depth: 4 }, { depth: 1.5 }, { offset: -1 }, { path: 1 }]) {
      expect(ListFilesInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });

  test("search_files: query of 1 to 200 characters on one line, glob of the documented characters", () => {
    expect(SearchFilesInputSchema.safeParse({ query: "x".repeat(200) }).success).toBe(true);
    for (const query of ["", "x".repeat(201), "a\nb", "a\rb", "a\0b"]) {
      expect(SearchFilesInputSchema.safeParse({ query }).success, JSON.stringify(query)).toBe(
        false,
      );
    }
    for (const glob of ACCEPTED_GLOBS) {
      expect(SearchFilesInputSchema.safeParse({ query: "q", glob }).success, glob).toBe(true);
    }
    for (const glob of REFUSED_GLOBS) {
      expect(SearchFilesInputSchema.safeParse({ query: "q", glob }).success, glob).toBe(false);
    }
    // The character class of the document: [A-Za-z0-9_.*?{},/!\-\[\]].
    expect(tools).toContain("[A-Za-z0-9_.*?{},/!\\-\\[\\]]");
    expect(SEARCH_GLOB_PATTERN.test("A-Za-z0-9_.*?{},/!-[]")).toBe(true);
  });

  test("the glob pattern is spelled for strict dialects and accepts exactly what the old spelling did (task 61)", () => {
    // The spelling a provider's schema validator refused: the `[` inside the class is unescaped.
    const OLD_SPELLING = /^[A-Za-z0-9_.*?{},/!\-[\]]+$/;
    expect(() => new RegExp(OLD_SPELLING.source, "v")).toThrow(SyntaxError);
    expect(() => new RegExp(SEARCH_GLOB_PATTERN.source, "u")).not.toThrow();
    expect(() => new RegExp(SEARCH_GLOB_PATTERN.source, "v")).not.toThrow();
    expect(SEARCH_GLOB_PATTERN.flags).toBe("");
    const differing: string[] = [];
    for (let unit = 0; unit <= 0xffff; unit += 1) {
      const char = String.fromCharCode(unit);
      if (SEARCH_GLOB_PATTERN.test(char) !== OLD_SPELLING.test(char)) differing.push(char);
    }
    expect(differing).toEqual([]);
    // Every glob of the schema's own cases, accepted or refused (the pattern alone accepts some the
    // other checks refuse, `[]` for one), and a few more.
    for (const glob of [
      ...ACCEPTED_GLOBS,
      ...REFUSED_GLOBS,
      "A-Za-z0-9_.*?{},/!-[]",
      "a\nb",
      "é.md",
      "\u{1F600}",
    ]) {
      expect(SEARCH_GLOB_PATTERN.test(glob), glob).toBe(OLD_SPELLING.test(glob));
    }
    // docs/05 §3.3 quotes the spelling the JSON Schema carries.
    expect(tools).toContain(SEARCH_GLOB_PATTERN.source);
  });

  test("read_file: a path, offset from 1, limit from 1", () => {
    expect(ReadFileInputSchema.safeParse({ path: "index.md", offset: 1, limit: 1 }).success).toBe(
      true,
    );
    for (const input of [{}, { path: "x", offset: 0 }, { path: "x", limit: 0 }]) {
      expect(ReadFileInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });
});
