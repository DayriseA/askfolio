// `resilientFetch` (docs/05 §2.4, §8): one immediate retry on a
// fresh connection for a connection-level error before any response byte, never after response
// bytes; the wall-clock gap detector renews the agent and logs `resumed`. Real sockets on
// 127.0.0.1 for the wire behaviour, a stubbed fetch for the error classification.

import type { AddressInfo } from "node:net";
import { createServer, type Server, type Socket } from "node:net";
import { FETCH_RETRY_WINDOW_MS } from "@askfolio/shared";
import { Agent, type Dispatcher } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectionFailureOf,
  createResilientFetch,
  type ResilientFetch,
} from "../../src/agent/resilient-fetch.js";

// The global `fetch` of Node, captured at import, before test/setup.ts stubs it for each test:
// these tests reach only their own server on 127.0.0.1, through the production path (Node's
// `fetch` with the dispatcher of `resilientFetch`).
const nodeFetch = globalThis.fetch;
const loopbackFetch: NonNullable<Parameters<typeof createResilientFetch>[0]>["fetch"] = (
  input,
  init,
) => nodeFetch(input, init as RequestInit);

const servers: Server[] = [];
const fetches: ResilientFetch[] = [];

afterEach(async () => {
  for (const fetch of fetches.splice(0)) fetch.stop();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

/** A raw TCP server: `onConnection` receives each socket and its 1-based number. */
async function rawServer(onConnection: (socket: Socket, n: number) => void) {
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    onConnection(socket, connections);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1/chat/completions`, connections: () => connections };
}

function respondOk(socket: Socket): void {
  socket.once("data", () => {
    socket.end(
      "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
    );
  });
}

/** A `createAgent` that counts the agents it creates (HTTP/1.1 undici agents by default). */
function countingAgents(create: () => Dispatcher = () => new Agent({ allowH2: false })) {
  let created = 0;
  return {
    createAgent: () => {
      created += 1;
      return create();
    },
    created: () => created,
  };
}

function resilient(options: Parameters<typeof createResilientFetch>[0] = {}): ResilientFetch {
  const created = createResilientFetch({
    every: () => () => undefined,
    fetch: loopbackFetch,
    ...options,
  });
  fetches.push(created);
  return created;
}

describe("the dead-socket retry", () => {
  it("retries exactly once, on a fresh connection, after ECONNRESET before any response byte", async () => {
    const server = await rawServer((socket, n) => {
      if (n === 1) socket.once("data", () => socket.resetAndDestroy());
      else respondOk(socket);
    });
    const agents = countingAgents();
    const fetch = resilient({ createAgent: agents.createAgent });
    const response = await fetch.fetch(server.url, { method: "POST", body: '{"a":1}' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(server.connections()).toBe(2);
    expect(agents.created()).toBe(2);
  });

  it("gives up after the one retry when the connection dies again", async () => {
    const server = await rawServer((socket) => socket.once("data", () => socket.resetAndDestroy()));
    const fetch = resilient();
    await expect(fetch.fetch(server.url, { method: "POST", body: "{}" })).rejects.toThrow();
    expect(server.connections()).toBe(2);
  });

  it("never retries once response bytes arrived", async () => {
    const server = await rawServer((socket) => {
      socket.once("data", () => {
        socket.write(
          "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 1000\r\n\r\ndata: partial",
        );
        setTimeout(() => socket.resetAndDestroy(), 20);
      });
    });
    const agents = countingAgents();
    const fetch = resilient({ createAgent: agents.createAgent });
    const response = await fetch.fetch(server.url, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
    expect(server.connections()).toBe(1);
    expect(agents.created()).toBe(1);
  });

  it("goes through the dedicated agent, not the global dispatcher", async () => {
    const server = await rawServer((socket) => respondOk(socket));
    const dispatchers: Dispatcher[] = [];
    const fetch = resilient({
      fetch: (input, init) => {
        dispatchers.push(init.dispatcher);
        return nodeFetch(input, init as RequestInit);
      },
    });
    expect((await fetch.fetch(server.url)).status).toBe(200);
    expect(dispatchers).toHaveLength(1);
    expect(dispatchers[0]?.constructor.name).toBe("Agent");
  });
});

describe("which failures are retried", () => {
  const failure = (cause: Record<string, unknown>) =>
    Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("x"), cause) });

  /** `failAfterMs`: how long the stubbed request runs, on the injected clock, before it fails. */
  function stubbed(errors: unknown[], failAfterMs = 0) {
    let calls = 0;
    let clock = 1_000_000;
    const agents = countingAgents(
      () => ({ close: async () => undefined }) as unknown as Dispatcher,
    );
    const fetch = resilient({
      now: () => clock,
      createAgent: agents.createAgent,
      fetch: async () => {
        const error = errors[calls];
        calls += 1;
        clock += failAfterMs;
        if (error !== undefined) throw error;
        return new Response("ok");
      },
    });
    return { fetch, calls: () => calls, createdAgents: agents.created };
  }

  it.each([
    ["ECONNRESET", { code: "ECONNRESET" }],
    ["EPIPE", { code: "EPIPE" }],
    ["UND_ERR_SOCKET", { code: "UND_ERR_SOCKET" }],
    ["UND_ERR_CLOSED", { code: "UND_ERR_CLOSED" }],
    ["ETIMEDOUT during connect", { code: "ETIMEDOUT", syscall: "connect" }],
    ["UND_ERR_CONNECT_TIMEOUT", { code: "UND_ERR_CONNECT_TIMEOUT" }],
  ])("retries %s once", async (_, cause) => {
    const { fetch, calls, createdAgents } = stubbed([failure(cause)]);
    expect((await fetch.fetch("http://x/", { method: "POST", body: "{}" })).status).toBe(200);
    expect(calls()).toBe(2);
    expect(createdAgents()).toBe(2);
  });

  it.each([
    ["ECONNREFUSED", failure({ code: "ECONNREFUSED" })],
    ["ETIMEDOUT outside connect", failure({ code: "ETIMEDOUT", syscall: "read" })],
    ["an HTTP-level error", new Error("bad request")],
  ])("does not retry %s", async (_, error) => {
    const { fetch, calls } = stubbed([error]);
    await expect(fetch.fetch("http://x/", { method: "POST", body: "{}" })).rejects.toBe(error);
    expect(calls()).toBe(1);
  });

  it("retries a dead connection that failed within FETCH_RETRY_WINDOW_MS of the start", async () => {
    expect(FETCH_RETRY_WINDOW_MS).toBe(2000);
    const { fetch, calls } = stubbed([failure({ code: "ECONNRESET" })], FETCH_RETRY_WINDOW_MS);
    expect((await fetch.fetch("http://x/", { method: "POST", body: "{}" })).status).toBe(200);
    expect(calls()).toBe(2);
  });

  it("never resends a request whose connection died after the window: the upstream may be processing it", async () => {
    const error = failure({ code: "ECONNRESET" });
    const { fetch, calls, createdAgents } = stubbed([error], FETCH_RETRY_WINDOW_MS + 1);
    await expect(fetch.fetch("http://x/", { method: "POST", body: "{}" })).rejects.toBe(error);
    expect(calls()).toBe(1);
    expect(createdAgents()).toBe(1);
  });

  it("retries a connect timeout whatever its duration: the request was never sent", async () => {
    const { fetch, calls } = stubbed([failure({ code: "UND_ERR_CONNECT_TIMEOUT" })], 10_000);
    expect((await fetch.fetch("http://x/", { method: "POST", body: "{}" })).status).toBe(200);
    expect(calls()).toBe(2);
  });

  it("does not retry an aborted request or a stream body", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const first = stubbed([failure({ code: "ECONNRESET" })]);
    await expect(first.fetch.fetch("http://x/", { signal: aborted.signal })).rejects.toThrow();
    expect(first.calls()).toBe(1);
    const second = stubbed([failure({ code: "ECONNRESET" })]);
    const body = new ReadableStream({ start: (controller) => controller.close() });
    await expect(
      second.fetch.fetch("http://x/", { method: "POST", body, duplex: "half" } as RequestInit),
    ).rejects.toThrow();
    expect(second.calls()).toBe(1);
  });

  it("finds the code in nested causes and aggregate errors", () => {
    expect(
      connectionFailureOf(
        new TypeError("fetch failed", {
          cause: new AggregateError([Object.assign(new Error("a"), { code: "ECONNRESET" })]),
        }),
      ),
    ).toBe("connection");
    expect(connectionFailureOf(new Error("plain"))).toBeNull();
    expect(connectionFailureOf("ECONNRESET")).toBeNull();
  });
});

describe("the wall-clock gap detector", () => {
  it("renews the agent and logs resumed after a gap of more than 30 s", () => {
    let now = 1_000_000;
    let tick: (() => void) | undefined;
    let intervalMs: number | undefined;
    const closed: number[] = [];
    let created = 0;
    const logger = { info: vi.fn() };
    const fetch = resilient({
      now: () => now,
      logger,
      every: (ms, callback) => {
        intervalMs = ms;
        tick = callback;
        return () => {
          tick = undefined;
        };
      },
      createAgent: () => {
        const id = ++created;
        return { close: async () => void closed.push(id) } as unknown as Dispatcher;
      },
    });
    const resumed = () =>
      logger.info.mock.calls.filter(([fields]) => fields.event === "resumed").map(([f]) => f);
    expect(intervalMs).toBe(5000);
    now += 5000;
    tick?.();
    now += 30_000;
    tick?.();
    expect(resumed()).toEqual([]);
    expect(created).toBe(1);
    now += 30_001;
    tick?.();
    expect(resumed()).toEqual([{ event: "resumed", gapMs: 30_001 }]);
    expect(created).toBe(2);
    expect(closed).toEqual([1]);
    fetch.stop();
    expect(tick).toBeUndefined();
    expect(closed).toEqual([1, 2]);
  });

  it("starts an unref'd interval by default, so it never keeps the process alive", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    const fetch = createResilientFetch();
    fetches.push(fetch);
    const timer = spy.mock.results[0]?.value as NodeJS.Timeout;
    expect(spy).toHaveBeenCalledWith(expect.any(Function), 5000);
    expect(timer.hasRef()).toBe(false);
    spy.mockRestore();
  });
});

describe("stop", () => {
  async function stopRightAfter(createAgent?: () => Dispatcher, h2 = false) {
    const errors: unknown[] = [];
    const record = (error: unknown) => errors.push(error);
    process.on("uncaughtException", record);
    process.on("unhandledRejection", record);
    const { createServer: createHttpServer } = await import("node:http");
    const { createServer: createH2Server } = await import("node:http2");
    const server = h2
      ? createH2Server((_, response) => response.end('{"ok":true}'))
      : createHttpServer((_, response) => response.end('{"ok":true}'));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      for (let i = 0; i < 5; i += 1) {
        const fetch = createResilientFetch({
          every: () => () => undefined,
          fetch: loopbackFetch,
          ...(createAgent === undefined ? {} : { createAgent }),
        });
        const response = await fetch.fetch(`http://127.0.0.1:${port}/decisions`, {
          method: "POST",
          body: "{}",
        });
        expect(await response.text()).toBe('{"ok":true}');
        fetch.stop();
        fetch.stop();
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      process.off("uncaughtException", record);
      process.off("unhandledRejection", record);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    return errors;
  }

  it("tolerates stop() right after a completed request, with the default agent", async () => {
    expect(await stopRightAfter()).toEqual([]);
  });

  it("tolerates stop() right after a completed HTTP/2 request", async () => {
    const { Agent } = await import("undici");
    // h2c through the top-level option: undici 8.12 does not pass `h2Options.useH2c` to its connector.
    const options = { allowH2: true, useH2c: true } as ConstructorParameters<typeof Agent>[0];
    const h2Agent = () => new Agent(options);
    expect(await stopRightAfter(h2Agent, true)).toEqual([]);
  });
});
