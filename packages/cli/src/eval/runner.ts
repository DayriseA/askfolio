// The HTTP side of `askfolio eval` (docs/07-maintainer-cli.md §2.7; docs/03-api-contract.md §3,
// §4.1, §4.3, §6, §7, §8; S04): `GET /v1/health`, then per case `POST /v1/sessions` with
// Cloudflare's dummy Turnstile token (accepted by the test secrets only) and `POST /v1/chat` or
// `POST /v1/job-offer`, read with the shared `SseParser` and event schemas up to `done`, as the
// widget and `scripts/dev/sse-client.mjs` do. Every POST carries the `Origin` header (S04). Nothing
// here judges an answer: the turn is recorded as received, for `checks.ts`.
import {
  type CreateSessionResponse,
  CreateSessionResponseSchema,
  decodeSseEvent,
  ErrorBodySchema,
  EVAL_REQUEST_TIMEOUT_MS,
  EVAL_TURN_TIMEOUT_MS,
  type HealthResponse,
  HealthResponseSchema,
  type JobOfferReport,
  type RawSseEvent,
  renderReportText,
  type SseEvent,
  SseParser,
  TURNSTILE_DUMMY_TOKEN,
} from "@askfolio/shared";

/** `fetch` as the client calls it; injected by tests, the global `fetch` otherwise. */
export type EvalFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * A tool call the stream announced (`progress`, stage `exploring`, docs/03 §8.2): the tool, and the
 * virtual path it names, `null` when the event carries none (no `path` argument, the root, or a
 * path outside the view). A name, never content (task 56).
 */
export type ToolCallRecord = { readonly tool: string; readonly path: string | null };

/**
 * An API error: from an HTTP error body or an `error` event. `limit` is the limit a refusal names
 * (`visitor_daily_budget`, the spend ceiling per visitor, docs/03 §2.2), present only when it does.
 */
export type TurnError = {
  readonly code: string;
  readonly message: string;
  readonly limit?: string;
};

/** One request of a case, as the service answered it. */
export type TurnRecord = {
  /** The visitor message; `null` for a job offer. */
  readonly message: string | null;
  /** The HTTP status of the request; `null` when no response arrived. */
  readonly httpStatus: number | null;
  /** A failure on the client side: no response, a timeout, a stream cut before `done`. */
  readonly failure: string | null;
  /** The API error the request ended with, if any. */
  readonly error: TurnError | null;
  /**
   * What the visitor got: `message.text` (authoritative), else the deltas received, else the
   * plain-text rendering of a job-offer `result`; `null` when nothing was delivered.
   */
  readonly text: string | null;
  readonly mode: string | null;
  readonly validation: string | null;
  /** Rewrites seen as repeated `verifying` progress events (one per round); `null` when unjudged. */
  readonly rewrites: number | null;
  readonly sources: readonly string[];
  /** The tool calls of the turn, in the order their `progress` events arrived (task 56). */
  readonly toolCalls: readonly ToolCallRecord[];
  readonly report: JobOfferReport | null;
  readonly doneStatus: string | null;
  readonly conversationId: string | null;
  /** Events that failed the shared schemas, or of an unknown name. */
  readonly invalidEvents: number;
  readonly timeMs: number;
};

export type HealthResult =
  | { readonly ok: true; readonly health: HealthResponse | null }
  | { readonly ok: false; readonly reason: string };

export type SessionResult =
  | { readonly ok: true; readonly session: CreateSessionResponse }
  | {
      readonly ok: false;
      /** `null` when the service could not be reached. */
      readonly status: number | null;
      readonly code: string | null;
      /** The limit the refusal names (`visitor_daily_budget`); `null` when it names none. */
      readonly limit: string | null;
      readonly reason: string;
    };

function describe(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "timed out";
    const cause = (error as { cause?: { code?: unknown } }).cause;
    if (cause !== undefined && typeof cause.code === "string") {
      return `${error.message} (${cause.code})`;
    }
    return error.message;
  }
  return String(error);
}

async function errorOf(response: Response): Promise<TurnError | null> {
  try {
    const parsed = ErrorBodySchema.safeParse(await response.json());
    if (!parsed.success) return null;
    const { error, limit } = parsed.data;
    return limit === undefined ? error : { ...error, limit };
  } catch {
    return null;
  }
}

/** The client of one service, with the `Origin` every POST carries. */
export class ServiceClient {
  readonly #base: string;
  readonly #origin: string;
  readonly #fetch: EvalFetch;
  readonly #now: () => Date;

  constructor(options: {
    readonly serviceUrl: string;
    readonly origin: string;
    readonly fetch: EvalFetch;
    readonly now: () => Date;
  }) {
    this.#base = options.serviceUrl.endsWith("/") ? options.serviceUrl : `${options.serviceUrl}/`;
    this.#origin = options.origin;
    this.#fetch = options.fetch;
    this.#now = options.now;
  }

  get origin(): string {
    return this.#origin;
  }

  #url(path: string): string {
    return new URL(path, this.#base).href;
  }

  /** `GET /v1/health`: reachable or not; the document when it has the documented shape. */
  async health(): Promise<HealthResult> {
    const url = this.#url("v1/health");
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(EVAL_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      return { ok: false, reason: `GET ${url} failed: ${describe(error)}` };
    }
    if (!response.ok) return { ok: false, reason: `GET ${url} answered HTTP ${response.status}` };
    try {
      const parsed = HealthResponseSchema.safeParse(await response.json());
      return { ok: true, health: parsed.success ? parsed.data : null };
    } catch {
      return { ok: true, health: null };
    }
  }

