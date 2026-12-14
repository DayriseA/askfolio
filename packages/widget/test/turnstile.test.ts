// The Turnstile challenge as a client module: it renders into a child it adds to the
// parent it is given and removes only that child; `token` resolves to a token or to a failure
// reason. A challenge removed, or whose signal aborted, while the
// script loads never renders afterwards, in the module and through the element; a new `token()`
// after it shares the load and renders once.
import { afterEach, describe, expect, test, vi } from "vitest";
import "../src/index.js";
import { TurnstileChallenge } from "../src/turnstile.js";
import {
  captureScripts,
  installTurnstile,
  mount,
  stubFetch,
  TEST_SITE_KEY,
  TEST_TURNSTILE_TOKEN,
  waitForState,
} from "./helpers.js";

function parentElement(): HTMLElement {
  const parent = document.createElement("section");
  parent.append(document.createElement("p"));
  document.body.append(parent);
  return parent;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TurnstileChallenge", () => {
  test("renders into its own child of the parent, then removes only that child", async () => {
    const turnstile = installTurnstile();
    const parent = parentElement();
    const challenge = new TurnstileChallenge(() => parent, {
      theme: "dark",
      size: "flexible",
      appearance: "interaction-only",
    });
    const token = await challenge.token(TEST_SITE_KEY, new AbortController().signal);
    expect(token).toBe(TEST_TURNSTILE_TOKEN);
    const render = turnstile.renders[0];
    expect(render?.parent).toBe(parent);
    expect(render?.container.hasAttribute("slot")).toBe(false);
    expect(render?.options).toMatchObject({
      sitekey: TEST_SITE_KEY,
      action: "askfolio_session",
      theme: "dark",
      size: "flexible",
      appearance: "interaction-only",
    });
    expect(parent.children).toHaveLength(2);
    challenge.remove();
    expect(turnstile.removes).toEqual(["widget-1"]);
    expect([...parent.children].map((child) => child.tagName)).toEqual(["P"]);
  });

  test("passes no appearance option it was not given; the slot goes on the child", async () => {
    const turnstile = installTurnstile();
    const parent = parentElement();
    const challenge = new TurnstileChallenge(() => parent, { slot: "turnstile" });
    await challenge.token(TEST_SITE_KEY, new AbortController().signal);
    expect(Object.keys(turnstile.renders[0]?.options ?? {}).sort()).toEqual(
      ["action", "callback", "error-callback", "sitekey"].sort(),
    );
    expect(turnstile.renders[0]?.container.getAttribute("slot")).toBe("turnstile");
  });

  test("a second token resets the rendered challenge instead of rendering again", async () => {
    const turnstile = installTurnstile();
    const parent = parentElement();
    const challenge = new TurnstileChallenge(() => parent);
    const signal = new AbortController().signal;
    await challenge.token(TEST_SITE_KEY, signal);
    expect(await challenge.token(TEST_SITE_KEY, signal)).toBe(TEST_TURNSTILE_TOKEN);
    expect(turnstile.renders).toHaveLength(1);
    expect(turnstile.resets).toEqual(["widget-1"]);
  });

  test("failure reasons: container, challenge, script", async () => {
    const appended = captureScripts();
    const signal = new AbortController().signal;
    expect(await new TurnstileChallenge(() => null).token(TEST_SITE_KEY, signal)).toEqual({
      reason: "container",
    });
    expect(appended).toEqual([]);

    const parent = parentElement();
    const loading = new TurnstileChallenge(() => parent).token(TEST_SITE_KEY, signal);
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    appended[0]?.dispatchEvent(new Event("error"));
    expect(await loading).toEqual({ reason: "script" });

    installTurnstile({ fail: true });
    expect(await new TurnstileChallenge(() => parent).token(TEST_SITE_KEY, signal)).toEqual({
      reason: "challenge",
    });
  });

  test("an abort while the challenge is shown resolves to challenge", async () => {
    // A challenge that waits for the visitor: it never answers.
    const render = vi.fn(() => "widget-1");
    vi.stubGlobal("turnstile", { render, reset: () => undefined, remove: () => undefined });
    const parent = parentElement();
    const controller = new AbortController();
    const token = new TurnstileChallenge(() => parent).token(TEST_SITE_KEY, controller.signal);
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
    controller.abort();
    expect(await token).toEqual({ reason: "challenge" });
  });
});

describe("removed while the script loads", () => {
  test("remove() before the script loads: no render afterwards, no child left", async () => {
    const appended = captureScripts();
    const parent = parentElement();
    const challenge = new TurnstileChallenge(() => parent, { slot: "turnstile" });
    const token = challenge.token(TEST_SITE_KEY, new AbortController().signal);
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    challenge.remove();
    const turnstile = installTurnstile();
    appended[0]?.dispatchEvent(new Event("load"));
    expect(await token).toEqual({ reason: "challenge" });
    expect(turnstile.renders).toEqual([]);
    expect([...parent.children].map((child) => child.tagName)).toEqual(["P"]);
  });

  test("a signal aborted before the script loads: no render afterwards", async () => {
    const appended = captureScripts();
    const parent = parentElement();
    const controller = new AbortController();
    const token = new TurnstileChallenge(() => parent).token(TEST_SITE_KEY, controller.signal);
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    controller.abort();
    const turnstile = installTurnstile();
    appended[0]?.dispatchEvent(new Event("load"));
    expect(await token).toEqual({ reason: "challenge" });
    expect(turnstile.renders).toEqual([]);
    expect(parent.children).toHaveLength(1);
  });

  test("token(), remove(), then token() again while the script loads: only the second renders", async () => {
    const appended = captureScripts();
    const parent = document.createElement("section");
    document.body.append(parent);
    const challenge = new TurnstileChallenge(() => parent);
    const signal = new AbortController().signal;
    const first = challenge.token(TEST_SITE_KEY, signal);
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    challenge.remove();
    const second = challenge.token(TEST_SITE_KEY, signal);
    // One script for both: the load in progress is shared.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(appended).toHaveLength(1);
    const turnstile = installTurnstile();
    appended[0]?.dispatchEvent(new Event("load"));
    expect(await first).toEqual({ reason: "challenge" });
    expect(await second).toBe(TEST_TURNSTILE_TOKEN);
    expect(turnstile.renders).toHaveLength(1);
    expect(parent.children).toHaveLength(1);
  });

  test("the element removed from the page while the script loads renders no challenge", async () => {
    const fetch = stubFetch();
    const appended = captureScripts();
    const { el } = mount();
    await waitForState(el, "idle");
    el.open();
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    el.remove();
    const turnstile = installTurnstile();
    appended[0]?.dispatchEvent(new Event("load"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(turnstile.renders).toEqual([]);
    expect(el.querySelector('[slot="turnstile"]')).toBeNull();
    expect(fetch.to("/v1/sessions")).toEqual([]);
  });
});
