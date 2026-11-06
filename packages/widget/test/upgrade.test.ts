// An element in the document before the class is defined, then upgraded: the normal case of
// `<script type="module" async>` (docs/08-widget.md §1, §14). One element runs one controller
// (backlog task 45), so the launcher, `open()`, `close()` and `state` act on the same panel,
// whichever way the page loaded the script.
import { describe, expect, test, vi } from "vitest";
import type { AskfolioChatElement } from "../src/index.js";
import { AskfolioChat } from "../src/index.js";
import {
  EVENT_NAMES,
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  mount,
  query,
  type RecordedEvent,
  SERVICE_URL,
  shadow,
  stubFetch,
  waitForState,
} from "./helpers.js";

let upgrades = 0;

/**
 * Parses an element, then defines its class, which upgrades it. The HTML standard's "upgrade an
 * element" queues `attributeChangedCallback` for each observed attribute, then `connectedCallback`
 * when the element is connected. happy-dom 21 runs only `connectedCallback` on an upgrade, so the
 * test class replays the attribute callbacks first, from its constructor, in the attributes' order.
 * The order was checked in a real browser (execution notes of task 45). A tag per call, since a
 * name and a class can be defined only once.
 */
function mountUpgraded(attributes: Record<string, string | null> = {}) {
  upgrades += 1;
  const tag = `askfolio-upgraded-${upgrades}`;
  const all: Record<string, string | null> = { "service-url": SERVICE_URL, ...attributes };
  const parsed = document.createElement(tag);
  for (const [name, value] of Object.entries(all)) {
    if (value !== null) parsed.setAttribute(name, value);
  }
  const events: RecordedEvent[] = [];
  for (const type of EVENT_NAMES) {
    parsed.addEventListener(type, (event) => {
      events.push({ type, detail: (event as CustomEvent).detail });
    });
  }
  document.body.append(parsed);
  customElements.define(
    tag,
    class extends AskfolioChat {
      constructor() {
        super();
        for (const name of this.getAttributeNames()) {
          if (AskfolioChat.observedAttributes.includes(name)) {
            this.attributeChangedCallback(name, null, this.getAttribute(name));
          }
        }
      }
    },
  );
  return { el: parsed as AskfolioChatElement, events };
}

/** Lets every pending promise and timer of the widget run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Health responses the test returns by hand, in the order it chooses. */
function heldHealth() {
  const held: ((response: Response) => void)[] = [];
  const health = () =>
    new Promise<Response>((resolve) => {
      held.push(resolve);
    });
  /** Answers the requests that exist; `order` lists their indexes, first answered first. */
  const answer = async (order: readonly number[]): Promise<void> => {
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
    await settle();
    for (const index of order) {
      held[index]?.(jsonResponse(200, HEALTH_OK));
      await settle();
    }
  };
  return { health, answer };
}

/** A challenge that never answers, so its light-DOM child stays and can be counted. */
function holdTurnstile() {
  const turnstile = installTurnstile();
  turnstile.api.render = (container, options) => {
    turnstile.renders.push({ container, parent: container.parentNode, options });
    return `widget-${turnstile.renders.length}`;
  };
  return turnstile;
}

function challenges(el: Element): number {
  return el.querySelectorAll('[slot="turnstile"]').length;
}

function opens(events: readonly RecordedEvent[]): unknown[] {
  return events.filter((event) => event.type === "askfolio:open").map((event) => event.detail);
}

