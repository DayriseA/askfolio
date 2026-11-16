// Session handling (docs/08-widget.md §5, docs/03-api-contract.md §4): a Turnstile token is
// exchanged for a session token with `POST /v1/sessions`. The session token lives in a private
// field of this object only: never in storage, cookies, the DOM or a URL. A page reload starts
// over. Each creation consumes a fresh Turnstile token; nothing here retries on its own.
import {
  type CreateSessionResponse,
  LIMIT_DEFAULTS,
  SESSION_TOKEN_MAX_CHARS,
  type SessionLimits,
} from "@askfolio/shared";
import { type Failure, isObject, postJson } from "./stream.js";
import type { TokenSource, TurnstileFailureReason } from "./turnstile.js";

/** Client-side limits before a session exists: the shared defaults (S42). */
export const DEFAULT_LIMITS: SessionLimits = Object.freeze({
  messagesPerSession: LIMIT_DEFAULTS.ASKFOLIO_SESSION_MAX_MESSAGES,
  jobOffersPerSession: LIMIT_DEFAULTS.ASKFOLIO_RATE_JOB_OFFER_PER_SESSION,
  maxMessageChars: LIMIT_DEFAULTS.ASKFOLIO_MAX_MESSAGE_CHARS,
  maxTurnsPerConversation: LIMIT_DEFAULTS.ASKFOLIO_MAX_TURNS_PER_CONVERSATION,
  jobOfferMaxPdfBytes: LIMIT_DEFAULTS.ASKFOLIO_PDF_MAX_BYTES,
  jobOfferMaxPdfPages: LIMIT_DEFAULTS.ASKFOLIO_PDF_MAX_PAGES,
  jobOfferMaxTextChars: LIMIT_DEFAULTS.ASKFOLIO_JOB_OFFER_MAX_CHARS,
  jobOfferMinTextChars: LIMIT_DEFAULTS.ASKFOLIO_JOB_OFFER_MIN_CHARS,
});

const LIMIT_KEYS = Object.keys(DEFAULT_LIMITS) as (keyof SessionLimits)[];

/** `{ kind: "turnstile" }`: no Turnstile token, for `reason`, before any request. */
export type SessionFailure = { kind: "turnstile"; reason: TurnstileFailureReason } | Failure;

export type SessionOutcome = { ok: true } | { ok: false; failure: SessionFailure } | "aborted";

function isSessionResponse(body: unknown): body is CreateSessionResponse {
  if (!isObject(body) || !isObject(body.limits)) return false;
  const limits = body.limits;
  return (
    typeof body.token === "string" &&
    body.token.length > 0 &&
    body.token.length <= SESSION_TOKEN_MAX_CHARS &&
    LIMIT_KEYS.every((key) => {
      const value = limits[key];
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
    })
  );
}

export class Session {
  readonly #url: string;
  readonly #signal: AbortSignal;
  readonly #tokens: TokenSource;
  #token: string | null = null;
  #limits: SessionLimits = DEFAULT_LIMITS;
  #creating: Promise<SessionOutcome> | null = null;

  /** `tokens` gives a fresh Turnstile token per creation (the widget's `TurnstileChallenge`). */
  constructor(serviceUrl: string, signal: AbortSignal, tokens: TokenSource) {
    this.#url = `${serviceUrl}/v1/sessions`;
    this.#signal = signal;
    this.#tokens = tokens;
  }

  get ready(): boolean {
    return this.#token !== null;
  }

  get pending(): boolean {
    return this.#creating !== null;
  }

  get limits(): SessionLimits {
    return this.#limits;
  }

  /** The bearer value of a request; `null` without a session. */
  bearer(): string | null {
    return this.#token;
  }

  /**
   * Creates a session, once at a time: concurrent calls share the creation. `watch` receives the
   * `POST /v1/sessions` request, for the waking label.
   */
  create(siteKey: string, watch: (request: Promise<unknown>) => void): Promise<SessionOutcome> {
    if (this.#creating === null) {
      const creating = this.#create(siteKey, watch);
      this.#creating = creating;
      void creating.finally(() => {
        if (this.#creating === creating) this.#creating = null;
      });
    }
    return this.#creating;
  }

  /** Forgets the token (a `401`); the next turn needs a new session. */
  discard(): void {
    this.#token = null;
  }

  /** Disconnect: drops the token and removes the challenge. */
  destroy(): void {
    this.#token = null;
    this.#tokens.remove();
  }

  async #create(
    siteKey: string,
    watch: (request: Promise<unknown>) => void,
  ): Promise<SessionOutcome> {
    const turnstileToken = await this.#tokens.token(siteKey, this.#signal);
    if (this.#signal.aborted) return "aborted";
    if (typeof turnstileToken !== "string") {
      return { ok: false, failure: { kind: "turnstile", reason: turnstileToken.reason } };
    }
    const request = postJson(this.#url, { turnstileToken }, null, 201, this.#signal);
    watch(request);
    const result = await request;
    if (result === "aborted") return "aborted";
    if (!result.ok) return result;
    let body: unknown;
    try {
      body = await result.value.json();
    } catch {
      body = undefined;
    }
    if (this.#signal.aborted) return "aborted";
    if (!isSessionResponse(body)) {
      return {
        ok: false,
        failure: {
          kind: "http",
          status: result.value.status,
          code: "internal_error",
          retryAfter: null,
        },
      };
    }
    this.#token = body.token;
    this.#limits = Object.freeze(
      Object.fromEntries(LIMIT_KEYS.map((key) => [key, body.limits[key]])) as SessionLimits,
    );
    this.#tokens.remove();
    return { ok: true };
  }
}
