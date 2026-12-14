// The tool set (docs/02 §7, docs/05 §1.3 and §3, AGENTS.md rules 2 and 4): exactly three read-only tools with constant definitions, which never throw, never
// write to the snapshot, and work through the AI SDK with their typed tool context.
import { constants } from "node:fs";
import * as fsPromises from "node:fs/promises";
import {
  AGENT_TOOL_NAMES,
  READ_FILE_DEFAULT_LIMIT,
  SEARCH_MAX_COUNT_PER_FILE,
  TOOL_ERROR_CODES,
  ToolErrorSchema,
} from "@askfolio/shared";
import { asSchema, generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  AGENT_TOOLS,
  agentToolsContext,
  TOOL_DESCRIPTIONS,
  TurnTrace,
} from "../../src/tools/index.js";
import {
  call,
  contextOf,
  requireRipgrep,
  TOOL_FIXTURE_PROJECTS,
  useFixtureSnapshot,
} from "./helpers.js";

// Every file-system entry point that could write, wrapped to record calls.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const wrapped = {
    ...actual,
    open: vi.fn(actual.open),
    writeFile: vi.fn(actual.writeFile),
    appendFile: vi.fn(actual.appendFile),
    mkdir: vi.fn(actual.mkdir),
    rm: vi.fn(actual.rm),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
    chmod: vi.fn(actual.chmod),
    copyFile: vi.fn(actual.copyFile),
    truncate: vi.fn(actual.truncate),
    utimes: vi.fn(actual.utimes),
    symlink: vi.fn(actual.symlink),
    rmdir: vi.fn(actual.rmdir),
  };
  return { ...wrapped, default: wrapped };
});

const snapshot = useFixtureSnapshot(TOOL_FIXTURE_PROJECTS);

beforeAll(() => requireRipgrep());

const WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_RDWR |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_APPEND;

describe("the tool set", () => {
  it("holds exactly list_files, search_files and read_file (rule 2)", () => {
    expect(Object.keys(AGENT_TOOLS)).toEqual(["list_files", "search_files", "read_file"]);
    expect([...AGENT_TOOL_NAMES].sort()).toEqual(Object.keys(AGENT_TOOLS).sort());
  });

  it("has constant definitions: byte-identical descriptions and JSON schemas (docs/05 §1.3)", async () => {
    const render = async () =>
      JSON.stringify(
        await Promise.all(
          Object.entries(AGENT_TOOLS).map(async ([name, tool]) => ({
            name,
            description: tool.description,
            inputSchema: await asSchema(tool.inputSchema).jsonSchema,
          })),
        ),
      );
    const first = await render();
    expect(await render()).toBe(first);
    const parsed = JSON.parse(first) as {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
    }[];
    for (const definition of parsed) {
      expect(definition.description).toBe(
        TOOL_DESCRIPTIONS[definition.name as keyof typeof TOOL_DESCRIPTIONS],
      );
      expect(definition.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    const search = parsed.find((definition) => definition.name === "search_files");
    expect(search?.inputSchema).toMatchObject({
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, maxLength: 200 },
        glob: { maxLength: 100 },
      },
    });
    const list = parsed.find((definition) => definition.name === "list_files");
    expect(list?.inputSchema).toMatchObject({
      properties: { depth: { type: "integer", minimum: 1, maximum: 3 } },
    });
    // D9: the defaults the model reads are the ones the tools apply.
    const read = parsed.find((definition) => definition.name === "read_file");
    expect(read?.inputSchema).toMatchObject({
      properties: {
        limit: { description: `Number of lines to read. Default ${READ_FILE_DEFAULT_LIMIT}.` },
      },
    });
    expect(READ_FILE_DEFAULT_LIMIT).toBe(2000);
    expect(search?.description).toContain(`at most ${SEARCH_MAX_COUNT_PER_FILE} per file`);
    expect(search?.description).toContain("truncated means the results are partial");
    expect(SEARCH_MAX_COUNT_PER_FILE).toBe(50);
  });

  it("sends only patterns that strict regular-expression dialects compile", async () => {
    const patterns: { tool: string; at: string; pattern: string }[] = [];
    const walk = (node: unknown, tool: string, at: string): void => {
      if (Array.isArray(node)) {
        for (const [index, item] of node.entries()) walk(item, tool, `${at}/${index}`);
      } else if (typeof node === "object" && node !== null) {
        for (const [key, value] of Object.entries(node)) {
          if (key === "pattern" && typeof value === "string")
            patterns.push({ tool, at, pattern: value });
          walk(value, tool, `${at}/${key}`);
        }
      }
    };
    for (const [name, tool] of Object.entries(AGENT_TOOLS)) {
      walk(await asSchema(tool.inputSchema).jsonSchema, name, "");
    }
    expect(patterns.map(({ tool, at }) => `${tool}${at}`)).toContain(
      "search_files/properties/glob",
    );
    for (const { tool, at, pattern } of patterns) {
      for (const flags of ["u", "v"]) {
        expect(() => new RegExp(pattern, flags), `${tool}${at} with ${flags}`).not.toThrow();
      }
    }
  });

  it("names the virtual root and example paths in the descriptions", () => {
    for (const description of Object.values(TOOL_DESCRIPTIONS)) {
      expect(description).toMatch(/projects\/<id>\/(?:files\/|CARD\.md)/);
    }
    expect(TOOL_DESCRIPTIONS.read_file).toContain("profile/PROFILE.md");
    expect(TOOL_DESCRIPTIONS.list_files).toContain('"" is the root');
  });
});

