// Accessibility (docs/08-widget.md §11): acceptance criteria 5, 6 and 8, and every requirement of
// §11 that the test DOM can check: launcher and dialog semantics, focus on open, the Tab trap,
// Escape and focus return, the log with `aria-busy`, the live region (final text once, each
// progress stage at most once), Enter and Shift+Enter, labels, touch targets, the contrast of the
// default colours and reduced motion.
import { afterEach, describe, expect, test, vi } from "vitest";
import { LiveRegion } from "../src/a11y.js";
import { focusables } from "../src/focus-trap.js";
import { t } from "../src/i18n.js";
import "../src/index.js";
import type { AskfolioChatElement } from "../src/index.js";
import { STYLES } from "../src/styles.js";
import {
  installTurnstile,
  mount,
  never,
  openReady,
  query,
  send,
  shadow,
  sseResponse,
  stubFetch,
  type,
  waitForState,
} from "./helpers.js";

type Device = { prefersReducedMotion: string };

function device(): Device {
  return (window as unknown as { happyDOM: { settings: { device: Device } } }).happyDOM.settings
    .device;
}

afterEach(() => {
  device().prefersReducedMotion = "no-preference";
  vi.restoreAllMocks();
});

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const TURN = "t_b3JpZ2luYWxUdXJuSWQwMQ";

function active(el: Element): Element | null {
  return shadow(el).activeElement;
}

function key(target: Element, name: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: name,
    shiftKey,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function panel(el: Element): HTMLElement {
  return query(el, ".panel");
}

/** An SSE response the test writes to, chunk by chunk. */
function controlledSse() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    }),
    push: (chunk: string) => controller?.enqueue(encoder.encode(chunk)),
  };
}

describe("launcher and dialog (acceptance criterion 6)", () => {
  test("the launcher is a button with aria-haspopup and an aria-expanded that toggles", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    const launcher = query<HTMLButtonElement>(el, ".launcher");
    expect(launcher.tagName).toBe("BUTTON");
    expect(launcher.getAttribute("aria-haspopup")).toBe("dialog");
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    launcher.click();
    await vi.waitFor(() => expect(launcher.getAttribute("aria-expanded")).toBe("true"));
    el.close();
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
  });

  test("the panel is a modal dialog labelled by its title; the message list is a log", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount({ lang: "fr" });
    await openReady(el);
    const dialog = panel(el);
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const title = shadow(el).getElementById(dialog.getAttribute("aria-labelledby") ?? "");
    expect(title?.textContent).toBe("Assistant du portfolio");
    expect(query(el, ".log").getAttribute("role")).toBe("log");
    // The widget's language is declared for screen readers, whatever the host page's.
    expect(query(el, ".root").getAttribute("lang")).toBe("fr");
    el.setAttribute("lang", "en");
    expect(query(el, ".root").getAttribute("lang")).toBe("en");
  });

  test("aria-busy is true while an answer is on its way, false once it is complete", async () => {
    installTurnstile();
    const stream = controlledSse();
    stubFetch({ chat: () => stream.response });
    const { el } = mount();
    await openReady(el);
    const log = query(el, ".log");
    expect(log.getAttribute("aria-busy")).toBe("false");
    await send(el, "Hello?");
    await waitForState(el, "waiting");
    expect(log.getAttribute("aria-busy")).toBe("true");
    stream.push(": open\n\n");
    stream.push(frame("delta", { text: "Hi" }));
    await waitForState(el, "streaming");
    expect(log.getAttribute("aria-busy")).toBe("true");
    stream.push(frame("message", { text: "Hi", mode: "streamed", validation: "not_required" }));
    stream.push(frame("done", { turnId: TURN, status: "ok" }));
    await waitForState(el, "idle");
    expect(log.getAttribute("aria-busy")).toBe("false");
  });
});

