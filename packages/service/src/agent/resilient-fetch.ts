// `resilientFetch` (docs/05-agent-runtime.md §2.4, §8): the `fetch` of the LLM provider and of the
// Convex HTTP caller. After a Fly suspend, pooled outbound sockets may be dead while still looking
// open; this module keeps them from failing a call.
//
// - It wraps the global `fetch` with a dedicated undici `Agent` (`keepAliveTimeout` 10 s, the
//   `undici` package pinned to the version Node bundles, so the dispatcher is compatible).
// - A request that fails with a connection-level error before any response byte (`fetch` rejected:
//   `ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CLOSED`, or `ETIMEDOUT` /
//   `UND_ERR_CONNECT_TIMEOUT` while connecting) is retried once, immediately, on a fresh
//   connection: the agent is replaced first. This retry is outside the AI SDK `maxRetries`. Once a
//   response arrived, nothing is retried here: a failure while reading the body propagates.
// - A wall-clock gap detector (a 5 s interval timer, unref'd) that sees more than 30 s between two
//   ticks replaces the agent proactively and emits `resumed`: the machine was suspended.
//
// Decision (S80 (e)): a request whose body cannot be sent twice (a stream), or whose signal is
// already aborted, is not retried; a replaced agent is closed gracefully, so requests still in
// flight on it finish there. Decision (S80 (m)): a dead pooled socket fails at once, so a
// connection error is retried only when it comes within `FETCH_RETRY_WINDOW_MS` of the start of
// the request; a later one may have reached an upstream that is already processing (and billing)
// it, and is never resent. A connect timeout is exempt: the request was never sent.

import {
  FETCH_KEEP_ALIVE_TIMEOUT_MS,
  FETCH_RESUME_CHECK_INTERVAL_MS,
  FETCH_RESUME_GAP_MS,
  FETCH_RETRY_WINDOW_MS,
} from "@askfolio/shared";
import { Agent, type Dispatcher } from "undici";
import type { Logger } from "../logger.js";

export type FetchFunction = typeof globalThis.fetch;

/** Codes of a connection that died before the response, whatever the phase. */
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);
/** Codes of a connect that timed out. */
const CONNECT_TIMEOUT_CODES: ReadonlySet<string> = new Set(["UND_ERR_CONNECT_TIMEOUT"]);

/** Error causes inspected below an error (`cause` chains, `AggregateError.errors`). */
const MAX_CAUSE_DEPTH = 6;

type ErrorLike = { code?: unknown; syscall?: unknown; cause?: unknown; errors?: unknown };

/** `true` for the connection-level failures that the retry covers (§2.4). */
export function isConnectionFailure(error: unknown): boolean {
  return connectionFailureOf(error) !== null;
}

/**
 * The kind of connection-level failure in `error`: `connect` for a connect that timed out (the
 * request was never sent), `connection` for a connection that died, `null` for anything else.
 */
export function connectionFailureOf(error: unknown): "connect" | "connection" | null {
  let found: "connect" | "connection" | null = null;
  const pending: { value: unknown; depth: number }[] = [{ value: error, depth: 0 }];
  while (pending.length > 0) {
    const { value, depth } = pending.pop() as { value: unknown; depth: number };
    if (typeof value !== "object" || value === null || depth > MAX_CAUSE_DEPTH) continue;
    const candidate = value as ErrorLike;
    const code = typeof candidate.code === "string" ? candidate.code : undefined;
    if (code !== undefined) {
      if (
        CONNECT_TIMEOUT_CODES.has(code) ||
        (code === "ETIMEDOUT" && candidate.syscall === "connect")
      ) {
        return "connect";
      }
      if (CONNECTION_CODES.has(code)) found = "connection";
    }
    if (candidate.cause !== undefined) pending.push({ value: candidate.cause, depth: depth + 1 });
    if (Array.isArray(candidate.errors)) {
      for (const inner of candidate.errors) pending.push({ value: inner, depth: depth + 1 });
    }
  }
  return found;
}

/** `true` when the request can be sent again as it is (no stream body). */
function isReplayable(input: Parameters<FetchFunction>[0], init: RequestInit | undefined): boolean {
  if (typeof Request !== "undefined" && input instanceof Request && input.body !== null) {
    return false;
  }
  const body = init?.body;
  return (
    body === undefined ||
    body === null ||
    typeof body === "string" ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof URLSearchParams ||
    body instanceof Blob ||
    body instanceof FormData
  );
}

export type ResumedEvent = { readonly gapMs: number };

