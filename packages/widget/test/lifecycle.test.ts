// Rule 1: the health-driven lifecycle (docs/08-widget.md §2, §5). Every
// failure of health degrades to the documented state, never throws into the page, and never
// loops requests: each test counts the requests.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AskfolioChat, defineAskfolioChat } from "../src/index.js";
import {
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  localHour,
  mount,
  never,
  noticeText,
  query,
  SERVICE_URL,
  settle,
  shadow,
  states,
  stubFetch,
  waitForState,
} from "./helpers.js";

const pageErrors: unknown[] = [];
const onError = (event: ErrorEvent): void => {
  pageErrors.push(event.error);
};
const onRejection = (event: PromiseRejectionEvent): void => {
  pageErrors.push(event.reason);
};

beforeEach(() => {
  pageErrors.length = 0;
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
});

afterEach(() => {
  window.removeEventListener("error", onError);
  window.removeEventListener("unhandledrejection", onRejection);
  expect(pageErrors).toEqual([]);
  vi.useRealTimers();
});

describe("health at connect", () => {
  const failures: [string, () => Response | Promise<Response>][] = [
    ["a network failure", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a non-200 status", () => jsonResponse(500, HEALTH_OK)],
    ["a 404", () => jsonResponse(404, { error: { code: "not_found", message: "x" } })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body of the wrong shape", () => jsonResponse(200, { ok: true })],
    ["a missing site key", () => jsonResponse(200, { ...HEALTH_OK, turnstileSiteKey: "" })],
    ["snapshot: null", () => jsonResponse(200, { ...HEALTH_OK, snapshot: null })],
  ];

  for (const [name, health] of failures) {
    test(`${name} yields unavailable, a muted launcher and one request`, async () => {
      const fetch = stubFetch({ health });
      const { el, events } = mount({ "contact-url": "https://jane.test/contact" });
      await vi.waitFor(() => expect(shadow(el).querySelector(".launcher")).not.toBeNull());
      await settle(5);
      expect(el.state).toBe("unavailable");
      expect(states(events)).toEqual([]);
      expect(query(el, ".launcher").classList.contains("muted")).toBe(true);
      expect(fetch.calls.map((call) => call.path)).toEqual(["/v1/health"]);
      expect(fetch.calls[0]?.url).toBe(`${SERVICE_URL}/v1/health`);
    });
  }

  test("a timeout of 5 s yields unavailable; nothing is visible before", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = stubFetch({
      health: (call) => {
        signal = call.signal;
        return never();
      },
    });
    const { el } = mount();
    await vi.advanceTimersByTimeAsync(4900);
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(el.state).toBe("unavailable");
    await vi.advanceTimersByTimeAsync(200);
    expect(signal?.aborted).toBe(true);
    expect(shadow(el).querySelector(".launcher")).not.toBeNull();
    expect(el.state).toBe("unavailable");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch.calls).toHaveLength(1);
  });

  test('budget: "exhausted" yields budget-exhausted', async () => {
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }) });
    const { el, events } = mount();
    await waitForState(el, "budget-exhausted");
    expect(states(events)).toEqual(["budget-exhausted"]);
    expect(query(el, ".launcher").classList.contains("muted")).toBe(true);
  });

  test('state: "degraded" with a snapshot and budget "ok" yields idle', async () => {
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, state: "degraded" }) });
    const { el, events } = mount();
    await waitForState(el, "idle");
    expect(events).toEqual([
      { type: "askfolio:statechange", detail: { state: "idle", previous: "unavailable" } },
    ]);
    expect(query(el, ".launcher").classList.contains("muted")).toBe(false);
  });

  test("panel DOM is created on first open only; health is the only request at load", async () => {
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    await settle(5);
    expect(shadow(el).querySelector(".panel")).toBeNull();
    expect(shadow(el).querySelector(".launcher")).not.toBeNull();
    expect(fetch.calls.map((call) => call.path)).toEqual(["/v1/health"]);
    expect(document.head.querySelector("script")).toBeNull();
  });

  for (const [name, body] of [
    ["unavailable", { ...HEALTH_OK, snapshot: null }],
    ["budget-exhausted", { ...HEALTH_OK, budget: "exhausted" }],
  ] as const) {
    test(`hide-when-unavailable renders nothing when ${name} at load, and open() stays a no-op`, async () => {
      const fetch = stubFetch({ health: () => jsonResponse(200, body) });
      const { el, events } = mount({ "hide-when-unavailable": "" });
      await vi.waitFor(() => expect(fetch.calls).toHaveLength(1));
      await settle(5);
      el.open();
      await settle(5);
      expect(shadow(el).childNodes).toHaveLength(0);
      // The state is still reported for the host's own buttons.
      expect(el.state).toBe(name);
      expect(events.filter((event) => event.type === "askfolio:open")).toEqual([]);
      expect(fetch.calls).toHaveLength(1);
    });
  }

  test("hide-when-unavailable shows the launcher when the service is available", async () => {
    stubFetch();
    const { el } = mount({ "hide-when-unavailable": "" });
    await waitForState(el, "idle");
    expect(shadow(el).querySelector(".launcher")).not.toBeNull();
  });

  test("no-launcher renders no floating button; open() still shows the panel", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount({ "no-launcher": "" });
    await waitForState(el, "idle");
    expect(shadow(el).querySelector(".launcher")).toBeNull();
    el.open();
    expect(query(el, ".panel").hidden).toBe(false);
  });
});

