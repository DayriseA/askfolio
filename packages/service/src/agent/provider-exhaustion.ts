// What the service remembers of a provider's failure (D3; docs/05-agent-runtime.md §2.4, §2.6,
// §9.3; docs/06-security-and-abuse.md §4.1), per provider, in memory:
//
// - `exhausted` until the next 00:00 UTC: the provider refuses the service (its key's limit, its
//   credits). An exhausted provider is skipped. When every listed provider is exhausted the
//   failover model throws `ProvidersExhaustedError`, and the caller sets the service-wide flag
//   (`BudgetMirror.setProviderExhausted`): sessions, chat and job offers get `budget_exhausted`.
//     openai-compatible: an HTTP 402, whatever its body; an HTTP 403 with OpenRouter's key-limit
//       marker (`error.metadata.limit_source === "openrouter_key_limit"`, or a message that starts
//       with "Key limit exceeded", as recorded from a live refusal).
//     anthropic: an HTTP 402; a 400 whose message contains "credit balance" or starts with "You
//       have reached your specified"; a 429 whose `error.details.error_code` is
//       `enforced_spend_limit_reached` or `contract_spend_limit_reached`.
// - `down` for `LLM_PROVIDER_COOLDOWN_MS`: 401, 403, 404, 408, 429, 5xx, 529, a network error, no
//   first part in time. A provider that is down is tried after the others, never skipped.
// - `request`: any other 400, 413 or 422, probably a fault of the request for that provider. The
//   call fails over, the provider stays first, and the failure is logged as an error.
//
// The status and the body are read from an `APICallError` (`responseBody`) or a
// `ProviderStreamError` (`statusCode`, `data`) alike. Nothing here logs or returns a provider's
// body or message: `failureFields` gives the status, the error type and the error code only.
import { LLM_PROVIDER_COOLDOWN_MS, type LlmProviderKind } from "@askfolio/shared";
import { APICallError } from "ai";
import { nextUtcMidnight } from "../state/clock.js";

/** Response bodies longer than this are not parsed (an error body is a few hundred bytes). */
const MAX_BODY_CHARS = 16_384;

/** `error.metadata.limit_source` of OpenRouter's key-limit refusal. */
export const KEY_LIMIT_SOURCE = "openrouter_key_limit";

/** The start of the key-limit refusal's message, compared case-insensitively. */
const KEY_LIMIT_MESSAGE = /^\s*key limit exceeded\b/i;

/** Anthropic's refusals once the credits or a spend limit are spent (D3). */
const ANTHROPIC_CREDIT_MESSAGE = /credit balance/i;
const ANTHROPIC_SPEND_LIMIT_MESSAGE = /^\s*you have reached your specified/i;
const ANTHROPIC_SPEND_LIMIT_CODES: ReadonlySet<string> = new Set([
  "enforced_spend_limit_reached",
  "contract_spend_limit_reached",
]);

/** Statuses of a request the provider refused as such: the provider stays first. */
const REQUEST_STATUSES: ReadonlySet<number> = new Set([400, 413, 422]);

export type ProviderFailure = "exhausted" | "down" | "request";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The marker of the AI SDK's `ProviderStreamError` (`@ai-sdk/provider-utils`). */
const STREAM_ERROR_MARKER = Symbol.for("vercel.ai.providerStreamError");

type StreamError = { message?: unknown; statusCode?: unknown; data?: unknown };

function isStreamError(value: unknown): value is StreamError {
  return isObject(value) && (value as Record<symbol, unknown>)[STREAM_ERROR_MARKER] === true;
}

/**
 * A stream's error payload marked as not retryable, so that the AI SDK's `maxRetries` leaves it to
 * the loop's own single retry of a failed stream (docs/05 §2.4). An `Error` is returned as it is:
 * neither provider streams a retryable one (their request errors are thrown before the stream).
 */
export function notRetriedBySdk(error: unknown): unknown {
  if (!isObject(error) || error instanceof Error) return error;
  const marked = { ...error, isRetryable: false };
  return isStreamError(error)
    ? Object.defineProperty(marked, STREAM_ERROR_MARKER, { value: true })
    : marked;
}

/** The `error` object of a JSON error body, or `null`. */
function bodyErrorOf(body: unknown): Record<string, unknown> | null {
  let parsed: unknown = body;
  if (typeof body === "string") {
    if (body.length > MAX_BODY_CHARS) return null;
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!isObject(parsed)) return null;
  if (isObject(parsed.error)) return parsed.error;
  // A stream error's `data` may be the `error` object itself.
  return typeof parsed.type === "string" ? parsed : null;
}

/** What a failure tells: its status, the body's `error` object, and the messages it carries. */
type FailureView = {
  readonly status: number | undefined;
  readonly body: Record<string, unknown> | null;
  readonly messages: readonly unknown[];
};

function viewOf(error: unknown): FailureView | null {
  if (APICallError.isInstance(error)) {
    const body = bodyErrorOf(error.responseBody);
    return { status: error.statusCode, body, messages: [error.message, body?.message] };
  }
  if (isStreamError(error)) {
    const body = bodyErrorOf(error.data);
    const status = typeof error.statusCode === "number" ? error.statusCode : undefined;
    return { status, body, messages: [error.message, body?.message] };
  }
  return null;
}

function someMessage(view: FailureView, pattern: RegExp): boolean {
  return view.messages.some((message) => typeof message === "string" && pattern.test(message));
}

