// The stream and health as client modules: why a stream ended (`done`, `aborted`, or
// dropped as `stalled`, `closed` or `invalid`), why health says `unavailable`, the optional
// `fetcher` used in place of the global `fetch`, and the global looked up at each request. The
// global `fetch` of test/setup.ts fails any test that calls it unstubbed, so a passing fetcher
// test also proves the global was not used.
import { describe, expect, test, vi } from "vitest";
import { AskfolioClient } from "../src/client.js";
import { checkHealth } from "../src/health.js";
import { isDropped, post, postJson, readStream, type StreamEnd } from "../src/stream.js";
import {
  controlledSse,
  HEALTH_OK,
  jsonResponse,
  SERVICE_URL,
  sseResponse,
  TEST_SITE_KEY,
  TEST_TURNSTILE_TOKEN,
} from "./helpers.js";

const DONE = 'event: done\ndata: {"turnId":"t_1","status":"ok"}\n\n';
const DELTA = 'event: delta\ndata: {"text":"Hi"}\n\n';

function read(response: Response, signal = new AbortController().signal, stallMs?: number) {
  const names: string[] = [];
  const end = readStream(response, (event) => names.push(event.event), signal, stallMs);
  return { end, names };
}

describe("readStream end reasons", () => {
  test("done after the done event", async () => {
    const { end, names } = read(sseResponse([DELTA, DONE]));
    expect(await end).toBe("done");
    expect(names).toEqual(["delta", "done"]);
  });

  test("closed when the body ends before done, or there is no body", async () => {
    expect(await read(sseResponse([DELTA])).end).toBe("closed");
    expect(await read(new Response(null, { status: 200 })).end).toBe("closed");
  });

  test("closed when the body fails", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(DELTA));
        controller.error(new Error("connection reset"));
      },
    });
    expect(await read(new Response(body)).end).toBe("closed");
  });

  test("invalid on a known event with an unusable payload; unknown events are ignored", async () => {
    const unknown = 'event: future\ndata: {"x":1}\n\n';
    const { end, names } = read(sseResponse([unknown, DELTA, 'event: delta\ndata: {"t":1}\n\n']));
    expect(await end).toBe("invalid");
    expect(names).toEqual(["delta"]);
  });

  test("stalled when an open body stays silent for the stall delay", async () => {
    const { end, names } = read(sseResponse([DELTA], true), undefined, 20);
    expect(await end).toBe("stalled");
    expect(names).toEqual(["delta"]);
  });

  test("not stalled while keepalives come within the stall delay, however long no event comes", async () => {
    const sse = controlledSse();
    const { end, names } = read(sse.response, undefined, 100);
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      sse.push(": keepalive\n\n");
    }
    sse.push(DONE);
    expect(await end).toBe("done");
    expect(names).toEqual(["done"]);
  });

  test("aborted when the signal aborts", async () => {
    const controller = new AbortController();
    const { end } = read(sseResponse([DELTA], true), controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(await end).toBe("aborted");
  });

  test("isDropped: stalled, closed and invalid, not done or aborted", () => {
    const ends: StreamEnd[] = ["done", "aborted", "stalled", "closed", "invalid"];
    expect(ends.filter(isDropped)).toEqual(["stalled", "closed", "invalid"]);
  });
});

describe("the optional fetcher", () => {
  test("post and postJson call it as a plain function, with the request", async () => {
    const thisValues: unknown[] = [];
    const fetcher = vi.fn(function (this: unknown, _url: unknown, _init?: RequestInit) {
      thisValues.push(this);
      return Promise.resolve(jsonResponse(201, {}));
    });
    const signal = new AbortController().signal;
    const json = await postJson(`${SERVICE_URL}/v1/sessions`, { a: 1 }, null, 201, signal, fetcher);
    expect(json !== "aborted" && json.ok).toBe(true);
    const form = new FormData();
    form.append("file", new Blob(["%PDF-"]), "offer.pdf");
    await post(`${SERVICE_URL}/v1/job-offer`, form, "tok", 201, signal, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(thisValues).toEqual([undefined, undefined]);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(`${SERVICE_URL}/v1/sessions`);
    expect(init).toMatchObject({ method: "POST", body: '{"a":1}', signal, credentials: "omit" });
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("Authorization")).toBe(
      "Bearer tok",
    );
  });

  test("a fetcher that rejects is a network failure", async () => {
    const fetcher = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const result = await postJson(
      SERVICE_URL,
      {},
      null,
      200,
      new AbortController().signal,
      fetcher,
    );
    expect(result).toEqual({ ok: false, failure: { kind: "network" } });
  });

  test("checkHealth calls it with a GET", async () => {
    const fetcher = vi.fn((_url: unknown, _init?: RequestInit) =>
      Promise.resolve(jsonResponse(200, HEALTH_OK)),
    );
    const result = await checkHealth(SERVICE_URL, new AbortController().signal, 5000, fetcher);
    expect(result).toMatchObject({ state: "idle", siteKey: TEST_SITE_KEY, reason: null });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${SERVICE_URL}/v1/health`);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "GET", cache: "no-store" });
  });
});

describe("the global fetch", () => {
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

describe("health reasons", () => {
  const signal = new AbortController().signal;
  const health = (respond: () => Promise<Response>, timeoutMs = 5000) =>
    checkHealth(SERVICE_URL, signal, timeoutMs, vi.fn(respond));

  test("available and budget exhausted have no reason", async () => {
    expect(await health(async () => jsonResponse(200, HEALTH_OK))).toMatchObject({
      state: "idle",
      reason: null,
    });
    const exhausted = await health(async () =>
      jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
    );
    expect(exhausted).toMatchObject({ state: "budget-exhausted", reason: null });
  });

  test("each cause of unavailable has its reason", async () => {
    const unavailable = (reason: string) => ({ state: "unavailable", siteKey: null, reason });
    expect(await health(() => Promise.reject(new TypeError("offline")))).toMatchObject(
      unavailable("network"),
    );
    expect(await health(async () => jsonResponse(500, {}))).toMatchObject(
      unavailable("http_status"),
    );
    expect(await health(async () => jsonResponse(200, { budget: "ok" }))).toMatchObject(
      unavailable("bad_response"),
    );
    expect(await health(async () => new Response("not json", { status: 200 }))).toMatchObject(
      unavailable("bad_response"),
    );
    const never = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    expect(await checkHealth(SERVICE_URL, signal, 20, vi.fn(never))).toMatchObject(
      unavailable("timeout"),
    );
  });

  test("no snapshot: unavailable, and the answer's site key is kept", async () => {
    const result = await health(async () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }));
    expect(result).toMatchObject({
      state: "unavailable",
      siteKey: TEST_SITE_KEY,
      reason: "no_snapshot",
    });
  });

  test("aborted by the caller: null", async () => {
    const controller = new AbortController();
    const pending = checkHealth(
      SERVICE_URL,
      controller.signal,
      5000,
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      ),
    );
    controller.abort();
    expect(await pending).toBeNull();
  });
});
