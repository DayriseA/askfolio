// Provider exhaustion (docs/05-agent-runtime.md §2.4, §9.3; docs/06-security-and-abuse.md §4.1):
// the provider refused a call because the key's credit limit or the account's balance is spent.
// The caller then sets the service-wide exhausted flag (`BudgetMirror.setProviderExhausted`), so
// sessions, chat and job offers get `budget_exhausted` and health reports it until 00:00 UTC.
//
// Two refusals count, anywhere in the error, a `RetryError`'s errors or a `cause` chain:
//
// - an HTTP 402 (prepaid balance or credits exhausted), whatever its body;
// - an HTTP 403 with the key-limit marker: OpenRouter answers a key past its credit limit with
//   `403 Forbidden` and `{"error":{"message":"Key limit exceeded (daily limit). …","code":403,
//   "metadata":{"limit_source":"openrouter_key_limit","scope":"key_limit",…}}}` (recorded live
//   in task 27c). The marker is `error.metadata.limit_source === "openrouter_key_limit"` in the
//   response body, or an error message (the body's `error.message` or the `APICallError`'s) that
//   starts with "Key limit exceeded".
//
// Any other 403 (an invalid or disabled key, a forbidden model, a moderation refusal) is not
// exhaustion: it stays a provider error. Nothing here logs or returns the body or the message.
//
// Decision (S94): see `working_docs/backlog/00-spec-feedback.md`.
import { APICallError } from "ai";

/** Error causes inspected below an error. */
const MAX_CAUSE_DEPTH = 6;

/** Response bodies longer than this are not parsed (an error body is a few hundred bytes). */
const MAX_BODY_CHARS = 16_384;

/** `error.metadata.limit_source` of OpenRouter's key-limit refusal. */
export const KEY_LIMIT_SOURCE = "openrouter_key_limit";

/** The start of the key-limit refusal's message, compared case-insensitively. */
const KEY_LIMIT_MESSAGE = /^\s*key limit exceeded\b/i;

type ErrorLike = { cause?: unknown; errors?: unknown; lastError?: unknown };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The `error` object of a JSON error body, or `null`. */
function bodyErrorOf(responseBody: string | undefined): Record<string, unknown> | null {
  if (responseBody === undefined || responseBody.length > MAX_BODY_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    return null;
  }
  return isObject(parsed) && isObject(parsed.error) ? parsed.error : null;
}

/** `true` for an HTTP 403 that carries the provider's key-limit marker. */
export function isKeyLimitRefusal(error: APICallError): boolean {
  if (error.statusCode !== 403) return false;
  const body = bodyErrorOf(error.responseBody);
  const metadata = body?.metadata;
  if (isObject(metadata) && metadata.limit_source === KEY_LIMIT_SOURCE) return true;
  const messages = [error.message, body?.message];
  return messages.some((message) => typeof message === "string" && KEY_LIMIT_MESSAGE.test(message));
}

/** `true` for one provider refusal that means exhaustion: a 402, or a key-limit 403. */
function isExhaustionRefusal(value: unknown): boolean {
  if (!APICallError.isInstance(value)) return false;
  return value.statusCode === 402 || isKeyLimitRefusal(value);
}

/**
 * `true` when an exhaustion refusal (an HTTP 402, or an HTTP 403 with the key-limit marker) is
 * in `error`, a `RetryError`'s errors or a `cause` chain.
 */
export function isProviderExhausted(error: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value: error, depth: 0 }];
  while (pending.length > 0) {
    const { value, depth } = pending.pop() as { value: unknown; depth: number };
    if (!isObject(value) || depth > MAX_CAUSE_DEPTH) continue;
    if (isExhaustionRefusal(value)) return true;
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