describe("attributes", () => {
  test("a missing service-url renders nothing, logs one console error and makes no request", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetch = stubFetch();
    const { el } = mount({ "service-url": null });
    await settle(5);
    el.open();
    await settle(5);
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(fetch.calls).toEqual([]);
    expect(el.state).toBe("unavailable");
  });

  for (const value of ["not a url", "ftp://askfolio.test", "https://user:pw@askfolio.test", ""]) {
    test(`service-url "${value}" is refused like a missing one`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const fetch = stubFetch();
      mount({ "service-url": value });
      await settle(5);
      expect(error).toHaveBeenCalledTimes(1);
      expect(fetch.calls).toEqual([]);
    });
  }

  test("observed attribute changes without service-url log once per element", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetch = stubFetch();
    const { el } = mount({ "service-url": null });
    el.setAttribute("lang", "fr");
    el.setAttribute("scope", "profile");
    el.setAttribute("contact-url", "mailto:jane@example.com");
    el.setAttribute("privacy-url", "/privacy");
    el.setAttribute("no-launcher", "");
    el.setAttribute("hide-when-unavailable", "");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "<askfolio-chat> missing or invalid service-url attribute: the widget is not rendered",
    );
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(fetch.calls).toEqual([]);

    mount({ "service-url": null });
    expect(error).toHaveBeenCalledTimes(2);
  });

  test("removing service-url destroys the controller; restoring it starts one controller", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Keep the challenge pending so removal has an actual widget and child to clean up.
    const turnstile = installTurnstile({ fail: false, pending: true });
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(turnstile.renders).toHaveLength(1));
    expect(el.querySelectorAll('[slot="turnstile"]')).toHaveLength(1);

    el.removeAttribute("service-url");
    expect(el.isConnected).toBe(true);
    expect(turnstile.removes).toEqual(["widget-1"]);
    expect(el.querySelector('[slot="turnstile"]')).toBeNull();
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(el.state).toBe("unavailable");
    expect(error).toHaveBeenCalledTimes(1);
    el.open();
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(fetch.calls.map((call) => [call.method, call.path])).toEqual([["GET", "/v1/health"]]);

    el.setAttribute("service-url", SERVICE_URL);
    await waitForState(el, "idle");
    expect(fetch.calls.map((call) => [call.method, call.path])).toEqual([
      ["GET", "/v1/health"],
      ["GET", "/v1/health"],
    ]);
    el.open();
    await vi.waitFor(() => expect(turnstile.renders).toHaveLength(2));
    expect(el.querySelectorAll('[slot="turnstile"]')).toHaveLength(1);
  });

  test("a valid service-url resets the error guard before a later removal", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetch = stubFetch();
    const { el } = mount({ "service-url": null });
    expect(error).toHaveBeenCalledTimes(1);

    el.setAttribute("service-url", SERVICE_URL);
    await waitForState(el, "idle");
    el.removeAttribute("service-url");
    expect(error).toHaveBeenCalledTimes(2);
    el.setAttribute("lang", "fr");
    el.setAttribute("scope", "profile");
    expect(error).toHaveBeenCalledTimes(2);
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(el.querySelector('[slot="turnstile"]')).toBeNull();
    expect(fetch.calls).toHaveLength(1);
  });

  test("a trailing slash of service-url is removed", async () => {
    const fetch = stubFetch();
    mount({ "service-url": `${SERVICE_URL}///` });
    await vi.waitFor(() => expect(fetch.calls).toHaveLength(1));
    expect(fetch.calls[0]?.url).toBe(`${SERVICE_URL}/v1/health`);
  });

  test("an invalid scope falls back to all with a console warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installTurnstile();
    stubFetch();
    const { el, events } = mount({ scope: "project:Not Valid" });
    await waitForState(el, "idle");
    el.open();
    expect(warn).toHaveBeenCalledTimes(1);
    // Once per invalid value, wherever it comes from.
    el.setAttribute("lang", "en");
    el.open({ scope: "nope" });
    el.open({ scope: "nope" });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(events.find((event) => event.type === "askfolio:open")?.detail).toEqual({
      scope: "all",
      view: "chat",
      hasDraft: false,
    });
  });

  test("lang defaults to fr when the document language starts with fr, else en", async () => {
    installTurnstile();
    stubFetch();
    document.documentElement.lang = "fr-CA";
    try {
      const { el } = mount();
      await waitForState(el, "idle");
      el.open();
      expect(query(el, "h2").textContent).toBe("Assistant du portfolio");
      el.setAttribute("lang", "en");
      expect(query(el, "h2").textContent).toBe("Portfolio assistant");
      expect(query(el, ".disclosure").textContent).toBe(
        "AI assistant. Answers may contain mistakes.",
      );
    } finally {
      document.documentElement.lang = "";
    }
    const { el: english } = mount();
    await waitForState(english, "idle");
    english.open();
    expect(query(english, "h2").textContent).toBe("Portfolio assistant");
  });

  test("a service-url change resets the element: new health check, session discarded", async () => {
    installTurnstile();
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(fetch.to("/v1/sessions")).toHaveLength(1));
    el.setAttribute("service-url", "https://other.test");
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
    expect(fetch.calls.at(-1)?.url).toBe("https://other.test/v1/health");
    await waitForState(el, "idle");
    expect(shadow(el).querySelector(".panel")).toBeNull();
  });

  test("the state property is read-only and assigning to it does not throw", async () => {
    stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    (el as unknown as { state: string }).state = "error";
    expect(el.state).toBe("idle");
  });

  test("the element is defined once; defining the module again is harmless", async () => {
    expect(customElements.get("askfolio-chat")).toBe(AskfolioChat);
    expect(() => defineAskfolioChat()).not.toThrow();
    expect(customElements.get("askfolio-chat")).toBe(AskfolioChat);
  });
});

