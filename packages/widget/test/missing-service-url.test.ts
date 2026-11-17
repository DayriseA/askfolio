// Task 45a: one error per element while service-url is missing, and the existing reset lifecycle.
import { expect, test, vi } from "vitest";
import "../src/index.js";
import {
  installTurnstile,
  mount,
  SERVICE_URL,
  shadow,
  stubFetch,
  waitForState,
} from "./helpers.js";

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
  const turnstile = installTurnstile();
  // Keep the challenge pending so removal has an actual widget and child to clean up.
  turnstile.api.render = (container, options) => {
    turnstile.renders.push({ container, parent: container.parentNode, options });
    return `widget-${turnstile.renders.length}`;
  };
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