describe("focus (acceptance criterion 5)", () => {
  test("after open() focus is in the input; in the job-offer view, the first form field", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount();
    await openReady(el);
    expect(active(el)?.id).toBe("askfolio-input");
    el.open({ view: "job-offer" });
    await vi.waitFor(() => expect(active(el)?.id).toBe("askfolio-offer-text"));
    query<HTMLButtonElement>(el, ".offer > button").click();
    expect(active(el)?.id).toBe("askfolio-input");
    query<HTMLButtonElement>(el, ".bar .link").click();
    expect(active(el)?.id).toBe("askfolio-offer-text");
  });

  test("with the input disabled (unavailable), focus still moves into the panel", async () => {
    stubFetch({ health: () => new Response("down", { status: 503 }) });
    const { el } = mount();
    await vi.waitFor(() => expect(shadow(el).querySelector(".launcher")).not.toBeNull());
    el.open();
    await vi.waitFor(() => expect(shadow(el).querySelector(".panel")).not.toBeNull());
    await vi.waitFor(() => expect(panel(el).contains(active(el))).toBe(true));
  });

  test("Tab from the last control goes to the first, Shift+Tab from the first to the last", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount({ "privacy-url": "/privacy" });
    await openReady(el);
    for (const view of ["chat", "job-offer"] as const) {
      el.open({ view });
      await vi.waitFor(() => expect(panel(el).contains(active(el))).toBe(true));
      const items = focusables(panel(el));
      const first = items[0] as HTMLElement;
      const last = items.at(-1) as HTMLElement;
      expect(items.length).toBeGreaterThan(3);
      last.focus();
      expect(key(last, "Tab").defaultPrevented).toBe(true);
      expect(active(el)).toBe(first);
      expect(key(first, "Tab", true).defaultPrevented).toBe(true);
      expect(active(el)).toBe(last);
      // In between, the browser moves the focus itself.
      const middle = items[1] as HTMLElement;
      middle.focus();
      expect(key(middle, "Tab").defaultPrevented).toBe(false);
      // Nothing hidden is reachable: every control of the other view is out of the list.
      for (const item of items) expect(item.closest("[hidden]")).toBeNull();
    }
  });

  test("from a non-control, Tab and Shift+Tab move to the next and previous control", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount();
    await openReady(el);
    const root = shadow(el);
    const items = focusables(panel(el));
    // An empty conversation holds no control.
    expect(focusables(query(el, ".log"))).toEqual([]);
    // The welcome text, between the job-offer button and the input.
    const welcome = query(el, ".welcome");
    welcome.tabIndex = -1;
    welcome.focus();
    expect(key(welcome, "Tab").defaultPrevented).toBe(true);
    expect(active(el)).toBe(root.querySelector("#askfolio-input"));
    welcome.focus();
    key(welcome, "Tab", true);
    expect(active(el)).toBe(query(el, ".bar .link"));
    // The title, before every control: Shift+Tab wraps to the last, Tab goes to the first.
    const title = query(el, "#askfolio-title");
    title.tabIndex = -1;
    title.focus();
    key(title, "Tab", true);
    expect(active(el)).toBe(items.at(-1));
    title.focus();
    key(title, "Tab");
    expect(active(el)).toBe(items[0]);
  });

  test("Escape closes and focus returns to the element focused when open() was called", async () => {
    installTurnstile();
    stubFetch();
    const opener = document.createElement("button");
    opener.textContent = "Ask about this project";
    document.body.append(opener);
    const { el, events } = mount();
    await waitForState(el, "idle");
    opener.focus();
    el.open({ scope: "profile" });
    await vi.waitFor(() => expect(panel(el).contains(active(el))).toBe(true));
    const target = active(el) as Element;
    key(target, "Escape");
    expect(panel(el).hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
    expect(events.filter((event) => event.type === "askfolio:close")).toHaveLength(1);
  });

  test("opened from the launcher, Escape in the job-offer form gives the focus back to it", async () => {
    installTurnstile();
    stubFetch();
    const { el } = mount();
    await waitForState(el, "idle");
    const launcher = query<HTMLButtonElement>(el, ".launcher");
    launcher.focus();
    launcher.click();
    await vi.waitFor(() => expect(panel(el).contains(active(el))).toBe(true));
    query<HTMLButtonElement>(el, ".bar .link").click();
    key(active(el) as Element, "Escape");
    expect(panel(el).hidden).toBe(true);
    expect(active(el)).toBe(launcher);
  });

  test("close() from the host page does not take the focus away from it", async () => {
    installTurnstile();
    stubFetch();
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    const { el } = mount();
    await openReady(el);
    elsewhere.focus();
    el.close();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("after Send, the focus stays in the dialog, on the input", async () => {
    installTurnstile();
    stubFetch({ chat: () => never() });
    const { el } = mount();
    await openReady(el);
    type(el, "Hello?");
    await vi.waitFor(() => expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(false));
    query<HTMLButtonElement>(el, ".send").focus();
    query<HTMLButtonElement>(el, ".send").click();
    await waitForState(el, "waiting");
    expect(active(el)?.id).toBe("askfolio-input");
  });
});

describe("keyboard", () => {
  test("Enter sends, Shift+Enter inserts a newline", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => never() });
    const { el } = mount();
    await openReady(el);
    type(el, "First line");
    const input = query<HTMLTextAreaElement>(el, "textarea");
    expect(key(input, "Enter", true).defaultPrevented).toBe(false);
    expect(fetch.to("/v1/chat")).toHaveLength(0);
    expect(key(input, "Enter").defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(1));
  });
});

