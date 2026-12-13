// Helpers of the headless client's tests: a fake service given to the client as its
// `fetch` option (no global is stubbed: the client must use what it is given), a Map-backed
// `SessionStore`, and a client built with `getToken` and both. Nothing reaches the network,
// Cloudflare or a real storage.
import { vi } from "vitest";
import { AskfolioClient, type AskfolioClientOptions, type SessionStore } from "../src/client.js";
import {
  type Call,
  HEALTH_OK,
  jsonResponse,
  type Routes,
  SERVICE_URL,
  SESSION_OK,
  TEST_TURNSTILE_TOKEN,
} from "./helpers.js";

/** A session response that expires `inMs` from now (SESSION_OK's own expiry is in the past). */
export function sessionBody(inMs = 2 * 3_600_000, token = SESSION_OK.token) {
  return { ...SESSION_OK, token, expiresAt: new Date(Date.now() + inMs).toISOString() };
}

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

/**
 * A `fetch` routing the four endpoints, as `stubFetch` of helpers.ts does, without touching the
 * global; health and sessions succeed by default (with a session that expires in two hours).
 */
export function fakeService(routes: Routes = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const fetch = vi.fn((input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    // The path, whatever the host (the guide's example, docs/14 section 3.2, has its own service URL).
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
          ? (routes.sessions ?? (() => jsonResponse(201, sessionBody())))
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

/** A `SessionStore` over a `Map`, with spies on its three methods. */
export function memoryStore(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  const store = {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
  } satisfies SessionStore;
  return { store, map };
}

export const STORAGE_KEY = `askfolio:session:${SERVICE_URL}`;

/** A client of the fake service, with `getToken` giving the dummy token and a Map store. */
export function makeClient(
  routes: Routes = {},
  options: Partial<AskfolioClientOptions> & { store?: ReturnType<typeof memoryStore> } = {},
) {
  const service = fakeService(routes);
  const { store: given, ...rest } = options;
  const store = given ?? memoryStore();
  const getToken = vi.fn(async (_siteKey: string, _signal: AbortSignal) => TEST_TURNSTILE_TOKEN);
  const client = new AskfolioClient({
    serviceUrl: SERVICE_URL,
    turnstile: { getToken },
    storage: store.store,
    fetch: service.fetch,
    ...rest,
  });
  return { client, service, store, getToken };
}

/** Lets pending promise callbacks and response handlers run. */
export async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A controllable promise. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
