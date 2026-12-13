// The HTTP caller against a fake `fetch` (docs/05 §8.5): a connection error,
// HTTP 5xx, a timeout, a refusal by the deployment and `state_unauthorized` are
// `StateUnavailableError`; an argument-validation or handler error is `StateFunctionError`;
// neither carries the secret or an argument value. No request leaves the process.
import { RedactedString, utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { stateFunctions } from "../src/convex-functions.js";
import { ConvexStateStore } from "../src/convex-store.js";
import { StateFunctionError, StateUnavailableError } from "../src/errors.js";
import { createHttpCaller } from "../src/http-caller.js";
import { finishInput, spendCounter, T0, T0_DAY } from "./conformance/harness.js";

const URL = "https://happy-otter-123.eu-west-1.convex.cloud";
const SECRET = "http-test-secret-0123456789-abcdefghijk";
/** A visitor message that must never appear in an error. */
const QUESTION = "SENSITIVE-QUESTION-TEXT";

type Sent = { url: string; body: Record<string, unknown>; signal: AbortSignal | null };

function fakeFetch(respond: (request: Sent) => Response | Promise<Response>) {
  const requests: Sent[] = [];
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const request: Sent = {
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      signal: init?.signal ?? null,
    };
    requests.push(request);
    return respond(request);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const success = (value: unknown) => json(200, { status: "success", value, logLines: [] });
/** A function failure, as a deployment sends it: HTTP 200 (seen live) or 560. */
const failure = (errorMessage: string, errorData?: unknown, status = 200) =>
  json(status, {
    status: "error",
    errorMessage,
    ...(errorData === undefined ? {} : { errorData }),
    logLines: [],
  });

function store(fetch: typeof globalThis.fetch, timeoutMs = 1000) {
  return new ConvexStateStore({
    caller: createHttpCaller({ url: URL, timeoutMs, fetch }),
    secret: new RedactedString(SECRET),
  });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

/** The error, its message and its own properties never quote the secret or the arguments. */
function expectNoLeak(error: unknown): void {
  const text = `${String(error)} ${(error as Error).message} ${JSON.stringify(error)} ${(error as Error).stack ?? ""}`;
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(QUESTION);
}

const finish = () =>
  finishInput({ now: T0, conversation: 1, messages: { user: QUESTION, assistant: "answer" } });

describe("successful calls", () => {
  test("a query and a mutation reach their endpoints with the secret and the arguments", async () => {
    const { fetch, requests } = fakeFetch((request) =>
      request.url.endsWith("/api/query")
        ? success({ day: "2026-10-20", totalUsd: 0.5, exhausted: false })
        : success({
            budget: { day: "2026-10-20", totalUsd: 0, exhausted: false },
            questionLogId: "q1",
            visitorSpend: spendCounter(1, T0_DAY, 0),
          }),
    );
    const client = store(fetch);
    expect(await client.budgetState(utcDayOf(T0))).toEqual({
      day: "2026-10-20",
      totalUsd: 0.5,
      exhausted: false,
    });
    expect((await client.finishTurn(finish())).questionLogId).toBe("q1");
    expect(requests.map((request) => request.url)).toEqual([
      `${URL}/api/query`,
      `${URL}/api/mutation`,
    ]);
    expect(requests.map((request) => request.body.path)).toEqual(["spend:budget", "turns:finish"]);
    for (const request of requests) {
      const [args] = request.body.args as [Record<string, unknown>];
      expect(args.secret).toBe(SECRET);
      expect(request.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("strings are made well formed before they are sent", async () => {
    const { fetch, requests } = fakeFetch(() =>
      success({
        budget: { day: "2026-10-20", totalUsd: 0, exhausted: false },
        questionLogId: "q1",
        visitorSpend: spendCounter(1, T0_DAY, 0),
      }),
    );
    await store(fetch).finishTurn(
      finishInput({ now: T0, conversation: 1, messages: { user: "a\uD800b", assistant: "c" } }),
    );
    const [args] = (requests[0] as Sent).body.args as [{ messages: { user: string } }];
    expect(args.messages.user).toBe("a�b");
  });

  test("an unexpected result shape is a handler error", async () => {
    const { fetch } = fakeFetch(() => success({ day: "nope" }));
    const error = await rejection(store(fetch).budgetState(utcDayOf(T0)));
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("handler_error");
  });
});

describe("failures that switch to degraded mode: StateUnavailableError", () => {
  const cases: [string, () => Response | Promise<Response>, string][] = [
    [
      "a connection error",
      () => Promise.reject(new TypeError(`fetch failed ${SECRET}`)),
      "transport",
    ],
    ["HTTP 500", () => new Response(`boom ${QUESTION}`, { status: 500 }), "transport"],
    ["HTTP 502", () => new Response("bad gateway", { status: 502 }), "transport"],
    ["HTTP 503", () => new Response("unavailable", { status: 503 }), "transport"],
    ["HTTP 400", () => json(400, { code: "BadRequest", message: QUESTION }), "refused"],
    ["HTTP 401", () => json(401, { code: "Unauthenticated" }), "refused"],
    ["HTTP 403 (a disabled deployment)", () => json(403, { code: "Forbidden" }), "refused"],
    [
      "HTTP 404 (an unknown deployment)",
      () => new Response("not found", { status: 404 }),
      "refused",
    ],
    ["HTTP 429 (a cap reached)", () => new Response("too many", { status: 429 }), "refused"],
    ["a success that is not JSON", () => new Response("<html>", { status: 200 }), "refused"],
    [
      "the guard's state_unauthorized",
      () => failure(`[Request ID: 1] Server Error ${SECRET}`, { code: "state_unauthorized" }),
      "unauthorized",
    ],
    [
      "the guard's state_unauthorized with HTTP 560",
      () => failure("Server Error", { code: "state_unauthorized" }, 560),
      "unauthorized",
    ],
    [
      "a function the deployment does not have (functions not deployed)",
      () => failure("Server Error\nCould not find public function for 'turns:finish'"),
      "refused",
    ],
  ];
  test.each(cases)("%s", async (_name, respond, reason) => {
    const { fetch } = fakeFetch(respond);
    const error = await rejection(store(fetch).finishTurn(finish()));
    expect(error).toBeInstanceOf(StateUnavailableError);
    expect((error as StateUnavailableError).reason).toBe(reason);
    expect((error as StateUnavailableError).operation).toBe("finishTurn");
    expectNoLeak(error);
  });

  test("a call that exceeds the timeout", async () => {
    const { fetch } = fakeFetch(
      (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => reject(request.signal?.reason));
        }),
    );
    const started = Date.now();
    const error = await rejection(store(fetch, 50).finishTurn(finish()));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error).toBeInstanceOf(StateUnavailableError);
    expect((error as StateUnavailableError).reason).toBe("timeout");
    expectNoLeak(error);
  });

  test("an operation with its own deadline gets it; the others keep the call timeout", async () => {
    const { fetch } = fakeFetch(
      (request) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve(success({ day: utcDayOf(T0), totalUsd: 0, exhausted: false })),
            150,
          );
          request.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(request.signal?.reason);
          });
        }),
    );
    const client = new ConvexStateStore({
      caller: createHttpCaller({
        url: URL,
        timeoutMs: 50,
        operationTimeoutsMs: { replayDegraded: 2000 },
        fetch,
      }),
      secret: new RedactedString(SECRET),
    });
    const replayed = await client.replayDegraded({
      now: T0,
      spend: [],
      counters: [],
      revokedSessions: [],
    });
    expect(replayed.totalUsd).toBe(0);
    const error = await rejection(client.budgetState(utcDayOf(T0)));
    expect((error as StateUnavailableError).reason).toBe("timeout");
    expect(() =>
      createHttpCaller({ url: URL, timeoutMs: 50, operationTimeoutsMs: { replayDegraded: 0 } }),
    ).toThrow(RangeError);
  });

  test("a body that stalls past the timeout", async () => {
    const { fetch } = fakeFetch((request) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"status":'));
          request.signal?.addEventListener("abort", () => controller.error(request.signal?.reason));
        },
      });
      return new Response(body, { status: 200 });
    });
    const error = await rejection(store(fetch, 50).ping());
    expect(error).toBeInstanceOf(StateUnavailableError);
    expect((error as StateUnavailableError).reason).toBe("timeout");
  });

  test("without an injected fetch, the global one is used (here it refuses the network)", async () => {
    const client = new ConvexStateStore({
      caller: createHttpCaller({ url: URL, timeoutMs: 1000 }),
      secret: new RedactedString(SECRET),
    });
    const error = await rejection(client.ping());
    expect(error).toBeInstanceOf(StateUnavailableError);
    expect((error as StateUnavailableError).reason).toBe("transport");
  });
});

