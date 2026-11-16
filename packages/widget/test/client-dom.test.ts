// The headless client in a page (task 44, happy-dom): Turnstile rendered into a container the page
// gives (a child element the client adds and removes, the container itself untouched), a container
// given as a function, the script's failures, `destroy()` while the script loads (task 45's fix,
// through the client), and `sessionStorage` used by default. Turnstile is the fake global of
// helpers.ts; the service is the fake `fetch` of client-helpers.ts.
import { afterEach, describe, expect, test, vi } from "vitest";
import { AskfolioClient, type TurnstileOptions } from "../src/client.js";
import { fakeService, STORAGE_KEY } from "./client-helpers.js";
import { installTurnstile, SERVICE_URL, TEST_SITE_KEY } from "./helpers.js";

/** Captures the scripts added to `document.head` instead of adding them. */
function captureScripts(): HTMLScriptElement[] {
  const appended: HTMLScriptElement[] = [];
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    appended.push(...(nodes as HTMLScriptElement[]));
  });
  return appended;
}

function container(): HTMLElement {
  const element = document.createElement("div");
  element.id = "turnstile";
  element.className = "page-owned";
  document.body.append(element);
  return element;
}

function client(turnstile: TurnstileOptions, routes = {}) {
  const service = fakeService(routes);
  const instance = new AskfolioClient({
    serviceUrl: SERVICE_URL,
    turnstile,
    storage: "memory",
    fetch: service.fetch,
  });
  return { client: instance, service };
}

afterEach(() => {
  vi.restoreAllMocks();
  try {
    sessionStorage.clear();
  } catch {
    // No storage in this environment.
  }
});

describe("Turnstile in a container", () => {
  test("renders in a child of the container with the action; the child goes once the session exists", async () => {
    const turnstile = installTurnstile();
    const element = container();
    const { client: instance, service } = client({
      container: element,
      size: "flexible",
      appearance: "interaction-only",
    });
    expect(element.children).toHaveLength(0);
    const result = await instance.connect();
    expect(result.ok).toBe(true);
    const render = turnstile.renders[0];
    expect(render?.parent).toBe(element);
    expect(render?.options).toMatchObject({
      sitekey: TEST_SITE_KEY,
      action: "askfolio_session",
      size: "flexible",
      appearance: "interaction-only",
    });
    expect(render?.options).not.toHaveProperty("theme");
    expect(service.to("/v1/sessions")[0]?.body).toEqual({
      turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
    });
    // The child is removed; the container is left as the page made it.
    expect(element.children).toHaveLength(0);
    expect(element.isConnected).toBe(true);
    expect(element.id).toBe("turnstile");
    expect(element.className).toBe("page-owned");
    expect(turnstile.removes).toEqual(["widget-1"]);
  });

  test("a container function is called when needed; one returning null gives turnstile/container", async () => {
    installTurnstile();
    let element: HTMLElement | null = null;
    const lookup = vi.fn(() => element);
    const { client: instance } = client({ container: lookup });
    expect(lookup).not.toHaveBeenCalled();
    expect(await instance.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "container" },
    });
    element = container();
    expect((await instance.connect()).ok).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  test("a failed challenge leaves its child for Cloudflare's message; the next connect resets it", async () => {
    const turnstile = installTurnstile({ fail: true });
    const element = container();
    const { client: instance } = client({ container: element });
    expect(await instance.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "challenge" },
    });
    expect(element.children).toHaveLength(1);
    turnstile.behaviour.fail = false;
    expect((await instance.connect()).ok).toBe(true);
    expect(turnstile.renders).toHaveLength(1);
    expect(turnstile.resets).toEqual(["widget-1"]);
    expect(element.children).toHaveLength(0);
  });

  test("a script that fails to load gives turnstile/script; nothing is loaded before a session is needed", async () => {
    const appended = captureScripts();
    const element = container();
    const { client: instance } = client({ container: element });
    await instance.health();
    expect(appended).toHaveLength(0);
    const pending = instance.connect();
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    expect(appended[0]?.src).toContain("challenges.cloudflare.com/turnstile/v0/api.js");
    appended[0]?.dispatchEvent(new Event("error"));
    expect(await pending).toEqual({ ok: false, error: { kind: "turnstile", reason: "script" } });
  });

  test("destroy() while the script loads: aborted, and no challenge renders afterwards", async () => {
    const appended = captureScripts();
    const element = container();
    const { client: instance, service } = client({ container: element });
    const pending = instance.connect();
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    instance.destroy();
    const turnstile = installTurnstile();
    appended[0]?.dispatchEvent(new Event("load"));
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(turnstile.renders).toEqual([]);
    expect(element.children).toHaveLength(0);
    expect(service.to("/v1/sessions")).toEqual([]);
  });

  test("forget() removes a challenge on screen", async () => {
    // A challenge waiting for the visitor: it never answers.
    const render = vi.fn(() => "widget-1");
    const remove = vi.fn();
    vi.stubGlobal("turnstile", { render, reset: () => undefined, remove });
    const element = container();
    const { client: instance } = client({ container: element });
    const pending = instance.connect();
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
    expect(element.children).toHaveLength(1);
    instance.forget();
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(remove).toHaveBeenCalledWith("widget-1");
    expect(element.children).toHaveLength(0);
  });

  test("after forget() during a challenge, the next connect() renders a new one at once and succeeds", async () => {
    // The first challenge waits for the visitor and never answers; the second answers.
    const render = vi.fn(
      (_container: HTMLElement, options: { callback: (token: string) => void }) => {
        if (render.mock.calls.length > 1) queueMicrotask(() => options.callback("token-2"));
        return `widget-${render.mock.calls.length}`;
      },
    );
    const remove = vi.fn();
    vi.stubGlobal("turnstile", { render, reset: () => undefined, remove });
    const element = container();
    const { client: instance, service } = client({ container: element });
    const pending = instance.connect();
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
    instance.forget();
    const next = instance.connect();
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    expect((await next).ok).toBe(true);
    expect(render).toHaveBeenCalledTimes(2);
    expect(service.to("/v1/sessions").map((call) => call.body)).toEqual([
      { turnstileToken: "token-2" },
    ]);
    expect(remove.mock.calls).toEqual([["widget-1"], ["widget-2"]]);
    expect(element.children).toHaveLength(0);
    expect(instance.session).not.toBeNull();
  });
});

describe("sessionStorage in a page", () => {
  test("the default storage is the page's sessionStorage, read lazily", async () => {
    installTurnstile();
    const element = container();
    const service = fakeService();
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const instance = new AskfolioClient({
      serviceUrl: SERVICE_URL,
      turnstile: { container: element },
      fetch: service.fetch,
    });
    expect(getItem).not.toHaveBeenCalled();
    expect((await instance.connect()).ok).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null")).toMatchObject({
      v: 1,
      conversation: null,
    });
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");

    const next = new AskfolioClient({
      serviceUrl: SERVICE_URL,
      turnstile: { container: element },
      fetch: service.fetch,
    });
    expect(next.session).toEqual(instance.session);
  });
});