  /** `POST /v1/sessions` with the dummy Turnstile token. */
  async createSession(): Promise<SessionResult> {
    const url = this.#url("v1/sessions");
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: { Origin: this.#origin, "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: TURNSTILE_DUMMY_TOKEN }),
        signal: AbortSignal.timeout(EVAL_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      return { ok: false, status: null, code: null, limit: null, reason: describe(error) };
    }
    if (response.status !== 201) {
      const error = await errorOf(response);
      return {
        ok: false,
        status: response.status,
        code: error?.code ?? null,
        limit: error?.limit ?? null,
        reason: `HTTP ${response.status}${error === null ? "" : ` ${error.code}`}${error?.limit === undefined ? "" : ` ${error.limit}`}`,
      };
    }
    try {
      const parsed = CreateSessionResponseSchema.safeParse(await response.json());
      if (parsed.success) return { ok: true, session: parsed.data };
    } catch {
      // Fall through: not the documented answer.
    }
    return {
      ok: false,
      status: 201,
      code: null,
      limit: null,
      reason: "unexpected session response",
    };
  }

  /** One `POST /v1/chat` turn. */
  chat(
    token: string,
    request: { readonly scope: string; readonly message: string; readonly conversationId?: string },
  ): Promise<TurnRecord> {
    return this.#turn(request.message, "v1/chat", token, {
      scope: request.scope,
      message: request.message,
      ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
    });
  }

  /** One `POST /v1/job-offer` with pasted text. */
  jobOffer(token: string, text: string): Promise<TurnRecord> {
    return this.#turn(null, "v1/job-offer", token, { text });
  }

  async #turn(
    message: string | null,
    path: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<TurnRecord> {
    const started = this.#now().getTime();
    const record = new TurnBuilder(message);
    try {
      const response = await this.#fetch(this.#url(path), {
        method: "POST",
        headers: {
          Origin: this.#origin,
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(EVAL_TURN_TIMEOUT_MS),
      });
      record.httpStatus = response.status;
      const type = response.headers.get("content-type") ?? "";
      if (response.status !== 200 || !type.startsWith("text/event-stream")) {
        record.error = (await errorOf(response)) ?? {
          code: "unexpected_response",
          message: `HTTP ${response.status} without an error body`,
        };
      } else if (response.body === null) {
        record.failure = "empty response body";
      } else {
        await readStream(response.body, record);
      }
    } catch (error) {
      record.failure = describe(error);
    }
    return record.build(this.#now().getTime() - started);
  }
}

/** The events of one turn, accumulated. */
class TurnBuilder {
  readonly message: string | null;
  httpStatus: number | null = null;
  failure: string | null = null;
  error: TurnError | null = null;
  messageText: string | null = null;
  deltas: string[] = [];
  mode: string | null = null;
  validation: string | null = null;
  verifying = 0;
  sources: string[] = [];
  toolCalls: ToolCallRecord[] = [];
  report: JobOfferReport | null = null;
  doneStatus: string | null = null;
  conversationId: string | null = null;
  invalidEvents = 0;

  constructor(message: string | null) {
    this.message = message;
  }

  event(event: SseEvent): void {
    switch (event.event) {
      case "progress":
        if (event.data.stage === "verifying") this.verifying += 1;
        if (event.data.stage === "exploring" && event.data.tool !== undefined) {
          this.toolCalls.push({ tool: event.data.tool, path: event.data.path ?? null });
        }
        break;
      case "delta":
        this.deltas.push(event.data.text);
        break;
      case "message":
        this.messageText = event.data.text;
        this.mode = event.data.mode;
        this.validation = event.data.validation;
        break;
      case "sources":
        this.sources = event.data.files.map((file) => file.path);
        break;
      case "result":
        this.report = event.data.report;
        break;
      case "error":
        this.error = { code: event.data.code, message: event.data.message };
        break;
      case "done":
        this.doneStatus = event.data.status;
        this.conversationId = event.data.conversationId ?? null;
        break;
    }
  }

  build(timeMs: number): TurnRecord {
    let text = this.messageText;
    if (text === null && this.deltas.length > 0) text = this.deltas.join("");
    if (text === null && this.report !== null) text = renderReportText(this.report);
    const failure =
      this.failure ??
      (this.httpStatus === 200 && this.error === null && this.doneStatus === null
        ? "the stream ended before done"
        : null);
    return {
      message: this.message,
      httpStatus: this.httpStatus,
      failure,
      error: this.error,
      text,
      mode: this.mode,
      validation: this.validation,
      rewrites: this.verifying > 0 ? this.verifying - 1 : null,
      sources: this.sources,
      toolCalls: this.toolCalls,
      report: this.report,
      doneStatus: this.doneStatus,
      conversationId: this.conversationId,
      invalidEvents: this.invalidEvents,
      timeMs,
    };
  }
}

async function readStream(body: ReadableStream<Uint8Array>, record: TurnBuilder): Promise<void> {
  const parser = new SseParser();
  const handle = (raw: RawSseEvent): void => {
    const decoded = decodeSseEvent(raw);
    if (decoded.ok) record.event(decoded.event);
    else record.invalidEvents += 1;
  };
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const raw of parser.push(value)) handle(raw);
      if (record.doneStatus !== null) break;
    }
    for (const raw of parser.end()) handle(raw);
  } finally {
    // `done` is the last event; the body ends after it (docs/03 §8.3).
    await reader.cancel().catch(() => undefined);
  }
}
