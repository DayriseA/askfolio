// Test helpers: a mocked `fetch` routing the three endpoints, SSE responses built from text, a
// fake `turnstile` global, and element mounting with an event recorder. Nothing reaches the
// network or Cloudflare.
import { expect, vi } from "vitest";
import type { AskfolioChatElement, AskfolioState } from "../src/index.js";

export const SERVICE_URL = "https://askfolio.test";
/** Cloudflare's always-pass test site key (docs/03 §4.3, R3). */
export const TEST_SITE_KEY = "1x00000000000000000000AA";
/** The dummy token Turnstile test keys produce. */
export const TEST_TURNSTILE_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
export const SESSION_TOKEN = "af1.eyJ2IjoxLCJzaWQiOiJ0ZXN0In0.c2lnbmF0dXJl";

export const HEALTH_OK = {
  version: "1.0.0",
  snapshot: { version: "20261020T151200Z", formatVersion: 1 },
  budget: "ok",
  state: "ok",
  turnstileSiteKey: TEST_SITE_KEY,
};

export const SESSION_OK = {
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
};

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export function errorResponse(
  status: number,
  code: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse(status, { error: { code, message: "test" } }, headers);
}

/** An SSE response whose body yields `chunks`, then closes unless `open` is set. */
export function sseResponse(chunks: readonly string[], open = false): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!open) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

export type Call = {
  path: string;
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
  /** The body as given to `fetch` (a `FormData` for an upload). */
  rawBody: unknown;
  signal: AbortSignal | undefined;
};

type Handler = (call: Call, index: number) => Response | Promise<Response>;

export type Routes = { health?: Handler; sessions?: Handler; chat?: Handler; jobOffer?: Handler };

/** A promise that rejects like `fetch` when `signal` aborts. */
function abortable<T>(signal: AbortSignal | undefined, value: Promise<T>): Promise<T> {
  if (signal === undefined) return value;
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(new DOMException("aborted", "AbortError"));
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    value.then(resolve, reject);
  });
}

/** Never resolves (until aborted): a service that does not answer. */
export function never(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}

/** Stubs `fetch` with one handler per endpoint; health and sessions succeed by default. */
export function stubFetch(routes: Routes = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const fetchMock = vi.fn((input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    const path = new URL(url).pathname;
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const call: Call = {
      path,
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body,
      rawBody: init.body,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    const index = counts.get(path) ?? 0;
    counts.set(path, index + 1);
    const handler =
      path === "/v1/health"
        ? (routes.health ?? (() => jsonResponse(200, HEALTH_OK)))
        : path === "/v1/sessions"
          ? (routes.sessions ?? (() => jsonResponse(201, SESSION_OK)))
          : path === "/v1/chat"
            ? routes.chat
            : path === "/v1/job-offer"
              ? routes.jobOffer
              : undefined;
    if (handler === undefined) return Promise.reject(new Error(`unexpected request ${path}`));
    return abortable(
      call.signal,
      Promise.resolve().then(() => handler(call, index)),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls,
    fetchMock,
    to: (path: string) => calls.filter((call) => call.path === path),
  };
}

type RenderOptions = {
  sitekey: string;
  action: string;
  theme: string;
  callback: (token: string) => void;
  "error-callback": () => boolean;
};

/** A fake Turnstile API: each render or reset answers in a microtask, with a token or an error. */
export function installTurnstile(behaviour: { fail: boolean } = { fail: false }) {
  const renders: { container: HTMLElement; parent: Node | null; options: RenderOptions }[] = [];
  const resets: string[] = [];
  const removes: string[] = [];
  const answer = (options: RenderOptions): void => {
    queueMicrotask(() => {
      if (behaviour.fail) options["error-callback"]();
      else options.callback(TEST_TURNSTILE_TOKEN);
    });
  };
  const api = {
    render(container: HTMLElement, options: RenderOptions): string {
      renders.push({ container, parent: container.parentNode, options });
      answer(options);
      return `widget-${renders.length}`;
    },
    reset(id: string): void {
      resets.push(id);
      const last = renders.at(-1);
      if (last !== undefined) answer(last.options);
    },
    remove(id: string): void {
      removes.push(id);
    },
  };
  vi.stubGlobal("turnstile", api);
  return { api, renders, resets, removes, behaviour };
}

export type RecordedEvent = { type: string; detail: unknown };

export const EVENT_NAMES = [
  "askfolio:open",
  "askfolio:close",
  "askfolio:message",
  "askfolio:error",
  "askfolio:statechange",
] as const;

/** Mounts `<askfolio-chat>` with `service-url` and the given attributes, recording its events. */
export function mount(attributes: Record<string, string | null> = {}) {
  const el = document.createElement("askfolio-chat") as AskfolioChatElement;
  const all: Record<string, string | null> = { "service-url": SERVICE_URL, ...attributes };
  for (const [name, value] of Object.entries(all)) {
    if (value !== null) el.setAttribute(name, value);
  }
  const events: RecordedEvent[] = [];
  for (const type of EVENT_NAMES) {
    el.addEventListener(type, (event) => {
      events.push({ type, detail: (event as CustomEvent).detail });
    });
  }
  document.body.append(el);
  return { el, events, states: () => states(events) };
}

/** The `state` of every `askfolio:statechange`, in order. */
export function states(events: readonly RecordedEvent[]): AskfolioState[] {
  return events
    .filter((event) => event.type === "askfolio:statechange")
    .map((event) => (event.detail as { state: AskfolioState }).state);
}

export function shadow(el: Element): ShadowRoot {
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return root;
}

export function query<T extends Element = HTMLElement>(el: Element, selector: string): T {
  const node = shadow(el).querySelector<T>(selector);
  if (node === null) throw new Error(`no ${selector} in the shadow root`);
  return node;
}

export async function waitForState(el: AskfolioChatElement, state: AskfolioState): Promise<void> {
  await vi.waitFor(() => expect(el.state).toBe(state));
}

/** Opens the panel and waits until the session exists (Send enabled once text is typed). */
export async function openReady(el: AskfolioChatElement, options = {}): Promise<void> {
  await waitForState(el, "idle");
  el.open(options);
  await vi.waitFor(() => expect(query(el, ".send").textContent).toBe(sendLabel(el)));
  await vi.waitFor(() => expect(sessionReady(el)).toBe(true));
}

function sendLabel(el: Element): string {
  return el.getAttribute("lang") === "fr" ? "Envoyer" : "Send";
}

function sessionReady(el: AskfolioChatElement): boolean {
  // The challenge container is removed once the session exists.
  return el.querySelector('[slot="turnstile"]') === null && query(el, ".send").textContent !== "";
}

export function type(el: Element, text: string): void {
  const input = query<HTMLTextAreaElement>(el, "textarea");
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

export function clickSend(el: Element): void {
  query<HTMLButtonElement>(el, ".send").click();
}

export async function send(el: AskfolioChatElement, text: string): Promise<void> {
  type(el, text);
  await vi.waitFor(() => expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(false));
  clickSend(el);
}

/** Text of the notice area (its last line: a lead line comes before it), or `null` when hidden. */
export function noticeText(el: Element): string | null {
  const notice = query(el, ".notice");
  return notice.hidden ? null : ([...notice.querySelectorAll("p")].at(-1)?.textContent ?? "");
}

/** `at` as the widget writes an hour (docs/08 §7): hours and minutes, local time, in `lang`. */
export function localHour(at: number, lang = "en"): string {
  return new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
}
