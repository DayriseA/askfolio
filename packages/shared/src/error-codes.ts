// The complete error enum of the API (docs/03-api-contract.md §2, docs/02-architecture.md §12),
// without zod so that the widget can check a code without bundling the schemas (docs/08-widget.md
// §12 size budget). `errors.ts` holds the schemas and re-exports it.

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

/** The limit a `429 rate_limited` names, when it is the visitor's spend ceiling (docs/03 §2.2). */
export const ERROR_LIMITS = ["visitor_daily_budget"] as const;