describe("tools never throw", () => {
  const inputs: unknown[] = [
    undefined,
    null,
    42,
    "profile/PROFILE.md",
    [],
    { path: 5 },
    { path: null },
    { path: "../../etc/passwd" },
    { path: "\0" },
    { path: "x".repeat(10_000) },
    { depth: 9 },
    { depth: 1.5 },
    { offset: -1 },
    { offset: "1" },
    { query: "" },
    { query: "a\nb" },
    { query: "x", glob: "../*" },
    { query: "(", regex: true },
    { path: "projects/demo-private/files/src", offset: 1 },
    { path: "projects/demo-public/meta.json" },
    { path: "", limit: 0 },
  ];

  for (const name of AGENT_TOOL_NAMES) {
    it(`${name} answers every failure with { error: { code, message } } and a ToolErrorCode`, async () => {
      for (const input of inputs) {
        const output = await call(name, input, contextOf(snapshot(), "all"));
        if (typeof output === "object" && output !== null && "error" in output) {
          expect(ToolErrorSchema.safeParse(output).success, JSON.stringify(input)).toBe(true);
          expect(TOOL_ERROR_CODES).toContain((output as { error: { code: string } }).error.code);
        }
      }
    });
  }

  it("answers invalid_input with the failing field, without echoing the value", async () => {
    const output = await call("list_files", { depth: 9 }, contextOf(snapshot(), "all"));
    expect(output).toEqual({
      error: { code: "invalid_input", message: expect.stringMatching(/^Invalid input\. depth: /) },
    });
    expect(JSON.stringify(output)).not.toContain("9");
  });
});

describe("no write to the snapshot (rule 4)", () => {
  it("opens files read only without following links, and calls no writing function", async () => {
    // The read-only snapshot of the file (the owner image's modes), written once by its beforeAll:
    // writing and loading a fresh one here took 2.7 to 5.8 s under CPU load, most of
    // this test's time. The spies are cleared below, after every write of the fixture.
    const version = snapshot();
    const spies = Object.entries(fsPromises)
      .filter(([, value]) => vi.isMockFunction(value))
      .map(([name, value]) => [name, value as unknown as ReturnType<typeof vi.fn>] as const);
    for (const [, spy] of spies) spy.mockClear();
    const context = contextOf(version, "all");
    await call("list_files", { depth: 3 }, context);
    await call("list_files", { path: "projects/demo-public/files", depth: 3 }, context);
    await call("read_file", { path: "projects/demo-public/files/src/greet.ts" }, context);
    await call("read_file", { path: "index.md" }, context);
    await call("search_files", { query: "greet" }, context);
    await call("read_file", { path: "projects/missing" }, context);
    for (const [name, spy] of spies) {
      if (name === "open") continue;
      expect(spy, name).not.toHaveBeenCalled();
    }
    const open = spies.find(([name]) => name === "open")?.[1];
    expect(open?.mock.calls.length).toBe(2);
    for (const [, flags] of open?.mock.calls ?? []) {
      expect(typeof flags).toBe("number");
      expect((flags as number) & WRITE_FLAGS).toBe(0);
      if (constants.O_NOFOLLOW !== undefined) {
        expect((flags as number) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
      }
    }
  });
});

describe("through the AI SDK", () => {
  it("receives the typed tool context and returns the tool errors as tool results", async () => {
    const calls = [
      { toolName: "search_files", input: { query: "x", glob: "../*" } },
      { toolName: "read_file", input: { path: "projects/app/files/notes.txt", limit: 1 } },
      { toolName: "list_files", input: { path: "/etc" } },
    ];
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        step += 1;
        if (step === 1) {
          return {
            content: calls.map((entry, i) => ({
              type: "tool-call" as const,
              toolCallId: `call-${i}`,
              toolName: entry.toolName,
              input: JSON.stringify(entry.input),
            })),
            finishReason: { unified: "tool-calls" as const, raw: "tool_calls" },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
            },
            warnings: [],
          };
        }
        return {
          content: [{ type: "text" as const, text: "done" }],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    const result = await generateText({
      model,
      tools: AGENT_TOOLS,
      toolsContext: agentToolsContext(context),
      prompt: "What is in the notes?",
      stopWhen: isStepCount(2),
      toolCallConcurrency: 1,
      prepareStep: () => {
        trace.startStep();
        return {};
      },
    });
    expect(result.text).toBe("done");
    const outputs = result.steps[0]?.toolResults.map((part) => part.output);
    expect(outputs).toEqual([
      { error: { code: "invalid_input", message: expect.stringContaining("glob") } },
      expect.objectContaining({
        path: "projects/app/files/notes.txt",
        content: " 1| one",
        nextOffset: 2,
      }),
      { error: { code: "outside_scope", message: expect.any(String) } },
    ]);
    expect(trace).toMatchObject({ toolCalls: 3, steps: 2 });
    expect(trace.reads).toEqual([
      {
        path: "projects/app/files/notes.txt",
        startLine: 1,
        endLine: 1,
        project: "app",
        tier: "public",
      },
    ]);
  });
});
