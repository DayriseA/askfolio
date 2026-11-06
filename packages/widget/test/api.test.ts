// The JavaScript API and DOM events (docs/08-widget.md §3, §4, §7, §10): acceptance criterion 4
// (a draft is never sent automatically), scope changes, the empty conversation, opening the
// job-offer view and the permanent AI disclosure (rule 13).
import { describe, expect, test, vi } from "vitest";
import "../src/index.js";
import {
  errorResponse,
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  mount,
  never,
  openReady,
  query,
  send,
  shadow,
  sseResponse,
  stubFetch,
  waitForState,
} from "./helpers.js";

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function answer(conversationId: string): string[] {
  return [
    ": open\n\n",
    frame("delta", { text: "Answer." }),
    frame("message", { text: "Answer.", mode: "streamed", validation: "not_required" }),
    frame("done", { turnId: "t_b3JpZ2luYWxUdXJuSWQwMQ", conversationId, status: "ok" }),
  ];
}

const CONVERSATION = "c_Q2k1bWdQbUZ0dTlXcmNKZg";

describe("open({ draft })", () => {
  test("fills the input with the caret at the end and sends nothing until Send or Enter", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => never() });
    const { el, events } = mount();
    await waitForState(el, "idle");
    el.open({ scope: "project:billing-engine", draft: "What was the hardest technical problem?" });
    await vi.waitFor(() => expect(fetch.to("/v1/sessions")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const input = query<HTMLTextAreaElement>(el, "textarea");
    expect(input.value).toBe("What was the hardest technical problem?");
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(shadow(el).activeElement).toBe(input);
    expect(fetch.to("/v1/chat")).toEqual([]);
    expect(events.filter((event) => event.type === "askfolio:open").map((e) => e.detail)).toEqual([
      { scope: "project:billing-engine", view: "chat", hasDraft: true },
    ]);
    expect(events.filter((event) => event.type === "askfolio:message")).toEqual([]);
    // Opening again with the same draft still sends nothing.
    el.open({ draft: "Another draft" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetch.to("/v1/chat")).toEqual([]);
    expect(input.value).toBe("Another draft");
    // Enter sends it.
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(1));
    expect(fetch.to("/v1/chat")[0]?.body).toEqual({ scope: "all", message: "Another draft" });
  });

  test("a draft is truncated to the message limit, in code points", async () => {
    installTurnstile();
    stubFetch({
      sessions: () =>
        jsonResponse(201, {
          token: "af1.x.y",
          expiresAt: "2026-10-20T17:20:00Z",
          limits: {
            messagesPerSession: 120,
            jobOffersPerSession: 5,
            maxMessageChars: 5,
            maxTurnsPerConversation: 40,
            jobOfferMaxPdfBytes: 5242880,
            jobOfferMaxPdfPages: 20,
            jobOfferMaxTextChars: 30000,
            jobOfferMinTextChars: 200,
          },
        }),
    });
    const { el } = mount();
    await waitForState(el, "idle");
    // Before the session: the shared default of 4000 characters (S42).
    el.open({ draft: "y".repeat(4100) });
    expect(query<HTMLTextAreaElement>(el, "textarea").value).toHaveLength(4000);
    await vi.waitFor(() => expect(query(el, ".send").textContent).toBe("Send"));
    el.open({ draft: "😀😀😀😀😀😀😀" });
    expect(query<HTMLTextAreaElement>(el, "textarea").value).toBe("😀😀😀😀😀");
  });

  test("Shift+Enter does not send", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => never() });
    const { el } = mount();
    await openReady(el);
    const input = query<HTMLTextAreaElement>(el, "textarea");
    input.value = "Line one";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetch.to("/v1/chat")).toEqual([]);
  });
});

