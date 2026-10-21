// The complete error enum of the API (docs/03-api-contract.md §2, docs/02-architecture.md §12).
import { z } from "zod";

export const ERROR_CODES = [
  "invalid_request",
  "invalid_scope",
  "turnstile_failed",
  "origin_not_allowed",
  "unauthorized",
  "not_found",
  "conversation_limit",
  "payload_too_large",
  "unsupported_media_type",
  "document_unreadable",
  "rate_limited",
  "budget_exhausted",
  "service_unavailable",
  "internal_error",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/**
 * HTTP status of each code. A known path called with the wrong method is answered by the caller
 * with `405` and `invalid_request` (docs/03 §1); this map gives the status of every other case.
 */
export const ERROR_HTTP_STATUS: { readonly [C in ErrorCode]: number } = Object.freeze({
  invalid_request: 400,
  invalid_scope: 400,
  turnstile_failed: 403,
  origin_not_allowed: 403,
  unauthorized: 401,
  not_found: 404,
  conversation_limit: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  document_unreadable: 422,
  rate_limited: 429,
  budget_exhausted: 503,
  service_unavailable: 503,
  internal_error: 500,
});

/** Status for a known path called with an unsupported method (`invalid_request`). */
export const METHOD_NOT_ALLOWED_STATUS = 405;

export const ErrorDetailSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
});

export const ErrorBodySchema = z.object({ error: ErrorDetailSchema });

export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