describe("live region", () => {
  test("the same text announced twice in a row changes the region, so it is read again", () => {
    const region = new LiveRegion(document, document.body);
    const seen: string[] = [];
    for (const text of ["Done.", "Done.", "Done.", "Other."]) {
      region.announce(text);
      seen.push(region.node.textContent ?? "");
    }
    expect(seen).toEqual(["Done.", "Done.\u200B", "Done.", "Other."]);
  });

  test("the final text is announced once; each progress stage at most once", async () => {
    installTurnstile();
    const said = vi.spyOn(LiveRegion.prototype, "announce");
    stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "exploring", tool: "search_files", path: "projects" }),
          frame("progress", { stage: "exploring", tool: "read_file", path: "profile/PROFILE.md" }),
          frame("delta", { text: "The **answer**" }),
          frame("progress", { stage: "exploring", tool: "read_file", path: "index.md" }),
          frame("delta", { text: " is here." }),
          frame("message", {
            text: "The **answer** is here.",
            mode: "streamed",
            validation: "not_required",
          }),
          frame("done", { turnId: TURN, status: "ok" }),
        ]),
    });
    const { el } = mount();
    await openReady(el);
    said.mockClear();
    await send(el, "Where?");
    await waitForState(el, "idle");
    const texts = said.mock.calls.map(([text]) => text);
    expect(texts).toEqual(["Looking through the files…", "The answer is here."]);
    const region = query(el, '[aria-live="polite"]');
    expect(region.className).toBe("vh");
    expect(region.textContent).toBe("The answer is here.");
    // The log itself announces nothing, so the answer is not read twice.
    expect(query(el, ".log").getAttribute("aria-live")).toBe("off");
  });

  test("a job offer: reading, exploring, writing, verifying once each, then the summary", async () => {
    installTurnstile();
    const said = vi.spyOn(LiveRegion.prototype, "announce");
    const report = {
      formatVersion: 1,
      language: "en",
      summary: "Backend role.",
      requirements: [{ requirement: "Go", importance: "must", match: "none", evidence: [] }],
      gaps: [],
      questionsForCandidate: [],
      disclaimer: "AI-generated.",
      input: { kind: "text", characters: 300, truncated: false },
    };
    stubFetch({
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "exploring" }),
          frame("progress", { stage: "exploring", tool: "read_file", path: "profile/PROFILE.md" }),
          frame("progress", { stage: "exploring", tool: "search_files", path: "projects" }),
          frame("progress", { stage: "writing" }),
          frame("progress", { stage: "verifying" }),
          frame("progress", { stage: "verifying" }),
          frame("result", { report }),
          frame("done", { turnId: TURN, status: "ok" }),
        ]),
    });
    const { el } = mount();
    await openReady(el, { view: "job-offer" });
    const area = query<HTMLTextAreaElement>(el, "#askfolio-offer-text");
    area.value = "x".repeat(300);
    area.dispatchEvent(new Event("input"));
    said.mockClear();
    query<HTMLButtonElement>(el, ".offer-form .send").click();
    await vi.waitFor(() => expect(shadow(el).querySelector(".report")).not.toBeNull());
    expect(said.mock.calls.map(([text]) => text)).toEqual([
      "Reading the job offer…",
      "Reading profile/PROFILE.md",
      "Writing the answer…",
      "Checking the answer before showing it…",
      "Backend role.",
    ]);
  });

  test("notices and inline errors are announced", async () => {
    installTurnstile();
    const said = vi.spyOn(LiveRegion.prototype, "announce");
    stubFetch({ chat: () => new Response("{}", { status: 500 }) });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await waitForState(el, "error");
    expect(said.mock.calls.map(([text]) => text)).toContain(
      "Something went wrong. Please try again.",
    );
    said.mockClear();
    query<HTMLButtonElement>(el, ".notice button").click();
    type(el, "x".repeat(4001));
    type(el, "x".repeat(4002));
    expect(said.mock.calls.map(([text]) => text)).toEqual([
      "Your message is too long (4000 characters max).",
    ]);
  });
});

