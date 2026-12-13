// Test helpers: a fake service routing the four endpoints (given as a `fetch`, or stubbed as the
// global), SSE frames, chat answers and responses built from text, a job-offer report, a response
// crossing 00:00 UTC, a fake `turnstile` global, and element mounting with an event recorder.
// Nothing reaches the network or Cloudflare.
import type { JobOfferReport } from "@askfolio/shared";
import { expect, vi } from "vitest";
import type { AskfolioChatElement, AskfolioState } from "../src/index.js";

export const SERVICE_URL = "https://askfolio.test";
/** Cloudflare's always-pass test site key (docs/03 §4.3). */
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
  expiresAt: "2099-10-20T17:20:00Z",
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

/** One SSE frame: the `event` line, then `data` as JSON. */
export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * The frames of a complete chat answer of `text`: `: open`, one delta, the message, no sources,
 * then `done` with the fields of `done` (`status` is `ok` unless `done` sets it).
 */
export function chatAnswer(text: string, done: Record<string, unknown>): string[] {
  return [
    ": open\n\n",
    frame("delta", { text }),
    frame("message", { text, mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [] }),
    frame("done", { status: "ok", ...done }),
  ];
}

/** A valid job-offer report with no requirement, gap or question; `fields` replaces any of its fields. */
export function jobOfferReport(fields: Partial<JobOfferReport> = {}): JobOfferReport {
  return {
    formatVersion: 1,
    language: "en",
    summary: "Backend role.",
    requirements: [],
    gaps: [],
    questionsForCandidate: [],
    disclaimer: "AI-generated analysis.",
    input: { kind: "text", characters: 300, truncated: false },
    ...fields,
  };
}

/** A 00:00 UTC, with a request sent 200 ms before it and its response read 100 ms after it. */
export const MIDNIGHT = Date.UTC(2026, 9, 21);
export const SENT = MIDNIGHT - 200;
export const RECEIVED = MIDNIGHT + 100;

/** The response as the service wrote it at `SENT`, handed to the widget or client at `RECEIVED`. */
export function crossing(response: () => Response): () => Response {
  return () => {
    const made = response();
    vi.setSystemTime(RECEIVED);
    return made;
  };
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

/** An open SSE response whose body the test writes with `push` and ends with `close`. */
export function controlledSse() {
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
    push(chunk: string) {
      controller?.enqueue(encoder.encode(chunk));
    },
    close() {
      controller?.close();
    },
  };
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

/**
 * A `fetch` routing the four endpoints, without touching the global; health and sessions succeed
 * by default. The path is matched whatever the host (the guide's example, docs/14 section 3.2, has
 * its own service URL).
 */
export function fakeService(routes: Routes = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const fetch = vi.fn((input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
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
  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    mock: fetch,
    calls,
    to: (path: string) => calls.filter((call) => call.path === path),
  };
}

/** Stubs the global `fetch` with `fakeService(routes)`. */
export function stubFetch(routes: Routes = {}) {
  const { mock, calls, to } = fakeService(routes);
  vi.stubGlobal("fetch", mock);
  return { calls, fetchMock: mock, to };
}

type RenderOptions = {
  sitekey: string;
  action: string;
  theme: string;
  callback: (token: string) => void;
  "error-callback": () => boolean;
};

/**
 * A fake Turnstile API: each render or reset answers in a microtask, with a token or an error.
 * With `pending`, a render never answers (a challenge waiting for the visitor); a reset still does.
 */
export function installTurnstile(
  behaviour: { fail: boolean; pending?: boolean } = { fail: false },
) {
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
      if (behaviour.pending !== true) answer(options);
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

/** Captures the scripts added to `document.head` instead of adding them. */
export function captureScripts(): HTMLScriptElement[] {
  const appended: HTMLScriptElement[] = [];
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    appended.push(...(nodes as HTMLScriptElement[]));
  });
  return appended;
}

/** Lets pending promise callbacks, response handlers and timers run, for `rounds` turns of the event loop. */
export async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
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