function isKeyLimitView(view: FailureView): boolean {
  if (view.status !== 403) return false;
  const metadata = view.body?.metadata;
  if (isObject(metadata) && metadata.limit_source === KEY_LIMIT_SOURCE) return true;
  return someMessage(view, KEY_LIMIT_MESSAGE);
}

function anthropicErrorCode(view: FailureView): string | undefined {
  const details = view.body?.details;
  const code = isObject(details) ? details.error_code : undefined;
  return typeof code === "string" ? code : undefined;
}

function isExhaustion(kind: LlmProviderKind, view: FailureView): boolean {
  if (view.status === 402) return true;
  if (kind === "openai-compatible") return isKeyLimitView(view);
  if (view.status === 400) {
    return (
      someMessage(view, ANTHROPIC_CREDIT_MESSAGE) ||
      someMessage(view, ANTHROPIC_SPEND_LIMIT_MESSAGE)
    );
  }
  if (view.status === 429) return ANTHROPIC_SPEND_LIMIT_CODES.has(anthropicErrorCode(view) ?? "");
  return false;
}

/** How a provider's failure counts (D3); anything unknown counts as `down`. */
export function classifyProviderFailure(kind: LlmProviderKind, error: unknown): ProviderFailure {
  const view = viewOf(error);
  if (view === null || view.status === undefined) return "down";
  if (isExhaustion(kind, view)) return "exhausted";
  // 401, 403, 404, 408, 429, 5xx, 529 and anything else unknown: down.
  return REQUEST_STATUSES.has(view.status) ? "request" : "down";
}

/** The fields a failure may log: never the body or the message (docs/06 §4.1). */
export function failureFields(error: unknown): {
  status: number | null;
  errorType: string | null;
  errorCode: string | null;
} {
  const view = viewOf(error);
  const type = view?.body?.type;
  const code = view === null ? undefined : (anthropicErrorCode(view) ?? view.body?.code);
  return {
    status: view?.status ?? null,
    errorType: typeof type === "string" ? type : error instanceof Error ? error.name : null,
    errorCode: typeof code === "string" || typeof code === "number" ? String(code) : null,
  };
}

/**
 * Every listed provider is exhausted (D3): the call was not served, and the
 * service-wide `budget_exhausted` flag applies. `cause` is the last refusal, when one was met.
 */
export class ProvidersExhaustedError extends Error {
  override readonly name = "ProvidersExhaustedError";
  constructor(options: { cause?: unknown } = {}) {
    super("every listed provider is exhausted", options);
  }
}

/** Error causes inspected below an error. */
const MAX_CAUSE_DEPTH = 6;

type ErrorLike = { cause?: unknown; errors?: unknown; lastError?: unknown };

/**
 * `true` when a `ProvidersExhaustedError` is in `error`, a `RetryError`'s errors or a `cause`
 * chain: every listed provider refused the service, and the caller sets the budget flag.
 */
export function isProviderExhausted(error: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value: error, depth: 0 }];
  while (pending.length > 0) {
    const { value, depth } = pending.pop() as { value: unknown; depth: number };
    if (!isObject(value) || depth > MAX_CAUSE_DEPTH) continue;
    if (value instanceof ProvidersExhaustedError) return true;
    const candidate = value as ErrorLike;
    for (const inner of [candidate.cause, candidate.lastError]) {
      if (inner !== undefined) pending.push({ value: inner, depth: depth + 1 });
    }
    if (Array.isArray(candidate.errors)) {
      for (const inner of candidate.errors) pending.push({ value: inner, depth: depth + 1 });
    }
  }
  return false;
}

/**
 * Which providers are exhausted (skipped until 00:00 UTC) or down (tried last for a while), per
 * provider, shared by every call of the process (D3).
 */
export class ProviderHealth {
  readonly #providers: readonly LlmProviderKind[];
  readonly #clock: () => number;
  readonly #exhaustedUntil = new Map<LlmProviderKind, number>();
  readonly #downUntil = new Map<LlmProviderKind, number>();

  constructor(providers: readonly LlmProviderKind[], clock: () => number = Date.now) {
    this.#providers = providers;
    this.#clock = clock;
  }

  #exhausted(kind: LlmProviderKind, now: number): boolean {
    return (this.#exhaustedUntil.get(kind) ?? 0) > now;
  }

  /** The providers to try, in order: exhausted ones left out, those down after the others. */
  order(): LlmProviderKind[] {
    const now = this.#clock();
    const usable = this.#providers.filter((kind) => !this.#exhausted(kind, now));
    const down = (kind: LlmProviderKind) => (this.#downUntil.get(kind) ?? 0) > now;
    return [...usable.filter((kind) => !down(kind)), ...usable.filter(down)];
  }

  /** `true` when every listed provider is exhausted. */
  allExhausted(): boolean {
    const now = this.#clock();
    return this.#providers.every((kind) => this.#exhausted(kind, now));
  }

  record(kind: LlmProviderKind, failure: ProviderFailure): void {
    const now = this.#clock();
    if (failure === "exhausted") this.#exhaustedUntil.set(kind, nextUtcMidnight(now));
    else if (failure === "down") this.#downUntil.set(kind, now + LLM_PROVIDER_COOLDOWN_MS);
  }

  /** A provider that served a call is no longer down. */
  served(kind: LlmProviderKind): void {
    this.#downUntil.delete(kind);
  }
}
