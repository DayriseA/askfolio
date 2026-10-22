// Graceful shutdown (docs/03-api-contract.md §11, docs/06 §7): new POSTs refused, open requests
// finish, the server closes.
import { connect, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_ORIGIN,
  bearer,
  devEnv,
  send,
  startedService,
  TEST_SESSION_SECRET,
} from "./helpers.js";

function open(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => resolve(socket));
    socket.once("error", reject);
  });
}

describe("shutdown", () => {
  it("lets an open request finish, refuses new connections and then closes", async () => {
    const { service, log } = await startedService(
      devEnv({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET }),
    );
    const { Authorization } = bearer(TEST_SESSION_SECRET, Date.now());
    const socket = await open(service.port);
    let response = "";
    const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString("latin1");
    });
    socket.write(
      "POST /v1/chat HTTP/1.1\r\nHost: localhost\r\n" +
        `Origin: ${ALLOWED_ORIGIN}\r\nContent-Type: application/json\r\n` +
        `Authorization: ${Authorization}\r\n` +
        "Content-Length: 30\r\n\r\n" +
        '{"scope":"all",',
    );
    // Let the server start handling the request.
    await new Promise((resolve) => setTimeout(resolve, 50));

    let closed = false;
    const shutdown = service.shutdown("SIGTERM").then(() => {
      closed = true;
    });
    expect(service.isDraining()).toBe(true);
    await expect(send(service.port)).rejects.toThrow(/ECONNREFUSED/);
    expect(closed).toBe(false);

    socket.write('"message":"hi"}');
    await ended;
    await shutdown;
    expect(closed).toBe(true);
    expect(response.slice(0, 200)).toMatch(/^HTTP\/1\.1 503/);
    expect(response.toLowerCase()).toContain("connection: close");
    expect(log.events("shutdown_started")[0]?.reason).toBe("SIGTERM");
    expect(log.events("shutdown_complete")).toHaveLength(1);
  });

  it("closes idle kept-alive connections and resolves once", async () => {
    const { service } = await startedService(devEnv());
    const socket = await open(service.port);
    const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    socket.write("GET /v1/health HTTP/1.1\r\nHost: localhost\r\n\r\n");
    await new Promise((resolve) => socket.once("data", resolve));
    const first = service.shutdown("SIGTERM");
    expect(service.shutdown("SIGTERM")).toBe(first);
    await first;
    await ended;
  });
});
