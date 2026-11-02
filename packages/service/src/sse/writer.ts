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
// - The stream bound is hard (docs/06 §4.7): when it passes, the final `error` and `done` get
//   `SSE_ABORT_FLUSH_MS` to reach the client, then the response is aborted (`stream.abort()`),
//   which settles every pending write, so nothing waits for a client that stopped reading, and
//   the response's socket is destroyed. The socket also gets an idle timeout of the whole bound,
//   removed only once the response's last bytes left the process.
import {
  encodeSseEvent,
  SSE_ABORT_FLUSH_MS,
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
  /** Aborts the response: pending and later writes settle without being sent. */
  abort(): void;
  onAbort(listener: () => void | Promise<void>): void;
  readonly aborted: boolean;
  readonly closed: boolean;
};

/** The reason of `SseWriter.signal` when the client went away. */
export class ClientDisconnectedError extends Error {
  override readonly name = "ClientDisconnectedError";
  constructor() {
    super("the client disconnected");
  }
}

/** The reason of `SseWriter.signal` when the service aborted the response (the stream bound). */
export class StreamAbortedError extends Error {
  override readonly name = "StreamAbortedError";
  constructor() {
    super("the stream was aborted by the service");
  }
}

export class SseWriter {
  readonly #sink: SseSink;
  readonly #stopped = new AbortController();
  #queue: Promise<unknown> = Promise.resolve();
  /** Set once `done` is queued or the writer ended: nothing more is accepted. */
  #finished = false;
  #abortedByService = false;