describe("an empty conversation", () => {
  test.each([
    [
      "profile",
      "en",
      "Hi! Ask me about the background, skills and experience of the author of this portfolio.",
    ],
    [
      "profile",
      "fr",
      "Bonjour ! Posez-moi vos questions sur le parcours, les compétences et l'expérience de l'auteur de ce portfolio.",
    ],
    [
      "project:askfolio",
      "en",
      "Hi! Ask me anything about the project askfolio: goals, architecture, choices.",
    ],
    [
      "project:askfolio",
      "fr",
      "Bonjour ! Posez-moi vos questions sur le projet askfolio : objectifs, architecture, choix techniques.",
    ],
    ["all", "en", "Hi! Ask me about the author of this portfolio and any of their projects."],
    ["all", "fr", "Bonjour ! Posez-moi vos questions sur l'auteur de ce portfolio et ses projets."],
  ])("%s, %s: the welcome text and nothing else", async (scope, lang, text) => {
    installTurnstile();
    stubFetch();
    const { el } = mount({ scope, lang });
    await openReady(el);
    const log = query(el, ".log");
    expect(log.textContent).toBe(text);
    expect(query(el, ".welcome").children).toHaveLength(1);
    expect(log.querySelector("button")).toBeNull();
  });
});

describe("open({ scope })", () => {
  test("a different scope starts a new conversation with the scopeChanged divider", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => sseResponse(answer(CONVERSATION)) });
    const { el, events } = mount();
    await openReady(el, { scope: "project:askfolio" });
    expect(query(el, ".scope").textContent).toBe("Topic: project askfolio");
    expect(query(el, ".welcome p").textContent).toBe(
      "Hi! Ask me anything about the project askfolio: goals, architecture, choices.",
    );
    await send(el, "One");
    await waitForState(el, "idle");
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "askfolio:message")).toHaveLength(2),
    );
    await send(el, "Two");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(2));
    await waitForState(el, "idle");
    el.open({ scope: "profile" });
    expect(query(el, ".divider").textContent).toBe("New conversation. Topic: profile");
    expect(query(el, ".scope").textContent).toBe("Topic: profile");
    await send(el, "Three");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(3));
    expect(fetch.to("/v1/chat").map((call) => call.body)).toEqual([
      { scope: "project:askfolio", message: "One" },
      { scope: "project:askfolio", message: "Two", conversationId: CONVERSATION },
      { scope: "profile", message: "Three" },
    ]);
    // The panel was already open: no second askfolio:open.
    expect(events.filter((event) => event.type === "askfolio:open")).toHaveLength(1);
  });

  test("the scope attribute changes the default for the next open()", async () => {
    installTurnstile();
    stubFetch();
    const { el, events } = mount();
    await waitForState(el, "idle");
    el.setAttribute("scope", "profile");
    el.open();
    expect(events.find((event) => event.type === "askfolio:open")?.detail).toEqual({
      scope: "profile",
      view: "chat",
      hasDraft: false,
    });
  });
});

describe("events and views", () => {
  test("open, close and the launcher keep aria-expanded in sync", async () => {
    installTurnstile();
    stubFetch();
    const { el, events } = mount();
    await waitForState(el, "idle");
    const launcher = query<HTMLButtonElement>(el, ".launcher");
    expect(launcher.getAttribute("aria-label")).toBe("Ask the AI assistant");
    expect(launcher.getAttribute("aria-haspopup")).toBe("dialog");
    launcher.click();
    await vi.waitFor(() => expect(query(el, ".panel").hidden).toBe(false));
    expect(launcher.getAttribute("aria-expanded")).toBe("true");
    query<HTMLButtonElement>(el, 'header button[aria-label="Close"]').click();
    expect(query(el, ".panel").hidden).toBe(true);
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    el.close();
    expect(events.map((event) => event.type)).toEqual([
      "askfolio:statechange",
      "askfolio:open",
      "askfolio:close",
    ]);
    for (const event of events) expect(event.detail).toBeTypeOf("object");
  });

  test("events bubble and are composed", async () => {
    stubFetch();
    const seen: Event[] = [];
    document.addEventListener("askfolio:statechange", (event) => seen.push(event));
    const { el } = mount();
    await waitForState(el, "idle");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bubbles).toBe(true);
    expect(seen[0]?.composed).toBe(true);
  });

  test('view: "job-offer" opens the job-offer form, with the disclosure; Back returns to the chat', async () => {
    installTurnstile();
    stubFetch();
    const { el, events } = mount();
    await waitForState(el, "idle");
    el.open({ view: "job-offer" });
    await vi.waitFor(() => expect(shadow(el).querySelector(".offer")).not.toBeNull());
    expect(query(el, ".offer").hidden).toBe(false);
    expect(query(el, ".body").hidden).toBe(true);
    expect(query(el, ".offer h3").textContent).toBe("Job offer analysis");
    expect(query(el, ".disclosure").textContent).toBe(
      "AI assistant. Answers may contain mistakes.",
    );
    expect(events.find((event) => event.type === "askfolio:open")?.detail).toEqual({
      scope: "all",
      view: "job-offer",
      hasDraft: false,
    });
    query<HTMLButtonElement>(el, ".offer > button").click();
    expect(query(el, ".body").hidden).toBe(false);
    expect(query(el, ".offer").hidden).toBe(true);
  });

  test("in unavailable, the panel opens on its notice", async () => {
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }) });
    const { el } = mount();
    await vi.waitFor(() => expect(shadow(el).querySelector(".launcher")).not.toBeNull());
    el.open();
    await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
    expect(query(el, ".notice p").textContent).toBe("The assistant is currently unavailable.");
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(true);
  });
});