describe("an upgraded element runs one controller", () => {
  test("one health request, and a launcher once it answers", async () => {
    const fetch = stubFetch();
    const { el } = mountUpgraded({ scope: "all", lang: "en" });
    await waitForState(el, "idle");
    await settle();
    expect(fetch.calls.map((call) => call.path)).toEqual(["/v1/health"]);
    expect(shadow(el).querySelectorAll(".launcher")).toHaveLength(1);
  });

  test("a missing service-url logs one console error and starts nothing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetch = stubFetch();
    const { el } = mountUpgraded({ "service-url": null, scope: "all", lang: "en" });
    await settle();
    expect(error).toHaveBeenCalledTimes(1);
    expect(fetch.calls).toEqual([]);
    expect(shadow(el).childNodes).toHaveLength(0);
  });

  // Two controllers, if they existed, would get their health responses in either order; the
  // second index answers nothing when there is one request. The panel is checked first, so a
  // second controller shows as its symptom, and the count last.
  for (const order of [
    [0, 1],
    [1, 0],
  ] as const) {
    describe(`with the health responses in the order ${order.join(", ")}`, () => {
      test("open({ scope, draft }), close() and state act on the panel on the page", async () => {
        holdTurnstile();
        const { health, answer } = heldHealth();
        const fetch = stubFetch({ health });
        const { el, events } = mountUpgraded({ scope: "all", lang: "en" });
        await answer(order);
        await waitForState(el, "idle");

        el.open({ scope: "project:billing-engine", draft: "What was the hardest problem?" });
        await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
        expect(query(el, ".panel").hidden).toBe(false);
        expect(query<HTMLTextAreaElement>(el, "textarea").value).toBe(
          "What was the hardest problem?",
        );
        expect(opens(events)).toEqual([
          { scope: "project:billing-engine", view: "chat", hasDraft: true },
        ]);
        expect(query(el, ".launcher").getAttribute("aria-expanded")).toBe("true");
        expect(el.state).toBe("idle");

        el.close();
        expect(query(el, ".panel").hidden).toBe(true);
        expect(query(el, ".launcher").getAttribute("aria-expanded")).toBe("false");
        expect(el.state).toBe("idle");
        expect(events.filter((event) => event.type === "askfolio:close")).toHaveLength(1);

        expect(fetch.to("/v1/health")).toHaveLength(1);
      });

      test("the launcher and open() act on one panel, with one Turnstile child", async () => {
        const turnstile = holdTurnstile();
        const { health, answer } = heldHealth();
        const fetch = stubFetch({ health });
        const { el, events } = mountUpgraded({ scope: "project:site", lang: "en" });
        await answer(order);
        await waitForState(el, "idle");

        query(el, ".launcher").click();
        await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
        expect(query(el, ".panel").hidden).toBe(false);
        await settle();

        el.open({ draft: "A draft from a site button" });
        await settle();
        expect(shadow(el).querySelectorAll(".panel")).toHaveLength(1);
        expect(query<HTMLTextAreaElement>(el, "textarea").value).toBe("A draft from a site button");
        expect(challenges(el)).toBe(1);
        expect(turnstile.renders).toHaveLength(1);

        el.close();
        expect(query(el, ".panel").hidden).toBe(true);
        // The panel became visible once: open() on an open panel only applies its options (docs/08 §3).
        expect(opens(events)).toHaveLength(1);
        expect(events.filter((event) => event.type === "askfolio:close")).toHaveLength(1);

        expect(fetch.to("/v1/health")).toHaveLength(1);
      });
    });
  }
});

// The behaviours the guard of `attributeChangedCallback` must keep, on both ways to reach the
// document (docs/08 §2 and §5).
const paths = [
  ["an upgraded element", mountUpgraded],
  ["an element created by script", mount],
] as const;

for (const [name, mountOn] of paths) {
  describe(`${name} keeps its behaviour after connection`, () => {
    test("a service-url change resets it: one new health check", async () => {
      const fetch = stubFetch();
      const { el } = mountOn();
      await waitForState(el, "idle");
      await settle();
      expect(fetch.to("/v1/health")).toHaveLength(1);
      el.setAttribute("service-url", "https://other.test");
      await waitForState(el, "idle");
      await settle();
      expect(fetch.calls.map((call) => call.url)).toEqual([
        `${SERVICE_URL}/v1/health`,
        "https://other.test/v1/health",
      ]);
    });

    test("setting a missing service-url starts it", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const fetch = stubFetch();
      const { el } = mountOn({ "service-url": null });
      await settle();
      expect(fetch.calls).toEqual([]);
      el.setAttribute("service-url", SERVICE_URL);
      await waitForState(el, "idle");
      await settle();
      expect(fetch.to("/v1/health")).toHaveLength(1);
      expect(shadow(el).querySelectorAll(".launcher")).toHaveLength(1);
    });

    test("another attribute changes in place, with no new request", async () => {
      installTurnstile();
      const fetch = stubFetch();
      const { el } = mountOn({ lang: "fr" });
      await waitForState(el, "idle");
      el.open();
      await vi.waitFor(() => expect(query(el, "h2").textContent).toBe("Assistant du portfolio"));
      el.setAttribute("lang", "en");
      expect(query(el, "h2").textContent).toBe("Portfolio assistant");
      expect(fetch.to("/v1/health")).toHaveLength(1);
    });

    test("moving it in the page destroys it and restarts it, once", async () => {
      const fetch = stubFetch();
      const { el } = mountOn();
      await waitForState(el, "idle");
      await settle();
      const box = document.createElement("div");
      document.body.append(box);
      box.append(el);
      await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
      await waitForState(el, "idle");
      await settle();
      expect(fetch.to("/v1/health")).toHaveLength(2);
      expect(shadow(el).querySelectorAll(".launcher")).toHaveLength(1);
    });

    test("an attribute set while it is out of the page starts nothing until it returns", async () => {
      const fetch = stubFetch();
      const { el } = mountOn();
      await waitForState(el, "idle");
      await settle();
      el.remove();
      el.setAttribute("service-url", "https://other.test");
      await settle();
      expect(fetch.to("/v1/health")).toHaveLength(1);
      expect(el.state).toBe("unavailable");
      document.body.append(el);
      await waitForState(el, "idle");
      await settle();
      expect(fetch.calls.map((call) => call.url)).toEqual([
        `${SERVICE_URL}/v1/health`,
        "https://other.test/v1/health",
      ]);
    });
  });
}