  constructor(sink: SseSink) {
    this.#sink = sink;
    sink.onAbort(() => {
      if (this.#abortedByService || this.#stopped.signal.aborted) return;
      this.#stopped.abort(new ClientDisconnectedError());
    });
  }

  /** Aborted when the client goes away or the service aborts the response. */
  get signal(): AbortSignal {
    return this.#stopped.signal;
  }

  /** `true` when the client went away (not when the service aborted the response). */
  get disconnected(): boolean {
    const signal = this.#stopped.signal;
    return signal.aborted && signal.reason instanceof ClientDisconnectedError;
  }

  /** `true` when the service aborted the response (the stream bound), not the client. */
  get abortedByService(): boolean {
    const signal = this.#stopped.signal;
    return signal.aborted && signal.reason instanceof StreamAbortedError;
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

  /** Aborts the response at once: pending writes settle unsent, `signal` aborts. Idempotent. */
  abort(): void {
    this.#finished = true;
    if (this.#sink.aborted) return;
    this.#abortedByService = true;
    if (!this.#stopped.signal.aborted) this.#stopped.abort(new StreamAbortedError());
    this.#sink.abort();
  }

  /**
   * Ends the body once every queued write settled. With `flushMs`, a queue that has not settled by
   * then (a client that stopped reading) aborts the response instead. Idempotent.
   */
  async end(flushMs?: number): Promise<void> {
    this.#finished = true;
    const settled = this.#queue.then(
      () => true,
      () => true,
    );
    if (flushMs !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flushed = await Promise.race([
        settled,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), flushMs);
        }),
      ]);
      clearTimeout(timer);
      if (!flushed) {
        this.abort();
        return;
      }
    } else {
      await settled;
    }
    if (!this.#sink.closed && !this.#sink.aborted) await this.#sink.close();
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

/** The socket of the response, for its idle timeout (absent under `app.request()`). */
export type SseSocket = {
  setTimeout(ms: number, onTimeout?: () => void): unknown;
  off(event: "timeout", listener: () => void): unknown;
  destroy(): unknown;
};

/** The Node response, to know when its last bytes left the process (absent under `app.request()`). */
export type SseResponse = {
  readonly writableFinished: boolean;
  /** `true` once the response was destroyed (its `close` may have been emitted already). */
  readonly destroyed: boolean;
  once(event: "finish" | "close", listener: () => void): unknown;
  off(event: "finish" | "close", listener: () => void): unknown;
};

export type SseStreamBound = {
  /** When the bound passes, from the opening of the stream. */
  readonly ms: number;
  /** How long the final events may take to reach the client before the abort. */
  readonly flushMs?: number;
  /** Queues the final events (`error`, `done`) when the bound passes before `done`. */
  readonly onExpire: (writer: SseWriter) => void;
};

export type SseStreamOptions = {
  /** Interval of `: keepalive` (tests); 15 s by default. */
  readonly keepaliveMs?: number;
  /** Receives an error `run` let through; the stream still ends. */
  readonly onError?: (error: unknown) => void;
  /** The hard bound of the stream. */
  readonly bound?: SseStreamBound;
  /** The response's socket, given an idle timeout of the whole bound. */
  readonly socket?: SseSocket | null;
  /** The Node response: the idle timeout stays until its last bytes left the process. */
  readonly response?: SseResponse | null;
};

/**
 * Releases the socket's idle timeout once the stream ended, before the socket serves another
 * request. With the Node response, only once its last bytes left the process: until then a client
 * that stopped reading still holds them, and the idle timeout still closes its socket. Then only
 * the listener is removed, since Node has set the keep-alive timeout of the socket by then.
 */
function releaseIdleTimeout(
  socket: SseSocket | null,
  outgoing: SseResponse | null,
  onIdle: () => void,
): void {
  if (socket === null) return;
  if (outgoing === null) {
    socket.setTimeout(0, onIdle);
    return;
  }
  const release = (): void => {
    outgoing.off("finish", release);
    outgoing.off("close", release);
    socket.off("timeout", onIdle);
  };
  // A response that already finished or closed (the client dropped mid-stream) emits nothing more.
  if (outgoing.writableFinished || outgoing.destroyed) {
    release();
    return;
  }
  outgoing.once("finish", release);
  outgoing.once("close", release);
}

/**
 * Answers `c` with an SSE stream: headers at once, `: open`, keepalives, then `run`; the body ends
 * when `run` settles, or at the bound. `run` should not throw: an error it lets through is passed
 * to `onError`.
 */
export function openSseStream(
  c: Context,
  run: (writer: SseWriter) => Promise<void>,
  options: SseStreamOptions = {},
): Response {
  const response = streamSSE(c, async (stream) => {
    const writer = new SseWriter(stream);
    const stopKeepalive = startKeepalive(writer, options.keepaliveMs ?? SSE_KEEPALIVE_INTERVAL_MS);
    const bound = options.bound;
    const flushMs = bound?.flushMs ?? SSE_ABORT_FLUSH_MS;
    const socket = options.socket ?? null;
    const outgoing = options.response ?? null;
    let boundTimer: ReturnType<typeof setTimeout> | undefined;
    const onIdle = (): void => {
      socket?.destroy();
    };
    if (bound !== undefined) {
      boundTimer = setTimeout(() => {
        if (!writer.finished) bound.onExpire(writer);
        void writer.end(flushMs);
      }, bound.ms);
      boundTimer.unref?.();
      // A client that stops reading leaves the socket idle: it is closed past the whole bound.
      socket?.setTimeout(bound.ms + flushMs, onIdle);
      // The service aborts the response only when its last events could not reach the client: the
      // connection goes with it at once. Without this, the end of the stream below would remove
      // the idle timeout before it could fire, and the socket of a client that stopped reading
      // would stay open for as long as that client keeps it (task 28c).
      writer.signal.addEventListener(
        "abort",
        () => {
          if (writer.abortedByService) socket?.destroy();
        },
        { once: true },
      );
    }
    try {
      await writer.comment(SSE_OPEN_COMMENT);
      await run(writer);
    } catch (error) {
      options.onError?.(error);
    } finally {
      stopKeepalive();
      await writer.end(bound === undefined ? undefined : flushMs);
      clearTimeout(boundTimer);
      if (bound !== undefined) releaseIdleTimeout(socket, outgoing, onIdle);
    }
  });
  for (const [name, value] of Object.entries(SSE_RESPONSE_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}