describe("AI disclosure (rule 13) and privacy notice", () => {
  test("the disclosure is under the title in every state, and no attribute or option removes it", async () => {
    installTurnstile();
    let mode: "ok" | "limited" | "error" = "ok";
    stubFetch({
      chat: () =>
        mode === "limited"
          ? errorResponse(429, "rate_limited", { "Retry-After": "3600" })
          : errorResponse(500, "internal_error"),
    });
    const { el } = mount({
      "no-launcher": "",
      "hide-when-unavailable": "",
      "contact-url": "mailto:a@b.test",
      "privacy-url": "/privacy",
    });
    await openReady(el);
    const check = (): void => {
      const disclosure = query(el, "header .titles .disclosure");
      expect(disclosure.textContent).toBe("AI assistant. Answers may contain mistakes.");
      expect(disclosure.hidden).toBe(false);
      expect(disclosure.closest("[hidden]")).toBeNull();
    };
    check();
    mode = "error";
    await send(el, "Hello?");
    await waitForState(el, "error");
    check();
    query<HTMLButtonElement>(el, ".notice button").click();
    mode = "limited";
    await send(el, "Hello?");
    await waitForState(el, "limited");
    check();
    el.open({ view: "job-offer" });
    check();
    // Nothing in the shadow root is exposed to host CSS through `part` or a slot but Turnstile's.
    expect(shadow(el).querySelector("[part]")).toBeNull();
    expect([...shadow(el).querySelectorAll("slot")].map((slot) => slot.name)).toEqual([
      "turnstile",
    ]);
  });

  test("privacy.notice with privacy.link above the input in an empty conversation", async () => {
    installTurnstile();
    stubFetch({ chat: () => never() });
    const { el } = mount({ "privacy-url": "/privacy", lang: "fr" });
    await openReady(el);
    const privacy = query(el, ".privacy");
    expect(privacy.hidden).toBe(false);
    expect(privacy.textContent).toBe(
      "Les questions sont journalisées anonymement pour améliorer l'assistant. Ne partagez pas d'informations sensibles. Confidentialité",
    );
    expect(query<HTMLAnchorElement>(el, ".privacy a").href).toBe(
      new URL("/privacy", document.baseURI).href,
    );
    await send(el, "Bonjour");
    await vi.waitFor(() => expect(privacy.hidden).toBe(true));
  });

  test("a javascript: privacy-url or contact-url is ignored", async () => {
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }) });
    const { el } = mount({ "privacy-url": "javascript:alert(1)", "contact-url": "javascript:x" });
    await vi.waitFor(() => expect(shadow(el).querySelector(".launcher")).not.toBeNull());
    el.open();
    await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
    expect(query(el, ".privacy a").hidden).toBe(true);
    expect(shadow(el).querySelector(".notice a")).toBeNull();
    for (const node of shadow(el).querySelectorAll("[href]")) {
      expect(node.getAttribute("href")).not.toContain("javascript:");
    }
  });
});