describe("failures that do not switch: StateFunctionError", () => {
  const cases: [string, () => Response, string][] = [
    [
      "an argument-validation error",
      () =>
        failure(
          `[Request ID: 1] Server Error\nArgumentValidationError: Object contains extra field \`x\` that is not in the validator.\n\nObject: {secret: "${SECRET}", question: "${QUESTION}"}`,
        ),
      "invalid_argument",
    ],
    [
      "an argument-validation error with HTTP 560",
      () => failure("ArgumentValidationError: Value does not match validator.", undefined, 560),
      "invalid_argument",
    ],
    ["a handler exception", () => failure("[Request ID: 2] Server Error"), "handler_error"],
    [
      "a handler exception with HTTP 560",
      () => failure("Uncaught Error: boom", undefined, 560),
      "handler_error",
    ],
    [
      "a handler's invalid_argument",
      () => failure("Server Error", { code: "invalid_argument" }),
      "invalid_argument",
    ],
    [
      "a handler's not_found",
      () => failure("Server Error", { code: "not_found" }),
      "handler_error",
    ],
    [
      "a return-value validation error",
      () => failure("ReturnsValidationError: bad"),
      "handler_error",
    ],
  ];
  test.each(cases)("%s", async (_name, respond, reason) => {
    const { fetch } = fakeFetch(respond);
    const error = await rejection(store(fetch).finishTurn(finish()));
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe(reason);
    expectNoLeak(error);
  });

  test("an argument the client cannot encode fails before any request", async () => {
    const { fetch, requests } = fakeFetch(() => success(null));
    const caller = createHttpCaller({ url: URL, timeoutMs: 1000, fetch });
    const error = await rejection(
      caller.mutation(stateFunctions.dailySalt, {
        day: "2026-10-20",
        candidate: new Uint8Array(32) as unknown as ArrayBuffer,
        secret: SECRET,
      }),
    );
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("invalid_argument");
    expect(requests).toEqual([]);
  });

  test("an input refused by the shared schema is never sent", async () => {
    const { fetch, requests } = fakeFetch(() => success(null));
    const error = await rejection(
      store(fetch).finishTurn({
        ...finish(),
        questionLog: { ...finish().questionLog, ip_hash: "10.0.0.1" },
      } as never),
    );
    expect(error).toBeInstanceOf(StateFunctionError);
    expect((error as StateFunctionError).reason).toBe("invalid_argument");
    expect(requests).toEqual([]);
  });
});

test("the timeout must be a positive integer", () => {
  expect(() => createHttpCaller({ url: URL, timeoutMs: 0 })).toThrow(RangeError);
  expect(() => createHttpCaller({ url: URL, timeoutMs: 1.5 })).toThrow(RangeError);
});
