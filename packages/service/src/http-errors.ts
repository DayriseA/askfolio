// JSON responses and error bodies (docs/03-api-contract.md §1, §2). Every response that is not a
// stream carries `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store` and
// `X-Content-Type-Options: nosniff`; every error body is `{ error: { code, message } }` with a
// code of the shared enum, and a refusal by admission adds the fields of docs/03 §2.2 next to
// `error` (`limit`, `visitorShare`, `budget`). Retry timing travels only in `Retry-After`.
import {
  ERROR_HTTP_STATUS,
  type ErrorBody,
  type ErrorCode,
  METHOD_NOT_ALLOWED_STATUS,
} from "@askfolio/shared";

export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/** Headers of every non-stream response. */
export const JSON_RESPONSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": JSON_CONTENT_TYPE,
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
});

/**
 * A refused request: the error code, an optional English message (never snapshot content or
 * request data) and extra headers (`Retry-After`, `Allow`, `Connection`).
 */
export type Rejection = {
  readonly code: ErrorCode;
  readonly message?: string;
  /** HTTP status when it differs from `ERROR_HTTP_STATUS[code]` (405 for a wrong method). */
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** The fields of docs/03 §2.2 next to `error`: a refusal by admission only. */
  readonly fields?: Readonly<Omit<ErrorBody, "error">>;
};

/** The `Retry-After` header of a refusal, in whole seconds. */
export function retryAfter(seconds: number): Readonly<Record<string, string>> {
  return { "Retry-After": String(seconds) };
}

/** Default message of each code: English, human readable, generic. */
export const ERROR_MESSAGES: { readonly [C in ErrorCode]: string } = Object.freeze({
  invalid_request: "The request is invalid.",
  invalid_scope: "The scope is invalid or names an unknown project.",
  turnstile_failed: "The bot check failed.",
  origin_not_allowed: "The request origin is not allowed.",
  unauthorized: "The session is missing, invalid or expired.",
  not_found: "Not found.",
  conversation_limit: "The conversation has reached its turn limit.",
  payload_too_large: "The request is too large.",
  unsupported_media_type: "The content type is not supported.",
  document_unreadable: "The document could not be read.",
  rate_limited: "Too many requests.",
  budget_exhausted: "The service has reached its daily budget.",
  service_unavailable: "The service is unavailable.",
  internal_error: "An unexpected error occurred.",
});

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_RESPONSE_HEADERS, ...headers },
  });
}

export function errorBody(code: ErrorCode, message: string = ERROR_MESSAGES[code]): ErrorBody {
  return { error: { code, message } };
}

export function errorResponse(rejection: Rejection): Response {
  return jsonResponse(
    rejection.status ?? ERROR_HTTP_STATUS[rejection.code],
    { ...errorBody(rejection.code, rejection.message), ...rejection.fields },
    rejection.headers,
  );
}

/** Known path, wrong method: `405 invalid_request` with `Allow` (docs/03 §1). */
export function methodNotAllowed(allow: readonly string[]): Rejection {
  return {
    code: "invalid_request",
    status: METHOD_NOT_ALLOWED_STATUS,
    message: "The method is not allowed on this path.",
    headers: { Allow: allow.join(", ") },
  };
}
