// The usage example of the headless client's API draft (task 44,
// working_docs/backlog/44-client-api-draft.md §2) runs against the built files: the script is read
// from the draft, its two imports are pointed at `askfolio-client.js` and `askfolio-markdown.js`
// built into os.tmpdir(), and it runs in a happy-dom page with the markup it describes, a fake
// Turnstile and a fake service. It shows the chat after health, renders a streamed answer, keeps
// the page's log across a page load, puts the question back after a dropped stream, renders a
// report with its disclaimer first, and hides the chat when the budget is exhausted.
// When the guide (docs/14) takes the example over, point EXAMPLE_SOURCE at it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { fakeService } from "./client-helpers.js";
import {
  errorResponse,
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  sseResponse,
} from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = join(here, "..");
const EXAMPLE_SOURCE = join(here, "../../../working_docs/backlog/44-client-api-draft.md");
const outDir = mkdtempSync(join(tmpdir(), "askfolio-client-example-"));

type Modules = { client: Record<string, unknown>; markdown: Record<string, unknown> };
let modules: Modules;
let example: (client: unknown, markdown: unknown) => Promise<void>;

/** The script of the draft's usage example, with its two imports replaced by parameters. */
function exampleScript(): string {
  const text = readFileSync(EXAMPLE_SOURCE, "utf8");
  const start = text.indexOf('<script type="module">\n');
  const end = text.indexOf("</script>", start);
  if (start === -1 || end === -1) throw new Error("no usage example in the draft");
  const script = text.slice(start + '<script type="module">\n'.length, end);
  const imports = [
    'import { AskfolioClient, AI_DISCLOSURE } from "/assets/askfolio-client.js";\n',
    'import { renderMarkdown } from "/assets/askfolio-markdown.js";\n',
  ];
  for (const line of imports) {
    if (!script.includes(line)) throw new Error(`the example no longer starts with ${line}`);
  }
  return [
    "const { AskfolioClient, AI_DISCLOSURE } = __client;",
    "const { renderMarkdown } = __markdown;",
    script.replace(imports[0] ?? "", "").replace(imports[1] ?? "", ""),
  ].join("\n");
}

/**
 * Runs a built bundle in this page's context and returns its exports. Vitest's module runner
 * serves only the project's files, so the bundle's text is evaluated as it is, with its one
 * final `export{a as Name,…}` statement turned into a returned object: the bundles have no other
 * import or export (client-build.test.ts checks it), and module code is strict, as here.
 */
function evaluateBundle(path: string): Record<string, unknown> {
  const code = readFileSync(path, "utf8");
  const match = /export\{([^}]*)\};?\s*(?:\/\/# sourceMappingURL=\S*\s*)?$/.exec(code);
  if (match === null) throw new Error(`${path} does not end with its export statement`);
  const entries = (match[1] ?? "").split(",").map((pair) => {
    const [local, name] = pair.trim().split(/\s+as\s+/);
    return `${JSON.stringify(name ?? local)}: ${local}`;
  });
  const body = `"use strict";\n${code.slice(0, match.index)}\nreturn { ${entries.join(", ")} };`;
  return new Function(body)() as Record<string, unknown>;
}

