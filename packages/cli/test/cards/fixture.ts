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

// Tree shapes for the bound of docs/04 §6.1 (task 33): each is sorted in byte order.
const pad = (n: number, width: number) => String(n).padStart(width, "0");

/**
 * Paths under one directory 4 levels deep (`lib/generated/fixtures/padding/`), long enough that
 * the whole tree exceeds `CARD_TREE_MAX_BYTES`, while their level-4 collapse is one entry.
 */
export function paddingPaths(count = 600): string[] {
  return Array.from(
    { length: count },
    (_, i) => `lib/generated/fixtures/padding/filler-${pad(i, 4)}-${"x".repeat(60)}.txt`,
  );
}

/** A flat project: 3,000 files at the root, and nothing else. */
export function flatTreePaths(): string[] {
  return Array.from({ length: 3000 }, (_, i) => `component-${pad(i, 4)}.tsx`).sort();
}

/** A deep project: 1,200 modules of three files, four or more levels deep. */
export function deepTreePaths(): string[] {
  const paths: string[] = [];
  for (let i = 0; i < 1200; i += 1) {
    const mod = `src/modules/mod-${pad(i, 4)}`;
    paths.push(`${mod}/handlers/create.ts`, `${mod}/handlers/delete.ts`, `${mod}/models/record.ts`);
  }
  return paths.sort();
}

/** A mixed project: root files, 300 shallow scripts, and 800 apps of five files each. */
export function mixedTreePaths(): string[] {
  const paths = ["README.md", "package.json", "tsconfig.json"];
  for (let i = 0; i < 300; i += 1) paths.push(`scripts/task-${pad(i, 3)}.sh`);
  for (let i = 0; i < 800; i += 1) {
    const app = `apps/app-${pad(i, 3)}`;
    paths.push(`${app}/src/main.ts`, `${app}/test/main.test.ts`);
    for (let k = 0; k < 3; k += 1) paths.push(`${app}/src/lib/util-${k}.ts`);
  }
  return paths.sort();
}

/** Many shallow files in directories: 30 root directories of 100 files each. */
export function shallowDirsTreePaths(): string[] {
  const paths: string[] = [];
  for (let d = 0; d < 30; d += 1) {
    for (let i = 0; i < 100; i += 1) {
      paths.push(`area-${pad(d, 2)}/document-with-a-long-name-${pad(i, 3)}.md`);
    }
  }
  return paths.sort();
}

/** A root holding thousands of files and two directories: the tree needs its last entry. */
export function fallbackTreePaths(): string[] {
  return [
    ...flatTreePaths(),
    "apps/web/src/main.ts",
    "apps/web/src/view.ts",
    "zeta/one.ts",
    "zeta/two.ts",
  ].sort();
}
