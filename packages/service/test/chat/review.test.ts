// Chat turns at their edges: every validation ledger row reaches `turns.finish` even when
// validation throws (rule 12); the stream bound is hard, so a client that stopped reading never
// holds the slot or the lease (docs/06 §4.7); a `message` that lands after the bound's `error` and
// `done` is not saved (docs/03 §5). These tests run on fake timers, and the bound closes
// the socket of a response it aborted.
import { EventEmitter } from "node:events";
import { fixtureProjects } from "@askfolio/shared/node";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runChatTurn } from "../../src/chat/turn.js";
import { createLogger } from "../../src/logger.js";
import {
  openSseStream,
  type SseResponse,
  type SseSink,
  type SseSocket,
  SseWriter,
} from "../../src/sse/writer.js";
import type { JudgeClient } from "../../src/validation/index.js";
import { LogCapture, TEST_IP } from "../helpers.js";
import { useFixtureSnapshot, viewOf } from "../tools/helpers.js";
import { chatHarness, chatRequest, eventOf, namesOf, postChat, sessionOf, T0 } from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

/** A sink whose writes never complete until it is aborted (a client that stopped reading). */
class StalledSink implements SseSink {
  readonly writes: string[] = [];
  aborted = false;
  closed = false;
  readonly #listeners: (() => void)[] = [];
  readonly #pending: (() => void)[] = [];
  write(input: string): Promise<unknown> {
    if (this.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.#pending.push(() => {
        resolve();
      });
      void input;
    });
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  abort(): void {
    this.aborted = true;
    for (const settle of this.#pending.splice(0)) settle();
    for (const listener of this.#listeners) listener();
  }
  onAbort(listener: () => void): void {
    this.#listeners.push(listener);
  }
}

describe("validation ledger rows", () => {
  it("records the rows produced before validate throws", async () => {
    let calls = 0;
    const judge: JudgeClient = {
      model: "gpt-6-luna",
      rubricVersion: "rubric-v4",
      judge: async () => {
        calls += 1;
        if (calls > 1) throw new Error("judge bug");
        return {
          ok: true,
          probability: 0.95,
          call: { model: "gpt-6-luna", attempts: 1, chars: 90 },
        };
      },
    };
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "A prose description of the invoicing." }],
      judge,
      rewrites: ["Another prose description."],
    });
    const { events } = await postChat(harness, { scope: "project:demo-private", message: "How?" });
    expect(namesOf(events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("internal_error");
    expect(harness.generateCalls).toHaveLength(1);
    const tables = await harness.tables();
    expect(tables.spend_ledger.map((row) => row.kind).sort()).toEqual([
      "agent",
      "judge",
      "rewrite",
    ]);
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
  });
});

/** A socket that records its idle timeout and whether it was destroyed. */
class FakeSocket implements SseSocket {
  /** The idle timeout set last (0: none), and its listener. */
  idleMs = 0;
  listener: (() => void) | null = null;
  destroyed = 0;
  setTimeout(ms: number, onTimeout?: () => void): void {
    this.idleMs = ms;
    if (ms > 0 && onTimeout !== undefined) this.listener = onTimeout;
    if (ms === 0 && onTimeout === this.listener) this.listener = null;
  }
  off(event: "timeout", listener: () => void): void {
    if (event === "timeout" && listener === this.listener) this.listener = null;
  }
  destroy(): void {
    this.destroyed += 1;
  }
}

/** A Node response whose last bytes leave the process when the test says so. */
class FakeResponse extends EventEmitter implements SseResponse {
  writableFinished = false;
  destroyed = false;
  /** `true` once the ended stream waits for the response to finish. */
  get waited(): boolean {
    return this.listenerCount("finish") === 1 && this.listenerCount("close") === 1;
  }
  finish(): void {
    this.writableFinished = true;
    this.emit("finish");
  }
}

const TURN_ID = "t_AAAAAAAAAAAAAAAAAAAAAA";

/** An app whose one route streams `run` under a bound, with the given socket and response. */
function boundApp(
  run: (writer: SseWriter) => Promise<void>,
  options: { ms: number; flushMs: number; socket: SseSocket; response: SseResponse | null },
): Hono {
  const app = new Hono();
  app.post("/s", (c) =>
    openSseStream(c, run, {
      bound: {
        ms: options.ms,
        flushMs: options.flushMs,
        onExpire: (writer) => void writer.send("done", { turnId: TURN_ID, status: "error" }),
      },
      socket: options.socket,
      response: options.response,
    }),
  );
  return app;
}

