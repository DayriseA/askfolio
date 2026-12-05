// @vitest-environment node
// Acceptance criterion 2 of task 44: the headless client's bundle and its Markdown bundle are each
// one ES module with no import, hold no zod and no custom element, and import under Node without
// throwing and without a request or a storage access. The build is the package's own
// (scripts/build.mjs, scripts/build-types.mjs), run into a directory under os.tmpdir(); the
// declarations shipped next to the bundles import nothing, declare the approved names, and are
// the API reference of docs/14-headless-client.md. The widget's own bundle stays covered by
// build.test.ts.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readDoc } from "./transcripts.js";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "askfolio-client-build-"));
const script = (name: string) => join(packageDir, "scripts", name);
const CLIENT = join(outDir, "askfolio-client.js");
const MARKDOWN = join(outDir, "askfolio-markdown.js");
const ZOD = /ZodError|\$ZodType|zod\.dev/;

/**
 * The names of section 1.3 of the approved API draft, `OFFER_NOTICE` (task 46), and `BudgetLevel`
 * and `Usage`, the day's limits as the service says them (task 62, D31).
 */
const CLIENT_VALUES = [
  "AI_DISCLOSURE",
  "AskfolioClient",
  "OFFER_DISCLAIMER",
  "OFFER_NOTICE",
  "TURNSTILE_ACTION",
  "messageLength",
  "offerTextLength",
];
const CLIENT_TYPES = [
  "Answer",
  "AskfolioClientOptions",
  "AskfolioError",
  "BudgetLevel",
  "Conversation",
  "ErrorCode",
  "Evidence",
  "Health",
  "InputCode",
  "InputError",
  "JobOfferReport",
  "Limits",
  "MessageRequest",
  "OfferInput",
  "OfferOutcome",
  "OfferRequest",
  "Progress",
  "Requirement",
  "Result",
  "Scope",
  "ServiceStatus",
  "SessionInfo",
  "SessionStore",
  "SourceFile",
  "TurnstileOptions",
  "Usage",
];

function run(name: string, args: string[]) {
  return spawnSync(process.execPath, [script(name), ...args], { encoding: "utf8" });
}

