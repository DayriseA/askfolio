// Turnstile and the session (docs/08-widget.md §5, §6; docs/03-api-contract.md §4): the script is
// loaded on first open only, the challenge renders into a light-DOM slot child, `session.pending`
// and `session.failed` with its retry; the token is never stored. Then `Session`, the client
// module the widget and the headless client share: it takes a token source and an optional
// fetcher, keeps `expiresAt`, and gives the headless client `snapshot`, `restore` and `onChange` to
// persist it. The response guard is the widget's: a response without a readable expiry is a
// malformed body, and no session.
import { describe, expect, test, vi } from "vitest";
import "../src/index.js";
import { DEFAULT_LIMITS, Session, type SessionSnapshot } from "../src/session.js";
import { type TokenFailure, TURNSTILE_SCRIPT_URL } from "../src/turnstile.js";
import { sessionBody } from "./client-helpers.js";
import {
  captureScripts,
  errorResponse,
  installTurnstile,
  jsonResponse,
  mount,
  never,
  openReady,
  query,
  SERVICE_URL,
  SESSION_OK,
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
    const appended = captureScripts();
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
    const appended = captureScripts();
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
          : new Response(JSON.stringify(SESSION_OK), { status: 201 }),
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
          : new Response(JSON.stringify(SESSION_OK), { status: 201 }),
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

describe("the session token", () => {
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

function tokens(outcome: string | TokenFailure = TEST_TURNSTILE_TOKEN) {
  return { token: vi.fn(async () => outcome), remove: vi.fn() };
}

function fetcherFor(response: () => Response) {
  return vi.fn((_url: unknown, _init?: RequestInit) => Promise.resolve(response()));
}

const SAVED: SessionSnapshot = {
  token: "af1.saved",
  expiresAt: "2026-11-16T23:00:00Z",
  limits: { ...SESSION_OK.limits, maxMessageChars: 1000 },
};

describe("Session", () => {
  test("create: the token source and the fetcher are used; snapshot and onChange", async () => {
    const source = tokens();
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    const signal = new AbortController().signal;
    const session = new Session(SERVICE_URL, signal, source, fetcher);
    const changes: (SessionSnapshot | null)[] = [];
    session.onChange = () => changes.push(session.snapshot());
    expect(session.expiresAt).toBeNull();
    expect(session.snapshot()).toBeNull();

    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({ ok: true });
    expect(source.token).toHaveBeenCalledWith(TEST_SITE_KEY, signal);
    expect(source.remove).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${SERVICE_URL}/v1/sessions`);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ turnstileToken: TEST_TURNSTILE_TOKEN }),
    );
    const expected = {
      token: SESSION_TOKEN,
      expiresAt: SESSION_OK.expiresAt,
      limits: SESSION_OK.limits,
    };
    expect(session.expiresAt).toBe(SESSION_OK.expiresAt);
    expect(session.snapshot()).toEqual(expected);
    expect(changes).toEqual([expected]);

    session.discard();
    expect(session.ready).toBe(false);
    expect(session.snapshot()).toBeNull();
    expect(changes).toEqual([expected, null]);
  });

  test("an unreadable expiry: a malformed body, internal_error, and no session", async () => {
    const fetcher = fetcherFor(() => jsonResponse(201, { ...SESSION_OK, expiresAt: "soon" }));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    const changes: (SessionSnapshot | null)[] = [];
    session.onChange = () => changes.push(session.snapshot());
    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({
      ok: false,
      failure: { kind: "http", status: 201, code: "internal_error", retryAfter: null },
    });
    expect(session.bearer()).toBeNull();
    expect(session.expiresAt).toBeNull();
    expect(session.snapshot()).toBeNull();
    expect(changes).toEqual([]);
  });

  test("restore: ready with the saved token, expiry and limits, without a request", () => {
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    const onChange = vi.fn();
    session.onChange = onChange;
    session.restore(SAVED);
    expect(session.ready).toBe(true);
    expect(session.bearer()).toBe("af1.saved");
    expect(session.expiresAt).toBe(SAVED.expiresAt);
    expect(session.limits).toEqual(SAVED.limits);
    expect(Object.isFrozen(session.limits)).toBe(true);
    expect(session.snapshot()).toEqual(SAVED);
    expect(fetcher).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("destroy drops the session and removes the challenge, without onChange", () => {
    const source = tokens();
    const session = new Session(SERVICE_URL, new AbortController().signal, source);
    const onChange = vi.fn();
    session.onChange = onChange;
    session.restore(SAVED);
    session.destroy();
    expect(session.ready).toBe(false);
    expect(session.snapshot()).toBeNull();
    expect(source.remove).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a Turnstile failure keeps its reason and sends nothing", async () => {
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    for (const reason of ["script", "challenge", "container"] as const) {
      const session = new Session(
        SERVICE_URL,
        new AbortController().signal,
        tokens({ reason }),
        fetcher,
      );
      expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({
        ok: false,
        failure: { kind: "turnstile", reason },
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("a refused token is an http failure; the limits stay the defaults", async () => {
    const fetcher = fetcherFor(() => errorResponse(403, "turnstile_failed"));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({
      ok: false,
      failure: { kind: "http", status: 403, code: "turnstile_failed", retryAfter: null },
    });
    expect(session.limits).toBe(DEFAULT_LIMITS);
  });

  test("concurrent Session.create calls share one token and one request", async () => {
    const tokens = { token: vi.fn(async () => TEST_TURNSTILE_TOKEN), remove: vi.fn() };
    const fetcher = vi.fn(async () => jsonResponse(201, sessionBody()));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens, fetcher);
    const watch = vi.fn();
    const a = session.create(TEST_SITE_KEY, watch);
    const b = session.create(TEST_SITE_KEY, watch);
    expect(a).toBe(b);
    expect(session.pending).toBe(true);
    expect(await Promise.all([a, b])).toEqual([{ ok: true }, { ok: true }]);
    expect(tokens.token).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(session.pending).toBe(false);
    // Once settled, a new creation makes a new request.
    await session.create(TEST_SITE_KEY, watch);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