beforeAll(async () => {
  const built = spawnSync(
    process.execPath,
    [join(packageDir, "scripts/build.mjs"), "--out-dir", outDir, "--silent"],
    { encoding: "utf8" },
  );
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`);
  modules = {
    client: evaluateBundle(join(outDir, "askfolio-client.js")),
    markdown: evaluateBundle(join(outDir, "askfolio-markdown.js")),
  };
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
    ...args: string[]
  ) => (client: unknown, markdown: unknown) => Promise<void>;
  example = new AsyncFunction("__client", "__markdown", exampleScript());
}, 120_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

const MARKUP = `
  <section id="chat" hidden>
    <p class="disclosure"></p>
    <ol id="log"></ol>
    <div id="turnstile"></div>
    <form id="ask"><input name="q"><button>Send</button></form>
    <button id="stop" hidden>Stop</button>
    <form id="offer"><input type="file" name="pdf"><textarea name="text"></textarea><button>Analyse</button></form>
    <div id="report"></div>
  </section>`;

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const DONE = {
  turnId: "t_dHVybklkMDAwMDAwMDAwMDAw",
  conversationId: "c_Q29udmVyc2F0aW9uT25lMDE",
  status: "ok",
};

function streamed(text: string): Response {
  return sseResponse([
    ": open\n\n",
    frame("delta", { text: text.slice(0, 5) }),
    frame("delta", { text: text.slice(5) }),
    frame("message", { text, mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [] }),
    frame("done", DONE),
  ]);
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (node === null) throw new Error(`no ${selector}`);
  return node;
};

function ask(question: string): void {
  const form = $<HTMLFormElement>("#ask");
  (form.elements.namedItem("q") as HTMLInputElement).value = question;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
}

function logItems(): [string, string][] {
  return [...$("#log").children].map((item) => [item.className, item.textContent ?? ""]);
}

/** Loads the page: fresh markup, then the example's script. */
async function loadPage(): Promise<void> {
  document.documentElement.lang = "en";
  document.body.dataset.askfolioScope = "all";
  document.body.innerHTML = MARKUP;
  await example(modules.client, modules.markdown);
}

describe("the usage example of the API draft, against the built files", () => {
  test("health, a streamed turn, the log kept across a page load, a dropped turn, a report", async () => {
    installTurnstile();
    const chat = [
      () => streamed("Hello **world**, from the assistant."),
      () => sseResponse([": open\n\n", frame("delta", { text: "Partial" })]),
      () => errorResponse(503, "budget_exhausted", { "Retry-After": "3600" }),
    ];
    const service = fakeService({
      chat: (_call, index) => chat[index]?.() ?? jsonResponse(500, {}),
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("result", {
            report: {
              formatVersion: 1,
              language: "en",
              summary: "Backend role.",
              requirements: [
                { requirement: "Node.js", importance: "must", match: "unknown", evidence: [] },
              ],
              gaps: [],
              questionsForCandidate: [],
              disclaimer: "AI-generated analysis.",
              input: { kind: "text", characters: 300, truncated: false },
            },
          }),
          frame("done", { turnId: DONE.turnId, status: "ok" }),
        ]),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();

    await loadPage();
    expect($("#chat").hidden).toBe(false);
    expect($(".disclosure").textContent).toBe("AI assistant. Answers may contain mistakes.");

    ask("Who are you?");
    await vi.waitFor(() => expect(logItems()).toHaveLength(2));
    await vi.waitFor(() => expect($("#stop").hidden).toBe(true));
    expect(logItems()).toEqual([
      ["visitor", "Who are you?"],
      ["assistant", "Hello world, from the assistant."],
    ]);
    expect($("#log li.assistant strong").textContent).toBe("world");
    expect(service.to("/v1/chat")[0]?.body).toEqual({ scope: "all", message: "Who are you?" });

    // A page load in the same tab: the client restores the session, the page its log.
    await loadPage();
    expect(logItems()).toEqual([
      ["visitor", "Who are you?"],
      ["assistant", "Hello world, from the assistant."],
    ]);
    expect(service.to("/v1/sessions")).toHaveLength(1);

    // A dropped stream: a notice under what streamed, and the question back in the input.
    ask("Tell me more");
    await vi.waitFor(() => expect(logItems().at(-1)?.[0]).toBe("note"));
    expect(logItems().at(-1)?.[1]).toBe(
      "The answer was interrupted. You can send your question again.",
    );
    expect(logItems().at(-2)).toEqual(["assistant", "Partial"]);
    expect(
      (
        (document.querySelector("#ask") as HTMLFormElement).elements.namedItem(
          "q",
        ) as HTMLInputElement
      ).value,
    ).toBe("Tell me more");
    expect(service.to("/v1/chat")[1]?.body).toEqual({
      scope: "all",
      message: "Tell me more",
      conversationId: DONE.conversationId,
    });

    // A pasted job offer: the report, disclaimer first.
    const offer = $<HTMLFormElement>("#offer");
    (offer.elements.namedItem("text") as HTMLTextAreaElement).value = "Senior engineer. ".repeat(
      20,
    );
    offer.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($("#report").children.length).toBeGreaterThan(0));
    expect([...$("#report").children].map((p) => p.textContent)).toEqual([
      "AI-generated analysis.",
      "Backend role.",
      "Node.js (must): unknown",
    ]);

    // The budget exhausted before the answer: the chat is hidden (rule 1).
    ask("One more");
    await vi.waitFor(() => expect($("#chat").hidden).toBe(true));
  });

  test("a service that is unavailable leaves the chat hidden, with no session or Turnstile", async () => {
    const turnstile = installTurnstile();
    const service = fakeService({
      health: () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    expect($("#chat").hidden).toBe(true);
    expect(service.calls.map((call) => call.path)).toEqual(["/v1/health"]);
    expect(turnstile.renders).toHaveLength(0);
  });
});