beforeAll(() => {
  const built = run("build.mjs", ["--out-dir", outDir, "--silent"]);
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`);
  const types = run("build-types.mjs", ["--out-dir", outDir]);
  if (types.status !== 0) throw new Error(`build-types failed: ${types.stderr}${types.stdout}`);
}, 120_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

/** The names a declaration file exports, from its `export` lines. */
function declaredNames(text: string): string[] {
  return [
    ...text.matchAll(
      /^export (?:declare )?(?:type|interface|class|function|const) ([A-Za-z_]\w*)/gm,
    ),
  ]
    .map((match) => match[1] ?? "")
    .sort();
}

/**
 * Imports both bundles in a fresh Node process, with `fetch` and `sessionStorage` replaced by
 * counters, constructs a client, then runs one turn with everything injected.
 */
const IMPORT_PROBE = `
const counts = { fetch: 0, storage: 0 };
globalThis.fetch = () => { counts.fetch += 1; throw new Error("no request at import"); };
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  get() { counts.storage += 1; return undefined; },
});
const globals = { document: typeof document, window: typeof window, HTMLElement: typeof HTMLElement };
const client = await import(process.argv[1]);
const markdown = await import(process.argv[2]);
const instance = new client.AskfolioClient({
  serviceUrl: "https://askfolio.test",
  turnstile: { getToken: async () => "XXXX.DUMMY.TOKEN.XXXX" },
});
const afterConstruct = { ...counts };
const sse = [
  ": open", "",
  "event: delta", 'data: {"text":"Hi"}', "",
  "event: message", 'data: {"text":"Hi there.","mode":"streamed","validation":"not_required"}', "",
  "event: done", 'data: {"turnId":"t_dHVybklkMDAwMDAwMDAwMDAw","conversationId":"c_Q29udmVyc2F0aW9uT25lMDE","status":"ok"}', "", "",
].join("\\n");
const origins = [];
const routes = {
  "/v1/health": () => new Response(JSON.stringify({ version: "1", snapshot: { version: "x", formatVersion: 1 }, budget: "ok", state: "ok", turnstileSiteKey: "1x00000000000000000000AA" })),
  "/v1/sessions": () => new Response(JSON.stringify({ token: "af1.t", expiresAt: new Date(Date.now() + 3600000).toISOString(), limits: { messagesPerSession: 1, jobOffersPerSession: 1, maxMessageChars: 100, maxTurnsPerConversation: 1, jobOfferMaxPdfBytes: 1, jobOfferMaxPdfPages: 1, jobOfferMaxTextChars: 1, jobOfferMinTextChars: 1 } }), { status: 201 }),
  "/v1/chat": () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } }),
};
const store = new Map();
const node = new client.AskfolioClient({
  serviceUrl: "https://askfolio.test",
  turnstile: { getToken: async () => "XXXX.DUMMY.TOKEN.XXXX" },
  storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
  fetch: (url, init = {}) => {
    origins.push(new Headers(init.headers).get("Origin"));
    return Promise.resolve(routes[new URL(url).pathname]());
  },
});
const result = await node.sendMessage({ scope: "all", message: "Hello" });
let renderError = null;
try { markdown.renderMarkdown("**x**"); } catch (error) { renderError = error.name; }
console.log(JSON.stringify({
  globals,
  afterConstruct,
  clientExports: Object.keys(client).sort(),
  markdownExports: Object.keys(markdown).sort(),
  result,
  stored: [...store.keys()],
  origins,
  renderError,
}));
`;

describe("the client bundles (criterion 2)", () => {
  test("the build writes the three bundles, their maps and the two declarations, nothing else", () => {
    expect(readdirSync(outDir).sort()).toEqual(
      [
        "askfolio-chat.js",
        "askfolio-chat.js.map",
        "askfolio-client.d.ts",
        "askfolio-client.js",
        "askfolio-client.js.map",
        "askfolio-markdown.d.ts",
        "askfolio-markdown.js",
        "askfolio-markdown.js.map",
      ].sort(),
    );
    expect(readFileSync(join(outDir, "askfolio-chat.js"), "utf8")).toContain("customElements");
  });

  test("hold no zod, no custom element, no Shadow DOM and no import", () => {
    for (const file of [CLIENT, MARKDOWN]) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toMatch(ZOD);
      expect(code, file).not.toMatch(/customElements|attachShadow|extends HTMLElement/);
      expect(code, file).not.toMatch(/\bimport\s*\(|\brequire\(/);
      expect(code, file).not.toMatch(/(?:^|[;}\s])import\s*[{*"'\w]/);
      expect(code, file).not.toMatch(/\bexport\s*\*\s*from\b|\}\s*from\s*["']/);
    }
    // The client has no Markdown parser: the renderer is the separate file.
    expect(readFileSync(CLIENT, "utf8")).not.toMatch(/marked/i);
  });

  test("import under Node without a DOM, a request or a storage access; a full turn runs there", () => {
    const probe = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", IMPORT_PROBE, CLIENT, MARKDOWN],
      { encoding: "utf8", cwd: outDir },
    );
    expect(probe.stderr).toBe("");
    expect(probe.status).toBe(0);
    const report = JSON.parse(probe.stdout);
    expect(report.globals).toEqual({
      document: "undefined",
      window: "undefined",
      HTMLElement: "undefined",
    });
    expect(report.afterConstruct).toEqual({ fetch: 0, storage: 0 });
    expect(report.clientExports).toEqual(CLIENT_VALUES);
    expect(report.markdownExports).toEqual(["renderMarkdown"]);
    expect(report.result).toMatchObject({
      ok: true,
      value: { text: "Hi there.", conversationId: "c_Q29udmVyc2F0aW9uT25lMDE" },
    });
    expect(report.stored).toEqual(["askfolio:session:https://askfolio.test"]);
    // Node sends no Origin of its own: the guide tells integrators to add one in their fetch.
    expect(report.origins).toEqual([null, null, null]);
    // Outside a browser, renderMarkdown needs a document (its declaration says so).
    expect(report.renderError).toBe("TypeError");
  });

  test("the build prints both sizes, against no threshold", () => {
    const result = run("check-size.mjs", ["--report", CLIENT, MARKDOWN]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const lines = result.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^askfolio-client\.js: \d+ bytes gzipped \(\d+\.\d KB\); not checked against a threshold$/,
    );
    expect(lines[1]).toMatch(/^askfolio-markdown\.js: \d+ bytes gzipped/);
    const missing = run("check-size.mjs", ["--report", join(outDir, "absent.js")]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("absent.js is missing");
  });
});

describe("the declarations", () => {
  test("import nothing", () => {
    for (const name of ["askfolio-client.d.ts", "askfolio-markdown.d.ts"]) {
      const text = readFileSync(join(outDir, name), "utf8");
      expect(text, name).not.toMatch(/^\s*import\b/m);
      expect(text, name).not.toMatch(/\bimport\s*\(/);
      expect(text, name).not.toMatch(/^\s*export\b[^;\n]*\bfrom\s*["']/m);
      expect(text, name).not.toMatch(/^\s*\/\/\/\s*<reference\b/m);
    }
  });

  test("declare exactly the approved names, with their doc comments", () => {
    const client = readFileSync(join(outDir, "askfolio-client.d.ts"), "utf8");
    expect(declaredNames(client)).toEqual([...CLIENT_VALUES, ...CLIENT_TYPES].sort());
    expect(client).toContain("export declare class AskfolioClient {\n    #private;");
    expect(client).toContain("Never `localStorage`, never a cookie.");
    expect(client).toContain("`file` with the fixed file name `offer.pdf`");
    const markdown = readFileSync(join(outDir, "askfolio-markdown.d.ts"), "utf8");
    expect(declaredNames(markdown)).toEqual(["RenderMarkdownOptions", "renderMarkdown"]);
  });

  test("are the API reference of docs/14-headless-client.md §10, byte for byte", () => {
    const guide = readDoc("14-headless-client.md");
    for (const [heading, name] of [
      ["### 10.1 `askfolio-client.d.ts`", "askfolio-client.d.ts"],
      ["### 10.2 `askfolio-markdown.d.ts`", "askfolio-markdown.d.ts"],
    ] as const) {
      const from = guide.indexOf(heading);
      expect(from, heading).toBeGreaterThan(-1);
      const open = guide.indexOf("```ts\n", from) + "```ts\n".length;
      const close = guide.indexOf("\n```\n", open);
      expect(guide.slice(open, close + 1), name).toBe(readFileSync(join(outDir, name), "utf8"));
    }
  });

  test("the build's check reports an import or a re-export", () => {
    const probe = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { dependencyLines } = await import(${JSON.stringify(pathToFileURL(script("build-types.mjs")).href)});
console.log(JSON.stringify(dependencyLines('import { type Failure } from "./stream.js";\\nexport { a } from "./b.js";\\n/// <reference types="node" />\\nexport type T = import("./c.js").C;\\nexport type Ok = 1;')));`,
      ],
      { encoding: "utf8" },
    );
    expect(probe.stderr).toBe("");
    expect(JSON.parse(probe.stdout)).toHaveLength(4);
  });
});
