// Fixtures of the card tests: a filtered set written under os.tmpdir(), its configuration and
// facts, a valid card, and the AI SDK mock model (no test reaches a real provider).
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AskfolioConfig,
  type AskfolioConfigInput,
  AskfolioConfigSchema,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { CardFacts } from "../../src/cards/inputs.js";
import type { CardJson } from "../../src/cards/schema.js";
import { tempDir } from "../helpers.js";

/** The files of the fixture project, by POSIX path. */
export const FIXTURE_FILES: Readonly<Record<string, string>> = Object.freeze({
  "README.md":
    "# Demo\n\nDemo turns notes into cards. Live at https://demo.example.dev and docs at https://docs.example.dev/guide.\n\nIt handles 120 requests per second.\n",
  "package.json": `${JSON.stringify(
    {
      name: "demo",
      version: "1.2.0",
      homepage: "https://github.com/jane/demo",
      dependencies: { hono: "4.0.0" },
    },
    null,
    2,
  )}\n`,
  "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
  "docs/design.md": "# Design\n\nThe parser feeds the renderer.\n",
  "src/index.ts": 'export { parse } from "./parser.js";\n',
  "src/parser.ts":
    'export function parse(text: string): string[] {\n  return text.split("\\n");\n}\n',
  "src/render/html.ts": 'export const html = (s: string) => "<p>" + s + "</p>";\n',
  "src/render/deep/a/b/c.ts": "export const c = 1;\n",
  "test/parser.test.ts": 'import { parse } from "../src/parser.js";\nparse("a");\n',
  "notes.txt": "Plain notes, never sampled.\n",
});

export const OWNER_NAME = "Jane Doe";

/** Writes `files` into a new directory; returns it. */
export async function writeFiles(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await tempDir("askfolio-cards-");
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

export function fixtureConfig(
  tier: Tier = "public",
  project: Partial<AskfolioConfigInput["projects"][number]> = {},
  extra: Partial<AskfolioConfigInput> = {},
): AskfolioConfig {
  return AskfolioConfigSchema.parse({
    version: 1,
    owner: { name: OWNER_NAME, emails: ["jane@janedoe.dev"] },
    projects: [
      {
        id: "demo",
        title: "Demo",
        source: "https://github.com/jane/demo.git",
        tier,
        hints: { languages: ["TypeScript"], stack: ["Hono"] },
        card: {
          role: "Sole author",
          facts: ["Used by 3 teams"],
          links: [{ label: "Live demo", url: "https://demo.example.dev" }],
        },
        ...project,
      },
    ],
    ...extra,
  });
}

export function fixtureProject(config: AskfolioConfig): ProjectConfig {
  const project = config.projects[0];
  if (project === undefined) throw new Error("fixture config has no project");
  return project;
}

export const FIXTURE_FACTS: CardFacts = Object.freeze({
  stats: { fileCount: 10, lines: 26, bytes: 1180 },
  stack: {
    languages: [{ name: "TypeScript", files: 6, lines: 12 }],
    dependencies: [{ ecosystem: "npm", name: "hono", version: "4.0.0" }],
  },
  committedAt: "2026-10-20T14:58:31Z",
});

const WHAT_IT_IS =
  "Demo is a small TypeScript tool that turns plain notes into structured cards. It parses the text of a note, splits it into lines and renders each part as HTML, so that a portfolio page can show notes without any manual formatting. It is written for developers who keep notes in plain text files and want to publish them quickly.";

/** A card that passes every validation step for the fixture project. */
export function validCard(): CardJson {
  return {
    oneLiner: "A small TypeScript tool that turns plain notes into HTML cards.",
    whatItIs: WHAT_IT_IS,
    roleAndContext: "Sole author of the project.",
    stack: { languages: ["TypeScript"], frameworks: ["Hono"], infrastructure: [], tools: [] },
    architecture:
      "A parser splits the note into lines.\n\nA renderer turns each line into an HTML paragraph.",
    highlights: [
      "Parses notes without any dependency.",
      "Renders HTML paragraphs.",
      "Handles 120 requests per second according to its README.",
    ],
    challengesAndDecisions: [
      {
        challenge: "Keeping the output predictable.",
        decision: "Render one paragraph per line.",
        rationale: "A simple mapping is easy to review.",
      },
    ],
    metricsAndFacts: [
      { label: "Throughput", value: "120 requests per second" },
      { label: "Source files", value: "6 TypeScript files" },
    ],
    links: [
      { label: "Documentation", url: "https://docs.example.dev/guide" },
      { label: "Live demo", url: "https://demo.example.dev" },
    ],
    evidence: [
      { claim: "The parser splits lines.", paths: ["src/parser.ts"] },
      { claim: "Rendering lives in its own directory.", paths: ["src/render/"] },
    ],
  };
}

/** A `summary-only` card for the fixture project. */
export function validSummaryOnlyCard(): CardJson {
  const sentence =
    "The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page.";
  return {
    ...validCard(),
    architecture: Array.from({ length: 12 }, () => sentence).join(" "),
    modules: [
      { name: "parser", responsibility: "Splits a note into lines." },
      { name: "render", responsibility: "Turns lines into HTML." },
      { name: "index", responsibility: "Exposes the public entry point." },
    ],
    challengesAndDecisions: [
      {
        challenge: "Predictable output.",
        decision: "One paragraph per line.",
        rationale: "Easy to review.",
      },
      {
        challenge: "No dependencies.",
        decision: "Plain string handling.",
        rationale: "Small surface.",
      },
      { challenge: "Speed.", decision: "Single pass.", rationale: "Notes are short." },
    ],
  };
}

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 50, text: 50, reasoning: 0 },
};

/** A model answer: a text, or an error the provider call throws. */
export type MockAnswer = string | Error;

/** The mock model answering `answers` in order; `calls` records each request's options. */
export function mockModel(answers: readonly MockAnswer[]): MockLanguageModelV4 {
  const queue = [...answers];
  return new MockLanguageModelV4({
    provider: "askfolio.chat",
    modelId: "mock-card-model",
    doGenerate: async () => {
      const answer = queue.shift();
      if (answer === undefined) throw new Error("mock model: no answer left");
      if (answer instanceof Error) throw answer;
      return {
        content: [{ type: "text", text: answer }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: USAGE,
        warnings: [],
      };
    },
  });
}

/** An HTTP error of the provider. */
export function httpError(statusCode: number, body = "{}"): APICallError {
  return new APICallError({
    message: `status ${statusCode}`,
    url: "https://llm.example.test/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody: body,
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

/** Records the waits of the retry loop instead of sleeping. */
export function recordingSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}
