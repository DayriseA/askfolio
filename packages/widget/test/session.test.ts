// Turnstile and the session (docs/08-widget.md §5, §6; docs/03-api-contract.md §4): the script is
// loaded on first open only, the challenge renders into a light-DOM slot child, `session.pending`
// and `session.failed` with its retry; acceptance criterion 7, the token is never stored.
import { describe, expect, test, vi } from "vitest";
import "../src/index.js";
import { TURNSTILE_SCRIPT_URL } from "../src/turnstile.js";
import {
  errorResponse,
  installTurnstile,
  mount,
  never,
  openReady,
  query,
  SESSION_TOKEN,
  send,
  shadow,
  sseResponse,
  stubFetch,
  TEST_SITE_KEY,
  TEST_TURNSTILE_TOKEN,
  waitForState,
} from "./helpers.js";

describe("Turnstile", () => {
  test("the script is added on first open only, with the documented URL", async () => {
    const fetch = stubFetch();
    const appended: Node[] = [];
    const append = vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      appended.push(...(nodes as Node[]));
    });
    const { el } = mount();
    await waitForState(el, "idle");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(appended).toEqual([]);
    el.open();
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    const script = appended[0] as HTMLScriptElement;
    expect(script.tagName).toBe("SCRIPT");
    expect(script.src).toBe(TURNSTILE_SCRIPT_URL);
    expect(TURNSTILE_SCRIPT_URL).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
    expect(query(el, ".send").textContent).toBe("Checking that you are human…");
    // The script loads: the challenge renders and the session is created.
    const turnstile = installTurnstile();
    script.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(fetch.to("/v1/sessions")).toHaveLength(1));
    expect(turnstile.renders).toHaveLength(1);
    // Opening again does not add a second script.
    el.close();
    el.open();
    expect(appended).toHaveLength(1);
    append.mockRestore();
  });

  test("a script that fails to load shows session.failed; Retry adds a new script", async () => {
    stubFetch();
    const appended: HTMLScriptElement[] = [];
    vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      appended.push(...(nodes as HTMLScriptElement[]));
    });
    const { el, events } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    appended[0]?.dispatchEvent(new Event("error"));
    await vi.waitFor(() => expect(query(el, ".challenge > div").hidden).toBe(false));
    expect(query(el, ".challenge p").textContent).toBe("The human check failed. Please try again.");
    expect(events.filter((event) => event.type === "askfolio:error").map((e) => e.detail)).toEqual([
      { code: "turnstile_failed" },
    ]);
    query<HTMLButtonElement>(el, ".challenge button").click();
    await vi.waitFor(() => expect(appended).toHaveLength(2));
    // Settles the second load, which the next tests must not share.
    appended[1]?.dispatchEvent(new Event("error"));
    await vi.waitFor(() => expect(query(el, ".challenge > div").hidden).toBe(false));
  });

  test("a script that neither loads nor fails times out into session.failed", async () => {
    const fetch = stubFetch();
    const appended: HTMLScriptElement[] = [];
    vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      appended.push(...(nodes as HTMLScriptElement[]));
    });
    const { el } = mount();
    await waitForState(el, "idle");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      el.open();
      await vi.waitFor(() => expect(appended).toHaveLength(1));
      expect(query(el, ".send").textContent).toBe("Checking that you are human…");
      await vi.advanceTimersByTimeAsync(9_900);
      expect(query(el, ".challenge > div").hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(query(el, ".challenge > div").hidden).toBe(false);
      expect(query(el, ".send").textContent).toBe("Send");
      expect(appended[0]?.isConnected).toBe(false);
      expect(fetch.to("/v1/sessions")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("render options, the light-DOM container and its slot; remove() once the session exists", async () => {
    const turnstile = installTurnstile();
    const fetch = stubFetch();
    const { el } = mount();
    await openReady(el);
    expect(turnstile.renders).toHaveLength(1);
    const { container, parent, options } = turnstile.renders[0] ?? {
      container: null,
      parent: null,
      options: null,
    };
    expect(parent).toBe(el);
    expect(container?.getAttribute("slot")).toBe("turnstile");
    expect(shadow(el).querySelector('slot[name="turnstile"]')).not.toBeNull();
    expect(options).toMatchObject({
      sitekey: TEST_SITE_KEY,
      action: "askfolio_session",
      theme: "auto",
    });
    expect(Object.keys(options ?? {}).sort()).toEqual(
      ["action", "callback", "error-callback", "sitekey", "theme"].sort(),
    );
    expect(fetch.to("/v1/sessions").map((call) => call.body)).toEqual([
      { turnstileToken: TEST_TURNSTILE_TOKEN },
    ]);
    expect(turnstile.removes).toEqual(["widget-1"]);
    expect(el.querySelector('[slot="turnstile"]')).toBeNull();
  });

  test("turnstile_failed shows session.failed; Retry resets the challenge and creates the session", async () => {
    const turnstile = installTurnstile();
    const fetch = stubFetch({
      sessions: (_call, index) =>
        index === 0
          ? errorResponse(403, "turnstile_failed")
          : new Response(
              JSON.stringify({
                token: SESSION_TOKEN,
                expiresAt: "2026-10-20T17:20:00Z",
                limits: {
                  messagesPerSession: 120,
                  jobOffersPerSession: 5,
                  maxMessageChars: 4000,
                  maxTurnsPerConversation: 40,
                  jobOfferMaxPdfBytes: 5242880,
                  jobOfferMaxPdfPages: 20,
                  jobOfferMaxTextChars: 30000,
                  jobOfferMinTextChars: 200,
                },
              }),
              { status: 201 },
            ),
    });
    const { el, events } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(query(el, ".challenge > div").hidden).toBe(false));
    expect(events.filter((event) => event.type === "askfolio:error").map((e) => e.detail)).toEqual([
      { code: "turnstile_failed", httpStatus: 403 },
    ]);
    expect(el.state).toBe("idle");
    // Send stays usable: pressing it would run the challenge again.
    const input = query<HTMLTextAreaElement>(el, "textarea");
    input.value = "Hello";
    input.dispatchEvent(new Event("input"));
    expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(false);
    // Turnstile refreshing its token on its own triggers no request.
    turnstile.renders[0]?.options.callback("another-token");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetch.to("/v1/sessions")).toHaveLength(1);
    query<HTMLButtonElement>(el, ".challenge button").click();
    await vi.waitFor(() => expect(fetch.to("/v1/sessions")).toHaveLength(2));
    expect(turnstile.resets).toEqual(["widget-1"]);
    await vi.waitFor(() => expect(query(el, ".challenge > div").hidden).toBe(true));
    expect(turnstile.removes).toEqual(["widget-1"]);
  });

  test("a challenge error (error-callback) shows session.failed and makes no request", async () => {
    installTurnstile({ fail: true });
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(query(el, ".challenge > div").hidden).toBe(false));
    expect(fetch.to("/v1/sessions")).toEqual([]);
  });

  test("Send is disabled and shows session.pending while the session is created", async () => {
    installTurnstile();
    stubFetch({ sessions: () => never() });
    const { el } = mount({ lang: "fr" });
    await waitForState(el, "idle");
    el.open();
    const input = query<HTMLTextAreaElement>(el, "textarea");
    input.value = "Bonjour";
    input.dispatchEvent(new Event("input"));
    expect(input.disabled).toBe(false);
    expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(true);
    expect(query(el, ".send").textContent).toBe("Vérification anti-robot…");
  });

  test("a session refused with 429 enters limited; the next Send creates it again", async () => {
    installTurnstile();
    const fetch = stubFetch({
      sessions: (_call, index) =>
        index === 0
          ? errorResponse(429, "rate_limited", { "Retry-After": "1" })
          : new Response(
              JSON.stringify({
                token: SESSION_TOKEN,
                expiresAt: "2026-10-20T17:20:00Z",
                limits: {
                  messagesPerSession: 120,
                  jobOffersPerSession: 5,
                  maxMessageChars: 4000,
                  maxTurnsPerConversation: 40,
                  jobOfferMaxPdfBytes: 5242880,
                  jobOfferMaxPdfPages: 20,
                  jobOfferMaxTextChars: 30000,
                  jobOfferMinTextChars: 200,
                },
              }),
              { status: 201 },
            ),
      chat: () => sseResponse([": open\n\n"]),
    });
    const { el } = mount();
    await waitForState(el, "idle");
    // The 1 s of `Retry-After` on a fake clock: a real one races `waitFor`'s 1 s timeout.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      el.open();
      // `waitFor` advances a fake clock while it polls: the wait is checked as a whole.
      await waitForState(el, "limited");
      await vi.advanceTimersByTimeAsync(1000);
      expect(el.state).toBe("idle");
      await vi.advanceTimersByTimeAsync(50);
      expect(fetch.to("/v1/sessions")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
    await send(el, "Hello");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(1));
    expect(fetch.to("/v1/sessions")).toHaveLength(2);
  });
});

