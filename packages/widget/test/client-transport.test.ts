// Three cases of the client modules that the review of task 44's slice 2 probed by hand and found
// correct, with no committed test: `token()`, then `remove()`, then a new `token()` while the
// Turnstile script loads; concurrent `Session.create` calls sharing one request; a global `fetch`
// replaced after the modules were imported being the one used.
import { afterEach, describe, expect, test, vi } from "vitest";
import { AskfolioClient } from "../src/client.js";
import { checkHealth } from "../src/health.js";
import { Session } from "../src/session.js";
import { post } from "../src/stream.js";
import { TurnstileChallenge } from "../src/turnstile.js";
import { sessionBody } from "./client-helpers.js";
import {
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  SERVICE_URL,
  TEST_SITE_KEY,
  TEST_TURNSTILE_TOKEN,
} from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("client modules, cases left by the review of slice 2", () => {
  test("token(), remove(), then token() again while the script loads: only the second renders", async () => {
    const appended: HTMLScriptElement[] = [];
    vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      appended.push(...(nodes as HTMLScriptElement[]));
    });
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

  test("concurrent Session.create calls share one token and one request", async () => {
    const tokens = { token: vi.fn(async () => TEST_TURNSTILE_TOKEN), remove: vi.fn() };
    const fetcher = vi.fn(async () => jsonResponse(201, sessionBody()));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens, fetcher);
    const watch = vi.fn();
    const a = session.create(TEST_SITE_KEY, watch);
    const b = session.create(TEST_SITE_KEY, watch);
    expect(a).toBe(b);
    expect(session.pending).toBe(true);
    expect(await Promise.all([a, b])).toEqual([{ ok: true }, { ok: true }]);
    expect(tokens.token).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(session.pending).toBe(false);
    // Once settled, a new creation makes a new request.
    await session.create(TEST_SITE_KEY, watch);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("a global fetch replaced after import is the one the modules and the client use", async () => {
    const first = vi.fn(async () => jsonResponse(200, HEALTH_OK));
    vi.stubGlobal("fetch", first);
    const result = await checkHealth(SERVICE_URL, new AbortController().signal);
    expect(result?.state).toBe("idle");
    expect(first).toHaveBeenCalledTimes(1);

    const second = vi.fn(async () => jsonResponse(201, {}));
    vi.stubGlobal("fetch", second);
    await post(`${SERVICE_URL}/v1/chat`, "{}", null, 201, new AbortController().signal);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);

    // The client, constructed before the replacement, looks the global up at each request.
    const client = new AskfolioClient({
      serviceUrl: SERVICE_URL,
      turnstile: { getToken: async () => TEST_TURNSTILE_TOKEN },
      storage: "memory",
    });
    const third = vi.fn(async () => jsonResponse(200, HEALTH_OK));
    vi.stubGlobal("fetch", third);
    expect((await client.health()).status).toBe("available");
    expect(third).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
