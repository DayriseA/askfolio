// Counter keys of `rate_counters` (docs/05 §8.1, docs/06 §4.4). Every key matches
// `COUNTER_KEY_PATTERN` of `@askfolio/shared`. Pure: also used by the Convex functions (task 06).
import type { CounterWindow } from "@askfolio/shared";

export const counterKeys = Object.freeze({
  /** Chat messages of a session: `life` (ASKFOLIO_SESSION_MAX_MESSAGES), `hour`. */
  sessionMessages: (sessionId: string) => `session:${sessionId}:msg`,
  /** Job offers of a session: `life` (ASKFOLIO_RATE_JOB_OFFER_PER_SESSION). */
  sessionJobOffers: (sessionId: string) => `session:${sessionId}:job`,
  /** Off-topic answers of a session: `life` (ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION). */
  sessionOffTopic: (sessionId: string) => `session:${sessionId}:off_topic`,
  /** Chat messages of an IP hash: `hour`, `day`. */
  ipMessages: (ipHash: string) => `ip:${ipHash}:msg`,
  /** Session creations of an IP hash: `hour`. */
  ipSessions: (ipHash: string) => `ip:${ipHash}:sessions`,
  /** Job offers of an IP hash: `day`. */
  ipJobOffers: (ipHash: string) => `ip:${ipHash}:job`,
  /** Recorded spend of an IP hash, in micro-dollars: `day` (the visitor's spend, D31). */
  ipSpend: (ipHash: string) => `ip:${ipHash}:spend`,
});

/** Prefix of every key of one session; the retention purges them with the session (S48). */
export function sessionKeyPrefix(sessionId: string): string {
  return `session:${sessionId}:`;
}

/** One string per counter document: key, window and window start (the Convex index fields). */
export function counterIdentity(key: string, window: CounterWindow, windowStart: number): string {
  return `${key}|${window}|${windowStart}`;
}

/** The session a `session:<id>:*` key belongs to, or `null` for an `ip:` key. */
export function sessionIdOfKey(key: string): string | null {
  const match = /^session:([^:]+):[a-z_]+$/.exec(key);
  return match?.[1] ?? null;
}

/**
 * The `sessions` field that mirrors a `life` counter (`messages`, `job_offers`), or `null` when the
 * counter has no mirror.
 */
export function sessionFieldOfCounter(
  key: string,
  window: CounterWindow,
): { sessionId: string; field: "messages" | "job_offers" } | null {
  if (window !== "life") return null;
  const match = /^session:([^:]+):(msg|job)$/.exec(key);
  if (match?.[1] === undefined) return null;
  return { sessionId: match[1], field: match[2] === "msg" ? "messages" : "job_offers" };
}