describe("the session token (acceptance criterion 7)", () => {
  test("is never in storage, cookies, attributes or URLs; it is sent as a bearer header", async () => {
    installTurnstile();
    localStorage.clear();
    sessionStorage.clear();
    const fetch = stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          'event: message\ndata: {"text":"Hi.","mode":"buffered","validation":"passed"}\n\n',
          'event: done\ndata: {"turnId":"t_b3JpZ2luYWxUdXJuSWQwMQ","status":"ok"}\n\n',
        ]),
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hello");
    await vi.waitFor(() => expect(query(el, ".assistant .content").textContent).toBe("Hi."));
    await waitForState(el, "idle");
    expect(fetch.to("/v1/chat")[0]?.headers.get("Authorization")).toBe(`Bearer ${SESSION_TOKEN}`);
    const stored = [localStorage, sessionStorage].flatMap((storage) =>
      Array.from({ length: storage.length }, (_, i) => {
        const key = storage.key(i) ?? "";
        return `${key}=${storage.getItem(key)}`;
      }),
    );
    expect(stored.join("\n")).not.toContain(SESSION_TOKEN);
    expect(document.cookie).not.toContain(SESSION_TOKEN);
    const nodes = [...document.querySelectorAll("*"), ...shadow(el).querySelectorAll("*")];
    for (const node of nodes) {
      for (const attribute of node.attributes) {
        expect(attribute.value).not.toContain(SESSION_TOKEN);
      }
    }
    expect(shadow(el).textContent).not.toContain(SESSION_TOKEN);
    for (const call of fetch.calls) expect(call.url).not.toContain(SESSION_TOKEN);
    // Nothing of the session is reachable from the element's own properties.
    expect(JSON.stringify(Object.entries(el))).not.toContain(SESSION_TOKEN);
  });
});
