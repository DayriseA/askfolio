// Fixes of the task 20 review: every validation ledger row reaches `turns.finish` even when
// validation throws (rule 12); the stream bound is hard, so a client that stopped reading never
// holds the slot or the lease (docs/06 §4.7); a `message` that lands after the bound's `error` and
// `done` is not saved (docs/03 §5).
import { describe, expect, it, vi } from "vitest";
import { runChatTurn } from "../../src/chat/turn.js";
import { createLogger } from "../../src/logger.js";
import { type SseSink, SseWriter } from "../../src/sse/writer.js";
import type { JudgeClient } from "../../src/validation/index.js";
import { LogCapture, TEST_IP } from "../helpers.js";
import { viewOf } from "../tools/helpers.js";
import {
  chatHarness,
  chatRequest,
  eventOf,
  namesOf,
  postChat,
  sessionOf,
  T0,
  useChatSnapshot,
} from "./helpers.js";

const snapshot = useChatSnapshot();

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
      rubricVersion: "rubric-v1",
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

// Real time on purpose: the bound is the route's own timers over a real response stream that
// nobody reads, and fake timers would also stall the harness's I/O. So these tests get an explicit
// timeout well above their usual run time instead of the 5 s default (task 27b review: the slot
// test timed out at 5 s under full-suite load).
describe("hard stream bound", { timeout: 30_000 }, () => {
  it("the writer aborts a sink that never drains, settling every pending write", async () => {
    const sink = new StalledSink();
    const writer = new SseWriter(sink);
    const pending = writer.send("delta", { text: "x" });
    const done = writer.send("done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "error" });
    await writer.end(20);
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
    const response = await harness.app.request(
      "/v1/chat",
      chatRequest({ scope: "profile", message: "Hi" }, sessionOf().headers),
    );
    expect(response.status).toBe(200);
    // The body is never read.
    await vi.waitFor(async () => expect((await harness.tables()).question_log).toHaveLength(1), {
      timeout: 20_000,
    });
    await vi.waitFor(() => expect(harness.serviceState.slots.inFlight()).toBe(0), {
      timeout: 5000,
    });
    expect(harness.serviceState.holder.inFlightTurns()).toBe(0);
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
    expect(tables.conversations).toEqual([]);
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
    const running = runChatTurn(
      {
        config: harness.config,
        engine: harness.engine,
        holder: harness.serviceState.holder,
        clock: harness.clock,
        random: harness.serviceState.random,
        logger: createLogger("debug", new LogCapture()),
        deadlineMs: 30,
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
      },
      writer,
    );
    await arrived;
    // The deadline passes, then the bound queues its final events behind the held message.
    await new Promise((resolve) => setTimeout(resolve, 60));
    void writer.send("error", { code: "service_unavailable", message: "late" });
    void writer.send("done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "error" });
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