describe("labels and touch targets", () => {
  async function fullPanel(): Promise<AskfolioChatElement> {
    installTurnstile();
    stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("delta", { text: "```\ncode\n```" }),
          frame("message", {
            text: "```\ncode\n```",
            mode: "streamed",
            validation: "not_required",
          }),
          frame("sources", {
            files: Array.from({ length: 7 }, (_, i) => ({
              path: `projects/demo-public/files/f${i}.ts`,
              kind: "file",
              projectId: "demo-public",
              tier: "public",
            })),
          }),
          frame("done", { turnId: TURN, status: "ok" }),
        ]),
    });
    const { el } = mount({ "privacy-url": "/privacy", "contact-url": "mailto:a@b.test" });
    await openReady(el);
    await send(el, "Show code.");
    await waitForState(el, "idle");
    el.open({ view: "job-offer" });
    query<HTMLInputElement>(el, "#askfolio-offer-file");
    return el;
  }

  function accessibleName(root: ShadowRoot, node: Element): string {
    const labelledBy = node.getAttribute("aria-labelledby");
    if (labelledBy !== null) return root.getElementById(labelledBy)?.textContent ?? "";
    const label = node.getAttribute("aria-label");
    if (label !== null) return label;
    if (node.id !== "") {
      const forLabel = root.querySelector(`label[for="${node.id}"]`);
      if (forLabel !== null) return forLabel.textContent ?? "";
    }
    return node.textContent?.trim() ?? "";
  }

  test("every control has a label or aria-label from the copy table", async () => {
    const el = await fullPanel();
    const root = shadow(el);
    // Icon buttons are named by their aria-label from the copy table, never by their glyph.
    const icons = [...root.querySelectorAll("button.icon")];
    expect(icons.map((icon) => icon.getAttribute("aria-label"))).toEqual([
      t("en", "panel.newConversation"),
      t("en", "panel.close"),
    ]);
    el.setAttribute("lang", "fr");
    expect(icons.map((icon) => icon.getAttribute("aria-label"))).toEqual([
      t("fr", "panel.newConversation"),
      t("fr", "panel.close"),
    ]);
    const controls = [...root.querySelectorAll("button, textarea, input, a, summary")];
    expect(controls.length).toBeGreaterThan(15);
    for (const control of controls) {
      expect(accessibleName(root, control).trim(), control.outerHTML.slice(0, 80)).not.toBe("");
    }
    // Form fields are associated with their inline error.
    for (const id of ["askfolio-offer-text", "askfolio-offer-file"]) {
      expect(root.getElementById(id)?.getAttribute("aria-describedby")).toBe(
        "askfolio-offer-error",
      );
    }
  });

  test("touch targets are at least 44×44 px", async () => {
    const el = await fullPanel();
    const root = shadow(el);
    const px = (value: string): number => Number.parseFloat(value);
    for (const control of root.querySelectorAll("button, textarea, input, summary")) {
      const style = getComputedStyle(control);
      expect(px(style.minHeight), control.outerHTML.slice(0, 60)).toBeGreaterThanOrEqual(44);
      if (control.tagName === "BUTTON") {
        expect(px(style.minWidth), control.outerHTML.slice(0, 60)).toBeGreaterThanOrEqual(44);
      }
    }
  });
});

