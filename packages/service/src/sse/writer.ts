// The SSE transport of the agent routes (docs/03-api-contract.md §8.1, docs/06 §4.7): a thin layer
// over Hono's `streamSSE` helper (S09 answer) that writes the bytes of §8.1 exactly.
//
// - Headers when the stream opens, before any agent work: `Content-Type: text/event-stream;
//   charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`; the route
//   adds the CORS headers. No compression middleware runs on these routes.
// - The first bytes are the comment `: open` and a blank line; `: keepalive` follows every 15 s
//   (`keepalive.ts`) while the stream is open.
// - Each event is `encodeSseEvent` of `@askfolio/shared`: `event: <name>\ndata: <one-line
//   JSON>\n\n`, its payload checked against the shared schema first; never `id:` nor `retry:`
//   (Hono's `writeSSE` is not used, so its framing never applies).
// - `done` is the last event: once it is queued nothing else is written, and the body ends.
// - Writes are serialised and awaited, which gives backpressure: a write resolves when the
//   response stream took the bytes, so a slow client slows the turn's event loop instead of
//   growing a buffer. A write after the client went away resolves `false` (Hono's stream swallows
//   the error); the disconnect is detected with `stream.onAbort` and exposed as `signal`.
import {
  encodeSseEvent,
  SSE_EVENT_SCHEMAS,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_OPEN_COMMENT,
  type SseEventName,
  type SsePayloads,
} from "@askfolio/shared";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { startKeepalive } from "./keepalive.js";

/** The stream headers of docs/03 §8.1 (the CORS headers are added by the route). */
export const SSE_RESPONSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
});

/** What the writer needs of Hono's `SSEStreamingApi`. */
export type SseSink = {
  write(input: string): Promise<unknown>;
  close(): Promise<void>;
  onAbort(listener: () => void | Promise<void>): void;
  readonly aborted: boolean;
  readonly closed: boolean;
};

/** The reason of `SseWriter.signal`: the client went away. */
export class ClientDisconnectedError extends Error {
  override readonly name = "ClientDisconnectedError";
  constructor() {
    super("the client disconnected");
  }
}

export class SseWriter {
  readonly #sink: SseSink;
  readonly #disconnect = new AbortController();
  #queue: Promise<unknown> = Promise.resolve();
  /** Set once `done` is queued or the writer ended: nothing more is accepted. */
  #finished = false;

  constructor(sink: SseSink) {
    this.#sink = sink;
    sink.onAbort(() => {
      if (!this.#disconnect.signal.aborted) this.#disconnect.abort(new ClientDisconnectedError());
    });
  }

  /** Aborted when the client goes away (the response stream was cancelled). */
  get signal(): AbortSignal {
    return this.#disconnect.signal;
  }

  /** `true` while events may still be written. */
  get open(): boolean {
    return !this.#finished && !this.#sink.aborted && !this.#sink.closed;
  }

  /** `true` once `done` was queued or the writer ended. */
  get finished(): boolean {
    return this.#finished;
  }

  /** Writes a comment line (`: open`, `: keepalive`), already framed. */
  comment(framed: string): Promise<boolean> {
    if (this.#finished) return Promise.resolve(false);
    return this.#enqueue(framed);
  }

  /**
   * Writes one event; resolves `true` when the bytes were taken with the stream still open.
   * After `done` (or once the writer ended) nothing is written and it resolves `false`.
   */
  send<N extends SseEventName>(name: N, payload: SsePayloads[N]): Promise<boolean> {
    if (this.#finished) return Promise.resolve(false);
    const checked = SSE_EVENT_SCHEMAS[name].parse(payload) as SsePayloads[N];
    const framed = encodeSseEvent(name, checked);
    if (name === "done") this.#finished = true;
    return this.#enqueue(framed);
  }

  /** Ends the body once every queued write settled. Idempotent. */
  async end(): Promise<void> {
    this.#finished = true;
    await this.#queue.catch(() => undefined);
    if (!this.#sink.closed) await this.#sink.close();
  }

  #enqueue(framed: string): Promise<boolean> {
    const run = this.#queue.then(async () => {
      if (this.#sink.aborted || this.#sink.closed) return false;
      await this.#sink.write(framed);
      return !this.#sink.aborted && !this.#sink.closed;
    });
    this.#queue = run.catch(() => false);
    return run.catch(() => false);
  }
}

export type SseStreamOptions = {
  /** Interval of `: keepalive` (tests); 15 s by default. */
  readonly keepaliveMs?: number;
  /** Receives an error `run` let through; the stream still ends. */
  readonly onError?: (error: unknown) => void;
};

/**
 * Answers `c` with an SSE stream: headers at once, `: open`, keepalives, then `run`; the body ends
 * when `run` settles. `run` should not throw: an error it lets through is passed to `onError`.
 */
export function openSseStream(
  c: Context,
  run: (writer: SseWriter) => Promise<void>,
  options: SseStreamOptions = {},
): Response {
  const response = streamSSE(c, async (stream) => {
    const writer = new SseWriter(stream);
    const stopKeepalive = startKeepalive(writer, options.keepaliveMs ?? SSE_KEEPALIVE_INTERVAL_MS);
    try {
      await writer.comment(SSE_OPEN_COMMENT);
      await run(writer);
    } catch (error) {
      options.onError?.(error);
    } finally {
      stopKeepalive();
      await writer.end();
    }
  });
  for (const [name, value] of Object.entries(SSE_RESPONSE_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}
