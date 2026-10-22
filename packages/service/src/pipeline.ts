// The request pipeline of every POST (docs/03-api-contract.md §2.1, docs/06-security-and-abuse.md
// §4.7): cheapest check first, the first failure answered. Each check is a function of the
// request state; a route supplies the checks it needs and `runChecks` always runs them in
// `CHECK_ORDER`, whatever order the route lists them in. A check that refuses has consumed
// nothing: quotas and budget are only touched by `admission`, one state store mutation.
//
//   origin → accepting (shutdown gate, §11) → content type → body size (while reading, before
//   parsing) → bearer token → body schema → scope (against the loaded snapshot) →
//   concurrency (in process) → admission (one state store mutation, 20) → PDF extraction (21) →
//   the stream opens.
import {
  type ParsedScope,
  parseScope,
  type RedactedString,
  type TokenSession,
} from "@askfolio/shared";
import type { z } from "zod";
import { allowedOrigin, ORIGIN_NOT_ALLOWED } from "./cors.js";
import type { Rejection } from "./http-errors.js";
import type { SnapshotVersion } from "./snapshot/version.js";
import type { Clock } from "./state/clock.js";
import type { ConcurrencySlots } from "./state/slots.js";
import { bearerTokenOf, verifySessionToken } from "./state/token.js";

export const CHECK_ORDER = [
  "origin",
  "accepting",
  "contentType",
  "bodySize",
  "bearerToken",
  "schema",
  "scope",
  "concurrency",
  "admission",
  "pdfExtraction",
] as const;
export type CheckName = (typeof CHECK_ORDER)[number];

export type MediaType = "json" | "multipart";

/** Largest body accepted for each media type a route takes, in bytes. */
export type BodyLimits = { readonly [M in MediaType]?: number };

/** What the checks learn about a request, in order. */
export type RequestState = {
  readonly request: Request;
  /** Allowed `Origin` (set by `origin`). */
  origin?: string;
  /** Media type of the body and its byte limit (set by `contentType`). */
  mediaType?: MediaType;
  bodyLimit?: number;
  /** The raw body, at most `bodyLimit` bytes (set by `bodySize`). */
  body?: Uint8Array;
  /** The session of the verified token (set by `bearerToken`). */
  session?: TokenSession;
  /** The body after schema validation (set by `schema`). */
  payload?: unknown;
  /** The requested scope (set by `scope`). */
  scope?: ParsedScope;
  /**
   * Releases registered by checks that hold a resource (concurrency slots). The route
   * runs them in a `finally` block, on success, error and abort alike.
   */
  readonly releases: Array<() => void>;
};

export type Check = (state: RequestState) => Rejection | null | Promise<Rejection | null>;
export type Checks = { readonly [N in CheckName]?: Check };

export function newRequestState(request: Request): RequestState {
  return { request, releases: [] };
}

/** Runs the supplied checks in `CHECK_ORDER`; the first rejection stops the pipeline. */
export async function runChecks(state: RequestState, checks: Checks): Promise<Rejection | null> {
  for (const name of CHECK_ORDER) {
    const check = checks[name];
    if (check === undefined) continue;
    const rejection = await check(state);
    if (rejection !== null) return rejection;
  }
  return null;
}

// origin

/** `Origin` must be listed exactly in `ASKFOLIO_ALLOWED_ORIGINS`; absent is refused (S45). */
export function originCheck(allowedOrigins: readonly string[]): Check {
  return (state) => {
    const origin = allowedOrigin(state.request.headers.get("origin") ?? undefined, allowedOrigins);
    if (origin === null) return ORIGIN_NOT_ALLOWED;
    state.origin = origin;
    return null;
  };
}

// accepting

/** During shutdown, new POSTs get `503 service_unavailable` (docs/03 §11). */
export function acceptingCheck(isDraining: () => boolean): Check {
  return () =>
    isDraining()
      ? {
          code: "service_unavailable",
          message: "The service is shutting down.",
          headers: { Connection: "close" },
        }
      : null;
}

// content type

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Type, subtype and lowercased parameters of a `Content-Type` value; `null` when malformed. */
export function parseMediaType(
  value: string,
): { type: string; parameters: Map<string, string> } | null {
  const [essence = "", ...rest] = value.split(";");
  const [type = "", subtype = "", extra] = essence.trim().split("/");
  if (extra !== undefined || !TOKEN.test(type) || !TOKEN.test(subtype)) return null;
  const parameters = new Map<string, string>();
  for (const parameter of rest) {
    const equals = parameter.indexOf("=");
    if (equals === -1) {
      if (parameter.trim() === "") continue;
      return null;
    }
    const name = parameter.slice(0, equals).trim().toLowerCase();
    let parameterValue = parameter.slice(equals + 1).trim();
    if (
      parameterValue.length >= 2 &&
      parameterValue.startsWith('"') &&
      parameterValue.endsWith('"')
    ) {
      parameterValue = parameterValue.slice(1, -1);
    }
    if (!TOKEN.test(name)) return null;
    parameters.set(name, parameterValue);
  }
  return { type: `${type}/${subtype}`.toLowerCase(), parameters };
}

const UNSUPPORTED_MEDIA_TYPE: Rejection = Object.freeze({ code: "unsupported_media_type" });

/**
 * The body's media type must be one the route takes: `application/json` (UTF-8: a `charset`
 * other than `utf-8` is refused) or `multipart/form-data`. Anything else, or no `Content-Type`,
 * is `415 unsupported_media_type`.
 */