describe("re-check on open", () => {
  test("health is called again when the last result was not ok, before showing the panel", async () => {
    installTurnstile();
    let available = false;
    const fetch = stubFetch({
      health: () => jsonResponse(200, available ? HEALTH_OK : { ...HEALTH_OK, snapshot: null }),
    });
    const { el, events } = mount({ "contact-url": "mailto:jane@example.com" });
    await vi.waitFor(() => expect(shadow(el).querySelector(".launcher")).not.toBeNull());
    el.open();
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
    await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
    expect(el.state).toBe("unavailable");
    expect(noticeText(el)).toBe("The assistant is currently unavailable.");
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(true);
    expect(query<HTMLAnchorElement>(el, ".notice a").textContent).toBe("Get in touch");
    // No session is attempted while unavailable.
    expect(fetch.to("/v1/sessions")).toEqual([]);
    el.close();
    available = true;
    el.open();
    await waitForState(el, "idle");
    expect(fetch.to("/v1/health")).toHaveLength(3);
    expect(states(events)).toEqual(["idle"]);
  });

  test("an ok result is reused for 5 minutes, then checked again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    installTurnstile();
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    el.close();
    el.open();
    el.close();
    expect(fetch.to("/v1/health")).toHaveLength(1);
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    el.open();
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
  });

  test("budget-exhausted is checked again on the first open after 00:00 UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-20T22:00:00Z"));
    const fetch = stubFetch({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
    });
    const { el } = mount();
    await waitForState(el, "budget-exhausted");
    el.open();
    await settle(5);
    expect(fetch.to("/v1/health")).toHaveLength(1);
    // The hour of the next 00:00 UTC, in the visitor's own time (D9).
    expect(noticeText(el)).toBe(
      `The assistant has reached its daily limit and will be back at ${localHour(Date.UTC(2026, 9, 21))}.`,
    );
    vi.setSystemTime(new Date("2026-10-21T00:00:01Z"));
    el.close();
    el.open();
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
  });
});

describe("disconnect", () => {
  test("removed while a challenge is pending: removes the Turnstile widget and the light-DOM container, and no session or chat request was made", async () => {
    const turnstile = installTurnstile();
    const fetch = stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    // A challenge that never answers keeps the widget rendered.
    turnstile.api.render = (container, options) => {
      turnstile.renders.push({ container, parent: container.parentNode, options });
      return "widget-pending";
    };
    el.open();
    await vi.waitFor(() => expect(turnstile.renders).toHaveLength(1));
    expect(el.querySelector('[slot="turnstile"]')).not.toBeNull();
    el.remove();
    expect(turnstile.removes).toEqual(["widget-pending"]);
    expect(el.querySelector('[slot="turnstile"]')).toBeNull();
    expect(shadow(el).childNodes).toHaveLength(0);
    expect(fetch.calls.map((call) => call.path)).toEqual(["/v1/health"]);
  });

  test("aborts a turn in flight; reconnecting starts over with a new health check", async () => {
    installTurnstile();
    let chatSignal: AbortSignal | undefined;
    const fetch = stubFetch({
      chat: (call) => {
        chatSignal = call.signal;
        return never();
      },
    });
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(query(el, ".send").textContent).toBe("Send"));
    const input = query<HTMLTextAreaElement>(el, "textarea");
    input.value = "Hello?";
    input.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(false));
    query<HTMLButtonElement>(el, ".send").click();
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(1));
    el.remove();
    expect(chatSignal?.aborted).toBe(true);
    document.body.append(el);
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
    await waitForState(el, "idle");
    expect(fetch.to("/v1/chat")).toHaveLength(1);
  });
});
