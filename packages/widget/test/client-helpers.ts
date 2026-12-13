// Helpers of the headless client's tests: a Map-backed `SessionStore`, and a client built with
// `getToken`, that store and `fakeService` of helpers.ts as its `fetch` option (no global is
// stubbed: the client must use what it is given). Nothing reaches the network, Cloudflare or a
// real storage.
import { vi } from "vitest";
import { AskfolioClient, type AskfolioClientOptions, type SessionStore } from "../src/client.js";
import {
  fakeService,
  type Routes,
  SERVICE_URL,
  SESSION_OK,
  TEST_TURNSTILE_TOKEN,
} from "./helpers.js";

/** A session response that expires `inMs` from now. */
export function sessionBody(inMs = 2 * 3_600_000, token = SESSION_OK.token) {
  return { ...SESSION_OK, token, expiresAt: new Date(Date.now() + inMs).toISOString() };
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

/** A controllable promise. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
