// The example of docs/14-headless-client.md §3.2 is the reference example
// (examples/portfolio-demo/headless/), byte for byte, and it runs against the built files: its
// markup and its script are read from the guide, the script's two imports are pointed at
// `askfolio-client.js` and `askfolio-markdown.js` built into os.tmpdir(), and it runs in a
// happy-dom page with topic buttons, a fake Turnstile and a fake service. It shows the chat after
// health, starts a topic from a button, renders a streamed answer, keeps the page's log across a
// page load, puts the question back after a dropped stream, renders a report with its disclaimer
// first, notes an expired conversation, shows the rate-limit and budget notices, and leaves the
// page untouched when the service is unavailable. It also runs without the parts the guide lets a
// site remove (the contact link under each notice, the job-offer form, the topic buttons, with
// which the page still recovers from a notice), keeps an offer typed during an analysis,
// announces an offer error found before sending, and keeps the Turnstile container out of sight
// while a notice is shown, back in the layout once it is lifted. Behaviours of a page in a real
// site each have a test: a note above an answer keeps a log that was at its bottom there, the counter takes the session's limits (also when a job offer opened the
// session), Enter rechecks a notice whose time has passed, a stored log of another shape does not
// stop the start, and a report takes the focus only when the visitor's last action was in the chat
// and the chat is still on screen. Also the visitor's share (a gauge from 50 %), the
// notice of the visitor's limit with the local hour (at 100 or on the refusal naming the limit),
// the near-limit line, and the hour in the budget notice.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readDoc } from "@askfolio/shared/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sessionBody } from "./client-helpers.js";
import {
  chatAnswer,
  errorResponse,
  fakeService,
  frame,
  HEALTH_OK,
  installTurnstile,
  jobOfferReport,
  jsonResponse,
  localHour,
  SESSION_OK,
  settle,
  sseResponse,
} from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = join(here, "..");
const exampleDir = join(here, "../../../examples/portfolio-demo/headless");
const GUIDE = readDoc("14-headless-client.md");
const outDir = mkdtempSync(join(tmpdir(), "askfolio-client-example-"));

/** The fenced block of the guide's §3.2 in `language` whose first line starts with `first`. */
function guideBlock(language: string, first: string): string {
  const section = GUIDE.slice(GUIDE.indexOf("### 3.2 The example"), GUIDE.indexOf("### 3.3"));
  const open = section.indexOf(`\`\`\`${language}\n${first}`);
  if (open === -1) throw new Error(`no ${language} block starting with ${first} in docs/14 §3.2`);
  const start = open + language.length + 4;
  return section.slice(start, section.indexOf("\n```\n", start) + 1);
}

const MARKUP = guideBlock("html", '<section id="askfolio"');
const STYLES = guideBlock("css", "/* The site's styles");
const SCRIPT = guideBlock("js", "// The site's own chat interface");

type Modules = { client: Record<string, unknown>; markdown: Record<string, unknown> };
let modules: Modules;
let example: (client: unknown, markdown: unknown) => Promise<void>;

/** The guide's script, with its two imports replaced by parameters. */
function exampleScript(): string {
  const imports = [
    { from: "/assets/askfolio-client.js", into: "__client" },
    { from: "/assets/askfolio-markdown.js", into: "__markdown" },
  ];
  let script = SCRIPT;
  for (const { from, into } of imports) {
    const pattern = new RegExp(`^import \\{([^}]*)\\} from "${from}";$`, "m");
    if (!pattern.test(script)) throw new Error(`the example no longer imports ${from}`);
    script = script.replace(pattern, `const {$1} = ${into};`);
  }
  return script;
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

const BUTTONS = `
  <button type="button" data-askfolio-scope="profile" data-askfolio-draft="Who are you?" hidden>Profile</button>
  <button type="button" data-askfolio-scope="project:demo-public" hidden>Project</button>`;

const FAILED = "The assistant is temporarily unavailable. Please try again in a moment.";
const UNAVAILABLE = "The assistant is temporarily unavailable. Please try again in a minute.";

const DONE = {
  turnId: "t_dHVybklkMDAwMDAwMDAwMDAw",
  conversationId: "c_Q29udmVyc2F0aW9uT25lMDE",
  status: "ok",
};

function streamed(text: string, conversationId = DONE.conversationId): Response {
  return sseResponse([
    ": open\n\n",
    frame("delta", { text: text.slice(0, 5) }),
    frame("delta", { text: text.slice(5) }),
    frame("message", { text, mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [{ path: "profile/PROFILE.md", kind: "profile" }] }),
    frame("done", { ...DONE, conversationId }),
  ]);
}

const REPORT = jobOfferReport({
  requirements: [
    {
      requirement: "Node.js",
      importance: "must",
      match: "strong",
      evidence: [{ projectId: "profile", description: "Seven years of Node.js." }],
    },
  ],
  gaps: ["No Kubernetes."],
});

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (node === null) throw new Error(`no ${selector}`);
  return node;
};