// Deterministic: the timers of the bound, the turn deadline and the final flush are fake, so the
// order in which they fire never depends on the scheduling of a loaded machine. On real time,
// under full-suite load, the turn deadline (30 ms) of the last test can pass before its turn
// reaches `message`, and the test would wait for a `message` that never comes.
describe("hard stream bound", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the writer aborts a sink that never drains, settling every pending write", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const sink = new StalledSink();
    const writer = new SseWriter(sink);
    const pending = writer.send("delta", { text: "x" });
    const done = writer.send("done", { turnId: TURN_ID, status: "error" });
    const ending = writer.end(20);
    await vi.advanceTimersByTimeAsync(19);
    expect(sink.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await ending;
    expect(sink.aborted).toBe(true);
    expect(await pending).toBe(false);
    expect(await done).toBe(false);
    // The service aborted the response: this is not a client disconnect.
    expect(writer.signal.aborted).toBe(true);
    expect(writer.disconnected).toBe(false);
  });

  it("frees the slot and the lease when the client never reads the stream", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "An answer nobody reads." }],
      chatOptions: { deadlineMs: 30, graceMs: 60, flushMs: 20 },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const response = await harness.app.request(
      "/v1/chat",
      chatRequest({ scope: "profile", message: "Hi" }, sessionOf().headers),
    );
    expect(response.status).toBe(200);
    // The body is never read. Nothing frees the turn before the bound (70 ms) and its flush.
    await vi.advanceTimersByTimeAsync(89);
    expect(harness.serviceState.slots.inFlight()).toBe(1);
    expect((await harness.tables()).question_log).toEqual([]);
    // The flush passes: the response is aborted, every pending write settles, the turn finishes.
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(async () => expect((await harness.tables()).question_log).toHaveLength(1));
    await vi.waitFor(() => expect(harness.serviceState.slots.inFlight()).toBe(0));
    expect(harness.serviceState.holder.inFlightTurns()).toBe(0);
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
    expect(tables.conversations).toEqual([]);
  });

  it("destroys the socket when the bound aborts a response nobody reads", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const socket = new FakeSocket();
    const outgoing = new FakeResponse();
    let ran = false;
    const app = boundApp(
      async (writer) => {
        while (writer.open) await writer.send("delta", { text: "word " });
        ran = true;
      },
      { ms: 70, flushMs: 20, socket, response: outgoing },
    );
    const response = await app.request("/s", { method: "POST" });
    expect(response.status).toBe(200);
    expect(socket.idleMs).toBe(90);
    // The body is never read: the bound queues `done`, which cannot reach the client either.
    await vi.advanceTimersByTimeAsync(89);
    expect(socket.destroyed).toBe(0);
    expect(ran).toBe(false);
    // The flush passes: the response is aborted and its connection closed with it, at once,
    // instead of waiting for an idle timeout that the end of the stream would remove.
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.destroyed).toBe(1);
    await vi.waitFor(() => expect(ran).toBe(true));
    // Its socket is gone: `close` releases the idle timeout's listener.
    await vi.waitFor(() => expect(outgoing.waited).toBe(true));
    outgoing.emit("close");
    expect(socket.listener).toBeNull();
    expect(socket.destroyed).toBe(1);
  });

  it("keeps the idle timeout until the response's last bytes left the process", async () => {
    const socket = new FakeSocket();
    const outgoing = new FakeResponse();
    const app = boundApp(
      async (writer) => {
        await writer.send("done", { turnId: TURN_ID, status: "ok" });
      },
      { ms: 60_000, flushMs: 1000, socket, response: outgoing },
    );
    const response = await app.request("/s", { method: "POST" });
    expect(await response.text()).toContain("event: done");
    await vi.waitFor(() => expect(outgoing.waited).toBe(true));
    // The stream ended, but a client that stopped reading may still hold its last bytes: the idle
    // timeout of the whole bound still closes that socket.
    expect(socket.idleMs).toBe(61_000);
    expect(socket.listener).not.toBeNull();
    // They left: only the listener is removed, the timeout itself is Node's keep-alive by now.
    outgoing.finish();
    expect(socket.listener).toBeNull();
    expect(socket.idleMs).toBe(61_000);
    expect(socket.destroyed).toBe(0);
  });

  it("releases the idle timeout's listener when the response was destroyed before the end", async () => {
    const socket = new FakeSocket();
    const outgoing = new FakeResponse();
    let drop: () => void = () => undefined;
    const dropped = new Promise<void>((resolve) => {
      drop = resolve;
    });
    const app = boundApp(
      async (writer) => {
        // The client drops mid-stream: the response closes before the stream's end.
        await dropped;
        await writer.send("done", { turnId: TURN_ID, status: "ok" });
      },
      { ms: 60_000, flushMs: 1000, socket, response: outgoing },
    );
    const response = await app.request("/s", { method: "POST" });
    expect(socket.listener).not.toBeNull();
    outgoing.destroyed = true;
    outgoing.emit("close");
    drop();
    expect(await response.text()).toContain("event: done");
    // Its `close` was emitted already: nothing waits for it, the listener goes at the end.
    await vi.waitFor(() => expect(socket.listener).toBeNull());
    expect(outgoing.listenerCount("finish")).toBe(0);
    expect(outgoing.listenerCount("close")).toBe(0);
    expect(socket.destroyed).toBe(0);
  });

  it("removes the idle timeout at the end of a stream without a Node response", async () => {
    const socket = new FakeSocket();
    const app = boundApp(
      async (writer) => {
        await writer.send("done", { turnId: TURN_ID, status: "ok" });
      },
      { ms: 60_000, flushMs: 1000, socket, response: null },
    );
    const response = await app.request("/s", { method: "POST" });
    expect(socket.idleMs).toBe(61_000);
    expect(await response.text()).toContain("event: done");
    await vi.waitFor(() => expect(socket.idleMs).toBe(0));
    expect(socket.listener).toBeNull();
    expect(socket.destroyed).toBe(0);
  });

  it("does not save a turn whose message lands after the bound's error and done", async () => {
    const harness = await chatHarness(snapshot(), { steps: [{ text: "Jane builds tools." }] });
    const session = sessionOf();
    const ipHash = await harness.serviceState.ipHasher.hash(TEST_IP);
    const { admission, turn: lease } = await harness.serviceState.holder.admitTurn({
      now: T0,
      kind: "chat",
      session: { sessionId: session.sessionId, createdAt: T0, expiresAt: T0 + 7_200_000 },
      ipHash,
      conversationId: null,
      scope: "profile",
      limits: {
        maxTurnsPerConversation: 40,
        sessionMaxMessages: 120,
        rateSessionPerHour: 60,
        rateIpPerHour: 120,
        rateIpPerDay: 400,
        rateJobOfferPerSession: 5,
        rateJobOfferIpPerDay: 20,
      },
      budgetUsd: 2,
      reservedUsd: 0,
      visitorBudgetUsd: 1000,
    });
    if (!admission.ok || lease === null) throw new Error("not admitted");

    // A sink that takes every write at once, except `message`, held until the test releases it.
    const writes: string[] = [];
    let releaseMessage: () => void = () => undefined;
    let messageArrived: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      messageArrived = resolve;
    });
    const sink: SseSink = {
      aborted: false,
      closed: false,
      write: async (input) => {
        writes.push(input);
        if (input.startsWith("event: message")) {
          messageArrived();
          await new Promise<void>((resolve) => {
            releaseMessage = resolve;
          });
        }
      },
      close: async () => undefined,
      abort: () => undefined,
      onAbort: () => undefined,
    };
    const writer = new SseWriter(sink);
    // The deadline passes only when the test advances the fake clock of the timers. The scripted
    // model streams its chunks behind 0 ms timers: the clock advances 1 ms at a time until the
    // `message` write, far from the deadline.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const deadlineMs = 10_000;
    const running = runChatTurn(
      {
        config: harness.config,
        engine: harness.engine,
        holder: harness.serviceState.holder,
        clock: harness.clock,
        random: harness.serviceState.random,
        logger: createLogger("debug", new LogCapture()),
        deadlineMs,
      },
      {
        requestId: "req-1",
        turnId: "t_AAAAAAAAAAAAAAAAAAAAAA",
        startedAt: T0,
        view: viewOf(snapshot(), "profile"),
        message: "Who is Jane?",
        history: [],
        conversationId: "c_AAAAAAAAAAAAAAAAAAAAAA",
        newConversation: true,
        sessionId: session.sessionId,
        ipHash,
        lease,
        usage: () => ({}),
      },
      writer,
    );
    let messageWritten = false;
    let turnEnded = false;
    void arrived.then(() => {
      messageWritten = true;
    });
    const ended = (): void => {
      turnEnded = true;
    };
    void running.then(ended, ended);
    for (let ms = 0; !messageWritten && !turnEnded && ms < 1000; ms += 1) {
      await vi.advanceTimersByTimeAsync(1);
    }
    // A turn that ended without its `message` fails here instead of waiting for it.
    expect({ messageWritten, turnEnded }).toEqual({ messageWritten: true, turnEnded: false });
    // The deadline passes, then the bound queues its final events behind the held message.
    await vi.advanceTimersByTimeAsync(deadlineMs);
    void writer.send("error", { code: "service_unavailable", message: "late" });
    void writer.send("done", { turnId: TURN_ID, status: "error" });
    releaseMessage();
    await running;
    lease.release();

    const names = writes.map((write) => write.split("\n")[0]);
    expect(names.slice(-3)).toEqual(["event: message", "event: error", "event: done"]);
    expect(names).not.toContain("event: sources");
    const tables = await harness.tables();
    expect(tables.conversations).toEqual([]);
    expect(tables.conversation_messages).toEqual([]);
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
  });
});