export function contentTypeCheck(limits: BodyLimits): Check {
  return (state) => {
    const header = state.request.headers.get("content-type");
    const parsed = header === null ? null : parseMediaType(header);
    if (parsed === null) return UNSUPPORTED_MEDIA_TYPE;
    let mediaType: MediaType | null = null;
    if (parsed.type === "application/json") {
      const charset = parsed.parameters.get("charset");
      if (charset === undefined || charset.toLowerCase() === "utf-8") mediaType = "json";
    } else if (parsed.type === "multipart/form-data") {
      mediaType = "multipart";
    }
    const limit = mediaType === null ? undefined : limits[mediaType];
    if (mediaType === null || limit === undefined) return UNSUPPORTED_MEDIA_TYPE;
    state.mediaType = mediaType;
    state.bodyLimit = limit;
    return null;
  };
}

// body size

/**
 * A body over its limit is refused before it is read in full: a declared `Content-Length` above
 * the limit without reading, a longer stream as soon as the limit is passed. The response closes
 * the connection, so the rest of the upload is never drained.
 */
function tooLarge(): Rejection {
  return { code: "payload_too_large", headers: { Connection: "close" } };
}

/** Reads the body, at most `limit` bytes; `null` when it is longer. */
export async function readBodyWithin(
  request: Request,
  limit: number,
): Promise<{ ok: true; body: Uint8Array } | { ok: false; rejection: Rejection }> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) {
    return { ok: false, rejection: tooLarge() };
  }
  if (request.body === null) return { ok: true, body: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) return { ok: false, rejection: tooLarge() };
      chunks.push(value);
    }
  } catch {
    return {
      ok: false,
      rejection: {
        code: "invalid_request",
        message: "The request body could not be read.",
        headers: { Connection: "close" },
      },
    };
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body };
}

export const bodySizeCheck: Check = async (state) => {
  const limit = state.bodyLimit;
  if (limit === undefined) throw new Error("pipeline: bodySize runs after contentType");
  const result = await readBodyWithin(state.request, limit);
  if (!result.ok) return result.rejection;
  state.body = result.body;
  return null;
};

// schema

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The JSON body must be UTF-8, parse, and match `schema` (request bodies are strict objects,
 * S56); any failure is `400 invalid_request` with a generic message: neither the body nor the
 * parser's message (which quotes the input) is echoed or logged. `classify` lets a route turn a
 * schema failure into another code (chat: a lone scope grammar issue is `invalid_scope`).
 */
export function schemaCheck(
  schema: z.ZodType,
  classify?: (error: z.ZodError) => Rejection | null,
): Check {
  return (state) => {
    const invalid: Rejection = { code: "invalid_request", message: "The request body is invalid." };
    if (state.body === undefined || state.mediaType !== "json") return invalid;
    let value: unknown;
    try {
      value = JSON.parse(strictUtf8.decode(state.body));
    } catch {
      return invalid;
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) return classify?.(parsed.error) ?? invalid;
    state.payload = parsed.data;
    return null;
  };
}

// scope

/**
 * The scope must parse and name only projects of the loaded manifest (`400 invalid_scope`).
 * Without a valid snapshot, chat and job-offer requests are `503 service_unavailable`
 * (docs/05 §10).
 */
export function scopeCheck(
  snapshot: SnapshotVersion | null,
  scopeOf: (state: RequestState) => string,
): Check {
  return (state) => {
    if (snapshot === null) {
      return { code: "service_unavailable", message: "No snapshot is loaded." };
    }
    const scope = parseScope(scopeOf(state));
    if (scope === null || (scope.kind === "project" && !snapshot.tiers.has(scope.id))) {
      return { code: "invalid_scope" };
    }
    state.scope = scope;
    return null;
  };
}

// bearer token

/** Every token failure gives this one answer, so failures are indistinguishable (docs/03 §4.2). */
export const UNAUTHORIZED: Rejection = Object.freeze({ code: "unauthorized" });

/**
 * `Authorization: Bearer <token>` must hold a session token signed with
 * `ASKFOLIO_SESSION_SECRET` and not expired; anything else is `401 unauthorized`. Whether the
 * session record is revoked is checked by admission (task 20).
 */
export function bearerTokenCheck(secret: RedactedString, clock: Clock): Check {
  return (state) => {
    const token = bearerTokenOf(state.request.headers.get("authorization"));
    const session = token === null ? null : verifySessionToken(token, secret, clock());
    if (session === null) return UNAUTHORIZED;
    state.session = session;
    return null;
  };
}

// concurrency

/**
 * A slot of the process and of the session (`ASKFOLIO_MAX_CONCURRENT_STREAMS`,
 * `ASKFOLIO_MAX_STREAMS_PER_SESSION`), released by the route's `finally` block; none free is
 * `429 rate_limited` with `Retry-After: 5`, before admission, so it consumes no quota.
 */
export function concurrencyCheck(slots: ConcurrencySlots): Check {
  return (state) => {
    const session = state.session;
    if (session === undefined) throw new Error("pipeline: concurrency runs after bearerToken");
    const grant = slots.acquire(session.sessionId);
    if (!grant.ok) {
      return { code: "rate_limited", headers: { "Retry-After": String(grant.retryAfterSeconds) } };
    }
    state.releases.push(grant.release);
    return null;
  };
}