const question = () => $<HTMLTextAreaElement>("#askfolio-question");

/** Sends the question in the field (or `text`) and waits for the turn to end. */
async function ask(text?: string): Promise<void> {
  if (text !== undefined) question().value = text;
  $("#askfolio-ask").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect($("#askfolio-stop").hidden).toBe(false));
  await vi.waitFor(() => expect($("#askfolio-stop").hidden).toBe(true));
}

function logItems(): [string, string][] {
  return [...$("#askfolio-log").children].map((item) => [item.className, item.textContent ?? ""]);
}

/** The next 00:00 UTC, in ms since epoch. */
function nextMidnight(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
}

/** The budget notice, with the local hour of the next 00:00 UTC. */
function closedText(): string {
  return `The assistant has reached its daily limit and will be back at ${localHour(nextMidnight())}.`;
}

function noticeText(): string | null {
  const notice = $("#askfolio-notice");
  return notice.hidden ? null : (notice.querySelector(".askfolio-notice-text")?.textContent ?? "");
}

/**
 * Loads the page: topic buttons and the guide's markup, then the guide's script. `without` lists
 * the selectors of the parts the guide lets a site remove; `buttons: false` leaves out the topic
 * buttons.
 */
async function loadPage(options: { without?: string[]; buttons?: boolean } = {}): Promise<void> {
  document.documentElement.lang = "en";
  document.body.innerHTML = (options.buttons === false ? "" : BUTTONS) + MARKUP;
  for (const selector of options.without ?? []) {
    const part = document.querySelector(selector);
    if (part === null) throw new Error(`the markup has no ${selector}`);
    part.remove();
  }
  await example(modules.client, modules.markdown);
}

/** Sets the files of the offer's file input, as a visitor's pick would, and fires `change`. */
function pickFile(file: File): void {
  const input = $<HTMLInputElement>("#askfolio-offer-pdf");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
}

describe("docs/14-headless-client.md §3.2, the reference example", () => {
  test("is examples/portfolio-demo/headless/, byte for byte", () => {
    expect(readFileSync(join(exampleDir, "askfolio-assistant.js"), "utf8")).toBe(SCRIPT);
    expect(readFileSync(join(exampleDir, "askfolio-assistant.css"), "utf8")).toBe(STYLES);
    const page = readFileSync(join(exampleDir, "index.html"), "utf8");
    const start = page.indexOf("\n", page.indexOf("<!-- askfolio markup: start")) + 1;
    expect(page.slice(start, page.indexOf("      <!-- askfolio markup: end -->"))).toBe(MARKUP);
    expect(page).toContain('<script type="module" src="./askfolio-assistant.js"></script>');
  });
});