export type ResilientFetchOptions = {
  /** The agent factory; a dedicated undici `Agent` by default. */
  readonly createAgent?: () => Dispatcher;
  /** The underlying fetch, given the dispatcher to use (global `fetch` by default). */
  readonly fetch?: (
    input: Parameters<FetchFunction>[0],
    init: RequestInit & { dispatcher: Dispatcher },
  ) => Promise<Response>;
  /** Wall clock of the gap detector and of the retry window (`Date.now`). */
  readonly now?: () => number;
  /** Starts the detector's interval timer; returns its stop function (unref'd `setInterval`). */
  readonly every?: (ms: number, tick: () => void) => () => void;
  readonly logger?: Pick<Logger, "info">;
};

export type ResilientFetch = {
  readonly fetch: FetchFunction;
  /** Listens for resumes; returns the function that removes the listener. */
  onResumed(listener: (event: ResumedEvent) => void): () => void;
  /** Replaces the agent now (a resume, or a dead connection). */
  renewAgent(reason: "resume" | "connection_error"): void;
  /** Agents created so far (the first one included). */
  readonly agentsCreated: number;
  /** Stops the detector and closes the agent. */
  stop(): void;
};

/**
 * The dedicated agent: HTTP/1.1 only. Decision (S80 (n)): undici negotiates HTTP/2 by default,
 * and closing an agent right after a completed HTTP/2 call can make an internal stream emit
 * `ClientDestroyedError` with no listener, which crashes the process (task 19 review); the
 * providers and the Decisions API serve HTTP/1.1, so the dedicated agent never opens HTTP/2.
 */
function defaultAgent(): Dispatcher {
  return new Agent({ keepAliveTimeout: FETCH_KEEP_ALIVE_TIMEOUT_MS, allowH2: false });
}

/** Closes a replaced or stopped agent gracefully; a close that fails destroys it, silently. */
function retireAgent(agent: Dispatcher): void {
  void agent.close().catch(() => agent.destroy().catch(() => undefined));
}

function defaultEvery(ms: number, tick: () => void): () => void {
  const timer = setInterval(tick, ms);
  timer.unref();
  return () => clearInterval(timer);
}

const globalFetchWithDispatcher: NonNullable<ResilientFetchOptions["fetch"]> = (input, init) =>
  // `dispatcher` is a Node `fetch` option, absent from the DOM `RequestInit` type.
  globalThis.fetch(input, init as RequestInit);

export function createResilientFetch(options: ResilientFetchOptions = {}): ResilientFetch {
  const createAgent = options.createAgent ?? defaultAgent;
  const baseFetch = options.fetch ?? globalFetchWithDispatcher;
  const now = options.now ?? Date.now;
  const listeners = new Set<(event: ResumedEvent) => void>();
  let agent = createAgent();
  let agentsCreated = 1;
  let stopped = false;

  const renewAgent = (reason: "resume" | "connection_error"): void => {
    if (stopped) return;
    const old = agent;
    agent = createAgent();
    agentsCreated += 1;
    retireAgent(old);
    options.logger?.info({ event: "fetch_agent_renewed", reason }, "outbound connections renewed");
  };

  const fetch: FetchFunction = async (input, init) => {
    const used = agent;
    const startedAt = now();
    try {
      return await baseFetch(input, { ...init, dispatcher: used });
    } catch (error) {
      const failure = connectionFailureOf(error);
      if (failure === null || init?.signal?.aborted === true) throw error;
      // A late connection error may come from an upstream already processing the request.
      if (failure === "connection" && now() - startedAt > FETCH_RETRY_WINDOW_MS) throw error;
      if (!isReplayable(input, init)) throw error;
      if (agent === used) renewAgent("connection_error");
      return await baseFetch(input, { ...init, dispatcher: agent });
    }
  };

  let last = now();
  const stopTimer = (options.every ?? defaultEvery)(FETCH_RESUME_CHECK_INTERVAL_MS, () => {
    const current = now();
    const gapMs = current - last;
    last = current;
    if (gapMs <= FETCH_RESUME_GAP_MS) return;
    renewAgent("resume");
    options.logger?.info({ event: "resumed", gapMs }, "wall-clock gap: the machine resumed");
    for (const listener of listeners) listener({ gapMs });
  });

  return {
    fetch,
    onResumed: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    renewAgent,
    get agentsCreated() {
      return agentsCreated;
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      stopTimer();
      retireAgent(agent);
    },
  };
}