describe("default colours (WCAG AA)", () => {
  /** The `--_name: var(--askfolio-…, #hex)` defaults of one `.root{…}` block. */
  function palette(block: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const match of block.matchAll(/--_([a-z-]+):var\(--askfolio-[a-z-]+,(#[0-9a-f]{6})\)/g)) {
      result[match[1] as string] = match[2] as string;
    }
    return result;
  }

  function luminance(hex: string): number {
    const channel = (offset: number): number => {
      const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  }

  function contrast(a: string, b: string): number {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
  }

  const light = palette(STYLES.slice(STYLES.indexOf(".root{"), STYLES.indexOf("}")));
  const darkStart = STYLES.indexOf("@media (prefers-color-scheme:dark)");
  const dark = palette(STYLES.slice(darkStart, STYLES.indexOf("}", darkStart)));

  test.each([
    ["light", light],
    ["dark", dark],
  ])("%s: text pairs reach 4.5:1", (_name, colours) => {
    expect(Object.keys(colours).sort()).toEqual([
      "accent",
      "bg",
      "border",
      "error",
      "muted",
      "on-accent",
      "surface",
      "text",
    ]);
    const pairs: [string, string][] = [
      ["text", "bg"],
      ["text", "surface"],
      ["muted", "bg"],
      ["muted", "surface"],
      ["accent", "bg"],
      ["accent", "surface"],
      ["on-accent", "accent"],
      ["error", "bg"],
      ["error", "surface"],
    ];
    for (const [fg, bg] of pairs) {
      const ratio = contrast(colours[fg] as string, colours[bg] as string);
      expect(ratio, `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("form fields are outlined with the muted colour (3:1 for components), not the border", () => {
    expect(STYLES).toMatch(/textarea,input\{[^}]*border:1px solid var\(--_muted\)/);
    expect(contrast(light.muted as string, light.bg as string)).toBeGreaterThanOrEqual(3);
    expect(contrast(dark.muted as string, dark.bg as string)).toBeGreaterThanOrEqual(3);
  });
});

describe("reduced motion (acceptance criterion 8)", () => {
  async function openWithIndicator(): Promise<AskfolioChatElement> {
    installTurnstile();
    stubFetch({ chat: () => never() });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await vi.waitFor(() => expect(query(el, ".status").hidden).toBe(false));
    return el;
  }

  function moving(el: Element): string[] {
    const nodes = [
      query(el, ".launcher"),
      query(el, ".panel"),
      ...shadow(el).querySelectorAll<HTMLElement>(".dots i"),
    ];
    return nodes.flatMap((node) => {
      const style = getComputedStyle(node);
      const animation = style.animation === "" ? "none" : style.animation;
      const transition = style.transition === "" ? "none" : style.transition;
      return animation === "none" && transition === "none"
        ? []
        : [`${node.className || node.tagName}: ${animation} / ${transition}`];
    });
  }

  test("by default the typing indicator is animated", async () => {
    const el = await openWithIndicator();
    expect(moving(el).length).toBeGreaterThan(0);
  });

  test("under prefers-reduced-motion: reduce, nothing is animated or transitioned", async () => {
    device().prefersReducedMotion = "reduce";
    expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
    const el = await openWithIndicator();
    expect(moving(el)).toEqual([]);
  });
});