describe("the guide's example, against the built files", () => {
  test("health, a topic, a streamed turn, the log across a page load, a drop, a report, the notices", async () => {
    installTurnstile();
    const chat = [
      () => streamed("Hello **world**, from the assistant."),
      () => sseResponse([": open\n\n", frame("delta", { text: "Partial" })]),
      () => errorResponse(429, "rate_limited", { "Retry-After": "1" }),
      () => errorResponse(503, "budget_exhausted", { "Retry-After": "3600" }),
    ];
    const service = fakeService({
      chat: (_call, index) => chat[index]?.() ?? jsonResponse(500, {}),
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "exploring" }),
          frame("result", { report: REPORT }),
          frame("done", { turnId: DONE.turnId, status: "ok" }),
        ]),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();

    await loadPage();
    expect($("#askfolio").hidden).toBe(false);
    expect($(".askfolio-disclosure").textContent).toBe(
      "AI assistant. Answers may contain mistakes.",
    );
    expect($(".askfolio-offer-notice").textContent).toMatch(
      /^The analysis will be generated by an AI assistant/,
    );
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-askfolio-scope]")].map((b) => b.hidden),
    ).toEqual([false, false]);
    expect($("#askfolio-topic").textContent).toBe("Topic: the profile and all projects");

    // A topic button: the scope and its draft, nothing sent.
    $("[data-askfolio-scope=profile]").click();
    await vi.waitFor(() => expect(question().value).toBe("Who are you?"));
    expect($("#askfolio-topic").textContent).toBe("Topic: the profile");
    expect(service.to("/v1/chat")).toHaveLength(0);

    await ask();
    expect(logItems()).toEqual([
      ["visitor", "Who are you?"],
      ["assistant", "Hello world, from the assistant.Sourcesprofile/PROFILE.md"],
    ]);
    expect($("#askfolio-log li.assistant strong").textContent).toBe("world");
    expect($("#askfolio-live").textContent).toBe("Hello world, from the assistant."); // no sources
    // A service that sends no share and no budget: no gauge, no near-limit line.
    expect($("#askfolio-usage").hidden).toBe(true);
    expect($("#askfolio-near").hidden).toBe(true);
    expect(service.to("/v1/chat")[0]?.body).toEqual({ scope: "profile", message: "Who are you?" });

    // A page load in the same tab: the client restores the session and the scope, the page its log.
    await loadPage();
    expect(logItems()).toEqual([
      ["visitor", "Who are you?"],
      ["assistant", "Hello world, from the assistant."],
    ]);
    expect($("#askfolio-topic").textContent).toBe("Topic: the profile");
    expect(service.to("/v1/sessions")).toHaveLength(1);

    // A dropped stream: a notice under what streamed, and the question back in the field.
    await ask("Tell me more");
    expect(logItems().slice(-2)).toEqual([
      ["assistant", "Partial"],
      ["note", "The answer was interrupted."],
    ]);
    expect(question().value).toBe("Tell me more");
    expect(service.to("/v1/chat")[1]?.body).toEqual({
      scope: "profile",
      message: "Tell me more",
      conversationId: DONE.conversationId,
    });

    // A pasted job offer: the report, disclaimer first, as text.
    $<HTMLTextAreaElement>("#askfolio-offer-text").value = "Senior engineer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($("#askfolio-report").children.length).toBeGreaterThan(0));
    const report = $("#askfolio-report");
    expect(report.firstElementChild?.textContent).toBe("AI-generated analysis.");
    expect(report.textContent).toContain("Node.js: Required, Strong match");
    expect(report.textContent).toContain("Profile: Seven years of Node.js.");
    expect(report.textContent).toContain("No Kubernetes.");
    expect($<HTMLTextAreaElement>("#askfolio-offer-text").value).toBe("");

    // Rate limited with a short Retry-After (a stream still closing): a wait, no contact link.
    await ask("One more");
    expect(noticeText()).toBe(
      "The previous answer is still closing. Please try again in a few seconds.",
    );
    expect($("#askfolio-notice .askfolio-contact").hidden).toBe(true);
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    await vi.waitFor(() => expect(noticeText()).toBeNull(), { timeout: 3000 });
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);

    // The budget exhausted before the answer: the budget notice, nothing can be sent.
    await ask("And another");
    expect(noticeText()).toBe(closedText());
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect($<HTMLButtonElement>("#askfolio-analyse").disabled).toBe(true);
    expect($("#askfolio").hidden).toBe(false);
  });

  test("an expired conversation: a note before the new answer, and the page's log starts over", async () => {
    installTurnstile();
    const chat = [
      () => streamed("First answer."),
      () => errorResponse(404, "not_found"),
      () => streamed("Second answer.", "c_Q29udmVyc2F0aW9uVHdvMDI"),
    ];
    const service = fakeService({
      chat: (_call, index) => chat[index]?.() ?? jsonResponse(500, {}),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("First");
    await ask("Second");
    expect(logItems().map(([kind]) => kind)).toEqual([
      "visitor",
      "assistant",
      "visitor",
      "note",
      "assistant",
    ]);
    expect(logItems()[3]?.[1]).toBe("Your previous conversation expired. A new one has started.");
    expect(service.to("/v1/chat")[2]?.body).toEqual({ scope: "all", message: "Second" });
    await loadPage();
    expect(logItems().map(([, text]) => text)).toEqual(["Second", "Second answer."]);
  });

  test("a quota: the limit notice with the contact link, the question back in the field", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () => errorResponse(429, "rate_limited", { "Retry-After": "600" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Hello");
    expect(noticeText()).toBe(
      "You have reached the message limit for now. Please come back later.",
    );
    expect($("#askfolio-notice .askfolio-contact").hidden).toBe(false);
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect(question().value).toBe("Hello");
    expect(logItems()).toEqual([["visitor", "Hello"]]);
  });

  test("a service that is unavailable leaves the page as it is, with no session or Turnstile", async () => {
    const turnstile = installTurnstile();
    const service = fakeService({
      health: () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    expect($("#askfolio").hidden).toBe(true);
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-askfolio-scope]")].map((b) => b.hidden),
    ).toEqual([true, true]);
    expect(service.calls.map((call) => call.path)).toEqual(["/v1/health"]);
    expect(turnstile.renders).toHaveLength(0);
  });

  test("a budget exhausted at load shows the chat with the budget notice, Send disabled", async () => {
    const service = fakeService({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    expect($("#askfolio").hidden).toBe(false);
    expect(noticeText()).toBe(closedText());
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect(service.calls.map((call) => call.path)).toEqual(["/v1/health"]);
  });
});

describe("the visitor's share and the service's budget (D9)", () => {
  function answered(usage: Record<string, unknown>): Response {
    return sseResponse(chatAnswer("Fine.", { ...DONE, ...usage }));
  }

  function gauge() {
    const usage = $("#askfolio-usage");
    return {
      shown: !usage.hidden,
      text: usage.querySelector("p")?.textContent ?? "",
      width: usage.querySelector("span")?.style.width ?? "",
    };
  }

  const reachedText = () =>
    `You have reached your limit for today. You can ask again from ${localHour(nextMidnight())}.`;

  test("nothing below 50; from 50 the sentence and a bar hidden from screen readers, never announced", async () => {
    installTurnstile();
    const chat = [
      () => answered({ visitorShare: 49, budget: "ok" }),
      () => answered({ visitorShare: 62, budget: "ok" }),
    ];
    const service = fakeService({
      sessions: () => jsonResponse(201, { ...sessionBody(), visitorShare: 30, budget: "ok" }),
      chat: (_call, index) => chat[index]?.() ?? jsonResponse(500, {}),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("First");
    expect(gauge().shown).toBe(false);
    await ask("Second");
    expect(gauge()).toEqual({
      shown: true,
      text: "You have used 62% of your daily limit.",
      width: "62%",
    });
    expect($(".askfolio-meter").getAttribute("aria-hidden")).toBe("true");
    expect($("#askfolio-usage").closest("[aria-live]")).toBeNull();
    expect($("#askfolio-live").textContent).toBe("Fine.");
    expect(noticeText()).toBeNull();
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false); // a gauge blocks nothing
  });

  test("a turn ending at 100: the limit notice with the local hour and the contact link, read after the answer", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () => answered({ visitorShare: 100, budget: "ok" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Last one");
    expect(logItems()).toEqual([
      ["visitor", "Last one"],
      ["assistant", "Fine."],
    ]);
    expect(noticeText()).toBe(reachedText());
    expect($("#askfolio-notice .askfolio-contact").hidden).toBe(false);
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect($<HTMLButtonElement>("#askfolio-analyse").disabled).toBe(true);
    expect($("#askfolio-live").textContent).toBe(`Fine. ${reachedText()}`);
    expect(gauge()).toMatchObject({ shown: true, width: "100%" });
  });

  test("the refusal at the ceiling names the limit: the same notice, not a quota's, the question back", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () =>
        jsonResponse(
          429,
          {
            error: { code: "rate_limited", message: "Too many requests." },
            limit: "visitor_daily_budget",
            visitorShare: 100,
            budget: "ok",
          },
          { "Retry-After": String(Math.ceil((nextMidnight() - Date.now()) / 1000)) },
        ),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Hello");
    expect(noticeText()).toBe(reachedText());
    expect($("#askfolio-notice .askfolio-contact").hidden).toBe(false);
    expect($("#askfolio-live").textContent).toBe(reachedText());
    expect(question().value).toBe("Hello");
  });

  test("a temporary stream failure invites a retry in the chat and the offer form", async () => {
    installTurnstile();
    const failure = () =>
      sseResponse([
        ": open\n\n",
        frame("error", { code: "service_unavailable", message: "Failed." }),
        frame("done", { turnId: DONE.turnId, status: "error" }),
      ]);
    const service = fakeService({ chat: failure, jobOffer: failure });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Hello");
    expect(logItems().at(-1)).toEqual(["note", FAILED]);
    expect(question().value).toBe("Hello");
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
    $<HTMLTextAreaElement>("#askfolio-offer-text").value = "Senior engineer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() =>
      expect($("#askfolio-offer-error").textContent).toBe(
        "The analysis failed temporarily. Please try again in a moment.",
      ),
    );
    expect(noticeText()).toBeNull();
    expect(service.to("/v1/chat")).toHaveLength(1);
    expect(service.to("/v1/job-offer")).toHaveLength(1);
  });

  test("a failed turn whose done says 100: the limit notice, no retry, the failure read first", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("error", { code: "service_unavailable", message: "The turn failed." }),
          frame("done", { ...DONE, status: "error", visitorShare: 100, budget: "ok" }),
        ]),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Hello");
    expect(noticeText()).toBe(reachedText());
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect($("#askfolio-live").textContent).toBe(`${FAILED} ${reachedText()}`);
    expect(gauge()).toMatchObject({ shown: true, width: "100%" });
  });

  test("a done that reports the budget exhausted: the answer, then the day's line; the chat stays open", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () => answered({ visitorShare: 40, budget: "exhausted" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Last one");
    expect(logItems()).toEqual([
      ["visitor", "Last one"],
      ["assistant", "Fine."],
    ]);
    expect(noticeText()).toBeNull(); // only a refused request or health blocks the chat
    expect($("#askfolio-near").hidden).toBe(false);
    expect($("#askfolio-near").textContent).toBe(closedText());
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
    expect($("#askfolio-live").textContent).toBe(`Fine. ${closedText()}`);
  });

  test("a done at 100 on a closed day: the visitor's own limit notice", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () => answered({ visitorShare: 100, budget: "exhausted" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("Last one");
    expect(noticeText()).toBe(reachedText());
    expect($("#askfolio-near").hidden).toBe(true);
  });

  test("a job offer's done at 100: the report, then the limit notice", async () => {
    installTurnstile();
    const service = fakeService({
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("result", { report: REPORT }),
          frame("done", {
            turnId: DONE.turnId,
            status: "ok",
            visitorShare: 100,
            budget: "ok",
          }),
        ]),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    $<HTMLTextAreaElement>("#askfolio-offer-text").value = "Senior engineer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(noticeText()).toBe(reachedText()));
    expect($("#askfolio-report").firstElementChild?.textContent).toBe("AI-generated analysis.");
    expect($("#askfolio-live").textContent).toBe(`Backend role. ${reachedText()}`);
  });

  test("near_limit from health: one line with the local hour, hidden while a notice shows", async () => {
    installTurnstile();
    const service = fakeService({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "near_limit" }),
      chat: () => errorResponse(429, "rate_limited", { "Retry-After": "600" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    expect($("#askfolio-near").hidden).toBe(false);
    expect($("#askfolio-near").textContent).toBe(
      `The assistant is close to its daily limit and may pause until ${localHour(nextMidnight())}.`,
    );
    expect(noticeText()).toBeNull();
    expect(service.to("/v1/sessions")).toHaveLength(0);
    await ask("Hello");
    expect(noticeText()).toBe(
      "You have reached the message limit for now. Please come back later.",
    );
    expect($("#askfolio-near").hidden).toBe(true);
  });
});

describe("the parts the guide lets a site remove, a refused session, and the job-offer form's offer and errors", () => {
  const NO_CONTACT = [".askfolio-contact"];

  test("without the contact link: the budget notice at load, Send disabled, the page still works", async () => {
    installTurnstile();
    const health = [
      () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
      () => jsonResponse(200, HEALTH_OK),
    ];
    const service = fakeService({
      health: (_call, index) => health[Math.min(index, 1)]?.() ?? jsonResponse(500, {}),
      chat: () => streamed("Back again."),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage({ without: NO_CONTACT });
    expect(document.querySelector(".askfolio-contact")).toBeNull();
    expect(noticeText()).toBe(closedText());
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    // The handlers are registered: a topic button still sets its draft.
    $("[data-askfolio-scope=profile]").click();
    await vi.waitFor(() => expect(question().value).toBe("Who are you?"));
  });

  test("without the contact link: the limit notice after a quota, Send disabled", async () => {
    installTurnstile();
    const service = fakeService({
      chat: () => errorResponse(429, "rate_limited", { "Retry-After": "600" }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage({ without: NO_CONTACT });
    await ask("Hello");
    await vi.waitFor(() =>
      expect(noticeText()).toBe(
        "You have reached the message limit for now. Please come back later.",
      ),
    );
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect($("#askfolio-live").textContent).toBe(
      "You have reached the message limit for now. Please come back later.",
    );
  });

  test("without the contact link: the unavailable notice after a 503, Send and Analyse disabled", async () => {
    installTurnstile();
    const service = fakeService({ chat: () => errorResponse(503, "service_unavailable") });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage({ without: NO_CONTACT });
    await ask("Hello");
    await vi.waitFor(() => expect(noticeText()).toBe(UNAVAILABLE));
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
    expect($<HTMLButtonElement>("#askfolio-analyse").disabled).toBe(true);
  });

  test("without the job-offer form and the report: the chat shows and a turn completes", async () => {
    installTurnstile();
    const service = fakeService({ chat: () => streamed("Hello there.") });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage({ without: ["#askfolio-offer", "#askfolio-report"] });
    expect($("#askfolio").hidden).toBe(false);
    await ask("Hi");
    expect(logItems()).toEqual([
      ["visitor", "Hi"],
      ["assistant", "Hello there.Sourcesprofile/PROFILE.md"],
    ]);
  });

  test("with no topic button: back from the budget notice when the visitor returns to the chat after retryAt", async () => {
    installTurnstile();
    const health = [
      () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
      () => jsonResponse(200, HEALTH_OK),
    ];
    const service = fakeService({
      health: (_call, index) => health[Math.min(index, 1)]?.() ?? jsonResponse(500, {}),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await loadPage({ buttons: false });
      expect(noticeText()).not.toBeNull();
      // Before retryAt, a focus asks nothing.
      question().focus();
      await settle();
      expect(service.to("/v1/health")).toHaveLength(1);
      question().blur();
      vi.setSystemTime(Date.now() + 26 * 3_600_000);
      question().focus();
      await vi.waitFor(() => expect(noticeText()).toBeNull());
      expect(service.to("/v1/health")).toHaveLength(2);
      question().value = "Hello";
      question().dispatchEvent(new Event("input"));
      expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a 503 pauses sending for a minute without a request, even with focus in the field", async () => {
    installTurnstile();
    const service = fakeService({ chat: () => errorResponse(503, "service_unavailable") });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await loadPage({ buttons: false });
      question().focus();
      await ask("Hello");
      expect(noticeText()).toBe(UNAVAILABLE);
      expect($("#askfolio-notice .askfolio-contact").hidden).toBe(false);
      const requests = service.calls.length;
      vi.advanceTimersByTime(59_000);
      expect(noticeText()).toBe(UNAVAILABLE);
      vi.advanceTimersByTime(1000);
      expect(noticeText()).toBeNull();
      expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
      expect(service.calls).toHaveLength(requests);
      await ask();
      expect(noticeText()).toBe(UNAVAILABLE);
      expect(service.to("/v1/health")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an unavailable health recheck replaces the budget notice with a one-minute pause", async () => {
    const service = fakeService({
      health: (_call, index) =>
        jsonResponse(
          200,
          index === 0 ? { ...HEALTH_OK, budget: "exhausted" } : { ...HEALTH_OK, snapshot: null },
        ),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await loadPage({ buttons: false });
      vi.setSystemTime(nextMidnight() + 1000);
      $("#askfolio-new").focus();
      await vi.waitFor(() => expect(noticeText()).toBe(UNAVAILABLE));
      vi.advanceTimersByTime(60_000);
      expect(noticeText()).toBeNull();
      expect(service.to("/v1/health")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a refused session: no challenge under the limit notice, then back in the layout for the next session", async () => {
    const turnstile = installTurnstile();
    const service = fakeService({
      sessions: (_call, index) =>
        index === 0
          ? errorResponse(429, "rate_limited", { "Retry-After": "600" })
          : jsonResponse(201, sessionBody()),
      chat: () => streamed("Hello again."),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await loadPage({ buttons: false });
      const challenge = $("#askfolio-turnstile");
      expect(challenge.hidden).toBe(false);
      question().focus();
      await vi.waitFor(() =>
        expect(noticeText()).toBe(
          "You have reached the message limit for now. Please come back later.",
        ),
      );
      expect(turnstile.renders).toHaveLength(1);
      expect(challenge.hidden).toBe(true); // the challenge's last state does not show
      question().blur();
      // The hour has passed: the visitor comes back, health lifts the notice, a send needs a session.
      vi.setSystemTime(Date.now() + 601_000);
      question().focus();
      await vi.waitFor(() => expect(noticeText()).toBeNull());
      expect(challenge.hidden).toBe(false);
      await ask("Hello");
      expect(service.to("/v1/sessions")).toHaveLength(2);
      expect(service.to("/v1/chat")).toHaveLength(1);
      expect(logItems().at(-1)?.[1]).toBe("Hello again.Sourcesprofile/PROFILE.md");
      expect(challenge.hidden).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an offer typed during the analysis is kept; the offer sent is cleared", async () => {
    installTurnstile();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = fakeService({
      jobOffer: async () => {
        await held;
        return sseResponse([
          ": open\n\n",
          frame("result", { report: REPORT }),
          frame("done", { turnId: DONE.turnId, status: "ok" }),
        ]);
      },
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    const field = $<HTMLTextAreaElement>("#askfolio-offer-text");
    field.value = "First offer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(service.to("/v1/job-offer")).toHaveLength(1));
    field.value = "Second offer, typed while the first is analysed.";
    release();
    await vi.waitFor(() => expect($("#askfolio-report").children.length).toBeGreaterThan(0));
    expect(field.value).toBe("Second offer, typed while the first is analysed.");

    // Without typing meanwhile, the offer sent leaves the page.
    field.value = "Third offer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(service.to("/v1/job-offer")).toHaveLength(2));
    await vi.waitFor(() => expect(field.value).toBe(""));
  });

  test("an offer error found at once is announced, and the fields point to it", async () => {
    installTurnstile();
    const service = fakeService();
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    for (const id of ["#askfolio-offer-text", "#askfolio-offer-pdf"]) {
      expect($(id).getAttribute("aria-describedby")).toBe("askfolio-offer-error");
    }
    pickFile(new File(["hello"], "offer.txt", { type: "text/plain" }));
    await vi.waitFor(() =>
      expect($("#askfolio-offer-error").textContent).toBe("Only PDF files are accepted."),
    );
    expect($("#askfolio-live").textContent).toBe("Only PDF files are accepted.");

    announceReset();
    const field = $<HTMLTextAreaElement>("#askfolio-offer-text");
    field.value = "x".repeat(30_001);
    field.dispatchEvent(new Event("input"));
    expect($("#askfolio-live").textContent).toBe("This text is too long (30000 characters max).");
    expect(service.to("/v1/job-offer")).toHaveLength(0);
  });
});

describe("the log, the limits, Enter after a notice, the stored log and the report's focus", () => {
  /**
   * Gives the log the layout happy-dom does not compute: each item 40 pixels high in a view of
   * 100, a scroll position clamped as a browser clamps it, and the items' boxes where that
   * position puts them. Call it after `loadPage`, which replaces the log.
   */
  function layOutLog(): HTMLElement {
    const log = $("#askfolio-log");
    const ITEM = 40;
    const VIEW = 100;
    let top = 0;
    const height = () => log.children.length * ITEM;
    Object.defineProperties(log, {
      clientHeight: { configurable: true, get: () => VIEW },
      scrollHeight: { configurable: true, get: height },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height() - VIEW));
        },
      },
    });
    log.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return { top: [...log.children].indexOf(this) * ITEM - top } as DOMRect;
    });
    return log;
  }

  test("a note above the answer keeps a log that was at its bottom there, and the log follows the new answer", async () => {
    installTurnstile();
    const chat = [
      () => streamed("First answer."),
      () => errorResponse(404, "not_found"),
      () => streamed("Second answer.", "c_Q29udmVyc2F0aW9uVHdvMDI"),
    ];
    const service = fakeService({
      chat: (_call, index) => chat[index]?.() ?? jsonResponse(500, {}),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    try {
      const log = layOutLog();
      await ask("First");
      await ask("Second");
      expect(logItems().map(([kind]) => kind)).toEqual([
        "visitor",
        "assistant",
        "visitor",
        "note",
        "assistant",
      ]);
      // The log followed the answer until the question ("Second", the third item) reached its top.
      expect(log.scrollTop).toBe(2 * 40);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("once a session opens, the counter and Send use the session's limits", async () => {
    installTurnstile();
    const limits = { ...SESSION_OK.limits, maxMessageChars: 500 };
    const service = fakeService({
      sessions: () => jsonResponse(201, { ...sessionBody(), limits }),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    question().value = "x".repeat(600);
    question().dispatchEvent(new Event("input"));
    expect($("#askfolio-counter").textContent).toBe("600/4000");
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
    question().focus();
    await vi.waitFor(() => expect(service.to("/v1/sessions")).toHaveLength(1));
    await vi.waitFor(() =>
      expect($("#askfolio-counter").textContent).toBe(
        "Your message is too long (500 characters max).",
      ),
    );
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
  });

  test("a session opened by a job offer: the counter and Send use its limits after the report", async () => {
    installTurnstile();
    const limits = { ...SESSION_OK.limits, maxMessageChars: 500 };
    const service = fakeService({
      sessions: () => jsonResponse(201, { ...sessionBody(), limits }),
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("result", { report: REPORT }),
          frame("done", { turnId: DONE.turnId, status: "ok" }),
        ]),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    question().value = "x".repeat(600);
    question().dispatchEvent(new Event("input"));
    expect($("#askfolio-counter").textContent).toBe("600/4000");
    // The offer opens the session; the question field never takes the focus.
    $<HTMLTextAreaElement>("#askfolio-offer-text").value = "Senior engineer. ".repeat(20);
    $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($("#askfolio-report").children.length).toBeGreaterThan(0));
    expect(service.to("/v1/sessions")).toHaveLength(1);
    expect($("#askfolio-counter").textContent).toBe(
      "Your message is too long (500 characters max).",
    );
    expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(true);
  });

  test("once a notice's time has passed, Enter in the field asks health again and sends", async () => {
    installTurnstile();
    const health = [
      () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
      () => jsonResponse(200, HEALTH_OK),
    ];
    const service = fakeService({
      health: (_call, index) => health[Math.min(index, 1)]?.() ?? jsonResponse(500, {}),
      chat: () => streamed("Back again."),
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await loadPage({ buttons: false });
      question().focus(); // the focus comes into the chat before retryAt, and stays there
      await settle();
      expect(service.to("/v1/health")).toHaveLength(1);
      vi.setSystemTime(Date.now() + 26 * 3_600_000);
      question().value = "Hello";
      question().dispatchEvent(new Event("input"));
      question().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      await vi.waitFor(() => expect(noticeText()).toBeNull());
      await vi.waitFor(() =>
        expect(logItems().at(-1)?.[1]).toBe("Back again.Sourcesprofile/PROFILE.md"),
      );
      expect(service.to("/v1/health")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a stored log of another shape is ignored at start: the chat shows and works", async () => {
    installTurnstile();
    const service = fakeService({ chat: () => streamed("First answer.") });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    await ask("First");
    for (const items of [5, [null]]) {
      sessionStorage.setItem(
        "site:askfolio-log",
        JSON.stringify({ id: DONE.conversationId, items }),
      );
      await loadPage();
      expect($("#askfolio").hidden).toBe(false);
      expect(logItems()).toEqual([]);
      expect(
        [...document.querySelectorAll<HTMLElement>("[data-askfolio-scope]")].map((b) => b.hidden),
      ).toEqual([false, false]);
      $("[data-askfolio-scope=profile]").click();
      await vi.waitFor(() => expect(question().value).toBe("Who are you?"));
    }
  });

  test("after a report, the focus moves to it only when the visitor's last action was in the chat and the chat is on screen", async () => {
    installTurnstile();
    let release: () => void = () => undefined;
    const service = fakeService({
      jobOffer: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return sseResponse([
          ": open\n\n",
          frame("result", { report: REPORT }),
          frame("done", { turnId: DONE.turnId, status: "ok" }),
        ]);
      },
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    await loadPage();
    const elsewhere = document.body.appendChild(document.createElement("p"));
    const report = $("#askfolio-report");

    /**
     * Clicks Analyse with the focus left on the page's body, as Safari leaves it after a click on
     * a button and as a browser leaves it once the focused button is disabled (happy-dom keeps the
     * focus on a disabled button); lets `meanwhile` act during the analysis; waits for the report.
     */
    async function analyse(meanwhile: () => void): Promise<void> {
      (document.activeElement as HTMLElement | null)?.blur();
      $<HTMLTextAreaElement>("#askfolio-offer-text").value = "Senior engineer. ".repeat(20);
      report.replaceChildren();
      $("#askfolio-analyse").dispatchEvent(new Event("pointerdown", { bubbles: true }));
      const sent = service.to("/v1/job-offer").length;
      $("#askfolio-offer").dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(service.to("/v1/job-offer")).toHaveLength(sent + 1));
      meanwhile();
      release();
      await vi.waitFor(() => expect(report.children.length).toBeGreaterThan(0));
      await settle();
    }

    // The visitor's last action was the click on Analyse: the report takes the focus.
    await analyse(() => undefined);
    expect(document.activeElement).toBe(report);

    // The visitor clicked elsewhere on the page during the analysis: the focus stays there.
    await analyse(() => elsewhere.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(document.activeElement).toBe(document.body);

    // The visitor scrolled the chat off the screen during the analysis, with no click and no
    // focus elsewhere: the report does not take the focus, which would scroll the page back. The
    // report, once drawn, brings the chat's end back on screen: what counts is where it was before.
    const chat = $("#askfolio");
    const box = vi
      .spyOn(chat, "getBoundingClientRect")
      .mockImplementation(
        () => ({ top: -900, bottom: report.children.length > 0 ? 200 : -100 }) as DOMRect,
      );
    await analyse(() => undefined);
    expect(document.activeElement).toBe(document.body);

    // The same with the focus left in the empty question field: it stays there.
    await analyse(() => question().focus());
    expect(document.activeElement).toBe(question());
    box.mockRestore();
  });
});

/** Empties the live region, so that the next announcement is seen as new. */
function announceReset(): void {
  $("#askfolio-live").textContent = "";
}

describe("a response read after the 00:00 UTC that followed its send", () => {
  const MIDNIGHT = Date.UTC(2026, 9, 21);
  const SENT = MIDNIGHT - 200;
  const RECEIVED = MIDNIGHT + 100;

  test("the refusal at the ceiling: the notice ends with its retryAfter, and a failed turn after it blocks nothing", async () => {
    installTurnstile();
    const service = fakeService({
      chat: (_call, index) => {
        if (index > 0) throw new TypeError("fetch failed");
        // The refusal as the service wrote it before 00:00 UTC, read after it.
        const refusal = jsonResponse(
          429,
          {
            error: { code: "rate_limited", message: "Too many requests." },
            limit: "visitor_daily_budget",
            visitorShare: 100,
            budget: "ok",
          },
          { "Retry-After": "1" },
        );
        vi.setSystemTime(RECEIVED);
        return refusal;
      },
    });
    vi.stubGlobal("fetch", service.fetch);
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(SENT - 60_000);
      await loadPage({ buttons: false });
      vi.setSystemTime(SENT);
      await ask("Hello");
      // The hour of the notice's own end: the refusal's retryAfter, one second after it is read.
      expect(noticeText()).toBe(
        `You have reached your limit for today. You can ask again from ${localHour(RECEIVED + 1000)}.`,
      );
      expect($("#askfolio-usage").hidden).toBe(true);
      expect(service.to("/v1/health")).toHaveLength(1);
      // Past the refusal's retryAfter: the visitor's next action asks health again.
      vi.setSystemTime(RECEIVED + 1500);
      question().focus();
      await vi.waitFor(() => expect(noticeText()).toBeNull());
      expect(service.to("/v1/health")).toHaveLength(2);
      await ask("Hello again");
      expect($("#askfolio-live").textContent).toBe(
        "The assistant cannot be reached. Check your connection and try again.",
      );
      expect(noticeText()).toBeNull();
      expect($("#askfolio-usage").hidden).toBe(true);
      expect($<HTMLButtonElement>("#askfolio-send").disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
