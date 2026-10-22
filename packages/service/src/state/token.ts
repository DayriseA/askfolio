// The session token (docs/03 §4.2, docs/06 §4.3): a compact, stateless HMAC token.
//
//   token   = "af1." payload "." mac
//   payload = base64url(JSON.stringify({ v: 1, sid, iat, exp }))     (no padding)
//   mac     = base64url(HMAC-SHA256(ASKFOLIO_SESSION_SECRET, "af1." + payload))
//
// Verification, in order: three parts and at most 256 characters, the MAC recomputed and
// compared in constant time, `v`, then `exp > now`. Every failure gives the same `null`, which
// the route answers with one `401 unauthorized` body, so failures are indistinguishable. The
// session record (revoked, created on first use) is checked later, by admission (task 20).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type RedactedString,
  SESSION_TOKEN_MAX_CHARS,
  SESSION_TOKEN_PREFIX,
  SESSION_TOKEN_VERSION,
  type SessionTokenPayload,
  SessionTokenPayloadSchema,
  type TokenSession,
} from "@askfolio/shared";
import { epochSeconds } from "./clock.js";

/** Bytes of a session id (`sid`): 128 random bits (docs/03 §4.2). */
export const SESSION_ID_BYTES = 16;

/** A new session id: 16 random bytes, base64url without padding. */
export function newSessionId(random: (size: number) => Uint8Array = randomBytes): string {
  return Buffer.from(random(SESSION_ID_BYTES)).toString("base64url");
}

function mac(secret: RedactedString, signed: string): string {
  return createHmac("sha256", secret.reveal()).update(signed, "utf8").digest("base64url");
}

export type IssuedToken = {
  readonly token: string;
  readonly payload: SessionTokenPayload;
  readonly session: TokenSession;
};

/** Signs a token for session `sid`, issued at `now`, valid for `ttlSeconds` (fixed, not sliding). */
export function issueSessionToken(
  secret: RedactedString,
  sid: string,
  now: number,
  ttlSeconds: number,
): IssuedToken {
  const iat = epochSeconds(now);
  const payload = SessionTokenPayloadSchema.parse({
    v: SESSION_TOKEN_VERSION,
    sid,
    iat,
    exp: iat + ttlSeconds,
  });
  const signed = `${SESSION_TOKEN_PREFIX}${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
  return {
    token: `${signed}.${mac(secret, signed)}`,
    payload,
    session: sessionOf(payload),
  };
}

/** The session a verified payload names, times in epoch milliseconds (the store's unit). */
function sessionOf(payload: SessionTokenPayload): TokenSession {
  return { sessionId: payload.sid, createdAt: payload.iat * 1000, expiresAt: payload.exp * 1000 };
}

/** Constant-time equality of two strings; their lengths are not secret (a MAC has a fixed one). */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The session of a valid, unexpired token signed with `secret`, else `null`, whatever the reason.
 */
export function verifySessionToken(
  token: string,
  secret: RedactedString,
  now: number,
): TokenSession | null {
  if (token.length > SESSION_TOKEN_MAX_CHARS) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [prefix, payload = "", signature = ""] = parts;
  if (`${prefix}.` !== SESSION_TOKEN_PREFIX) return null;
  const signed = `${SESSION_TOKEN_PREFIX}${payload}`;
  if (!safeEqual(mac(secret, signed), signature)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = SessionTokenPayloadSchema.safeParse(claims);
  if (!parsed.success || parsed.data.v !== SESSION_TOKEN_VERSION) return null;
  if (parsed.data.exp <= epochSeconds(now)) return null;
  return sessionOf(parsed.data);
}

/**
 * The token of an `Authorization: Bearer <token>` header (scheme case-insensitive, one space or
 * more), else `null`.
 */
export function bearerTokenOf(header: string | null): string | null {
  if (header === null) return null;
  const space = header.indexOf(" ");
  if (space === -1 || header.slice(0, space).toLowerCase() !== "bearer") return null;
  const token = header.slice(space + 1).trim();
  return token === "" ? null : token;
}
