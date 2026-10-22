// CORS and the origin allowlist (docs/03-api-contract.md §3, docs/06-security-and-abuse.md §4.5).
// Hono's `cors` middleware is not used: it joins lists without a space, adds
// `Vary: Access-Control-Request-Headers` and `Access-Control-Expose-Headers` to preflights and
// never refuses an origin, while §3 fixes the exact headers and a `403` refusal. These helpers
// produce exactly the table of §3:
//
// - preflight on a POST path, allowed origin: `204` with the five preflight headers;
// - preflight or POST with an absent or unlisted origin: `403 origin_not_allowed`, no CORS header;
// - POST response for an allowed origin (errors included): allow-origin, `Vary` and expose headers;
// - health: `Access-Control-Allow-Origin: *`.
//
// No endpoint uses cookies: `Access-Control-Allow-Credentials` is never sent.
import { CORS_MAX_AGE_SECONDS } from "@askfolio/shared";
import type { Rejection } from "./http-errors.js";

export const PREFLIGHT_ALLOW_METHODS = "POST, OPTIONS";
export const PREFLIGHT_ALLOW_HEADERS = "Authorization, Content-Type";
export const EXPOSE_HEADERS = "Retry-After";

export const ORIGIN_NOT_ALLOWED: Rejection = Object.freeze({ code: "origin_not_allowed" });

/**
 * The request's `Origin` when it is listed exactly in `allowedOrigins` (normalised
 * `scheme://host[:port]` by the configuration schema), else `null`. An absent origin is refused
 * like an unlisted one (S45).
 */
export function allowedOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): string | null {
  if (origin === undefined || origin === "") return null;
  return allowedOrigins.includes(origin) ? origin : null;
}

/** Headers of a `204` preflight answer for an allowed origin. */
export function preflightHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": PREFLIGHT_ALLOW_METHODS,
    "Access-Control-Allow-Headers": PREFLIGHT_ALLOW_HEADERS,
    "Access-Control-Max-Age": String(CORS_MAX_AGE_SECONDS),
  };
}

/** Headers added to every POST response sent to an allowed origin. */
export function postCorsHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Expose-Headers": EXPOSE_HEADERS,
  };
}

/** Health is public: any origin may read it. */
export const HEALTH_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Access-Control-Allow-Origin": "*",
});

/** Copies `extra` onto `response`'s headers, replacing existing values. */
export function withHeaders(response: Response, extra: Readonly<Record<string, string>>): Response {
  for (const [name, value] of Object.entries(extra)) response.headers.set(name, value);
  return response;
}
