// The counter cache of degraded mode (docs/05 §8.5 "Counters never get more permissive", D15).
// The service keeps, in process, the highest value it saw of every rate counter of the current
// windows, and the sessions it knows are revoked. Since exactly one machine runs, every admission
// since the process started went through it, so the cache is complete for the life of the
// process. On a switch the memory store starts from it (its `seed` option), so a quota cannot be
// reset by cycling the store; on recovery the memory store's counters and revocations are merged
// back, so the next switch starts from them too.
//
// Sources, each one only ever raising a value:
// - the counters every admission returns after its increment (Convex or memory);
// - an `admitTurn` refused with `unauthorized` for a token that has not expired: the session is
//   revoked;
// - an off-topic `finishTurn`: `session:<id>:off_topic` + 1, and the revocation past
//   `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION` (`offTopicRevokes`, the store's own rule);
// - the export of the memory store at recovery.
//
// Pruning: an hour or day counter goes when its window ends; a `life` counter and a revocation
// when their session expires (the token's expiry when an admission showed it, otherwise the longest
// session TTL from the first sighting, which bounds every token of that session).
import { type CounterValue, type CounterWindow, HOUR_MS } from "@askfolio/shared";
import {
  counterIdentity,
  hourStart,
  type MemorySeed,
  offTopicCounter,
  offTopicRevokes,
  PLACEHOLDER_SESSION_TTL_MS,
  raisedCount,
  sessionIdOfKey,
  windowEndOf,
} from "@askfolio/state";

type Entry = { value: CounterValue; expiresAt: number };

/** A session whose expiry an admission showed (the token's `exp`, in milliseconds). */
export type KnownSession = { sessionId: string; expiresAt: number };

export class CounterCache {
  readonly #counters = new Map<string, Entry>();
  /** Session id → expiry of the revocation entry. */
  readonly #revoked = new Map<string, number>();
  /** Session id → expiry of the session, as an admission or a first sighting gave it. */
  readonly #sessions = new Map<string, number>();
  #nextPrune = 0;

  /** Counters returned by an admission, after the increment; `session` when the input named one. */
  observeCounters(counters: readonly CounterValue[], now: number, session?: KnownSession): void {
    this.#prune(now);
    if (session !== undefined) this.#knowSession(session.sessionId, session.expiresAt);
    for (const counter of counters) this.#raise(counter, now);
  }

  /** A session known to be revoked. */
  observeRevocation(sessionId: string, now: number, expiresAt?: number): void {
    this.#prune(now);
    if (expiresAt !== undefined) this.#knowSession(sessionId, expiresAt);
    this.#revoked.set(sessionId, this.#sessionExpiry(sessionId, now));
  }

  /**
   * An off-topic answer was recorded: the session's off-topic counter goes up by one, and the
   * session is revoked when the count reaches the limit, as the store does.
   */
  observeOffTopic(sessionId: string, now: number, maxOffTopicPerSession: number): CounterValue {
    this.#prune(now);
    const base = offTopicCounter(sessionId);
    const identity = counterIdentity(base.key, base.window, base.windowStart);
    const counter = { ...base, count: (this.#counters.get(identity)?.value.count ?? 0) + 1 };
    this.#raise(counter, now);
    if (offTopicRevokes(counter.count, maxOffTopicPerSession)) {
      this.observeRevocation(sessionId, now);
    }
    return counter;
  }

  /** The counters and revocations a memory store recorded, merged at recovery. */
  merge(recorded: Omit<MemorySeed, "now">, now: number): void {
    this.observeCounters(recorded.counters, now);
    for (const sessionId of recorded.revokedSessions) this.observeRevocation(sessionId, now);
  }

  /** What a new memory store starts from: the counters of the current windows, the revocations. */
  seed(now: number): MemorySeed {
    this.#prune(now, true);
    return {
      now,
      counters: [...this.#counters.values()].map((entry) => ({ ...entry.value })),
      revokedSessions: [...this.#revoked.keys()],
    };
  }

  /** The cached value of one counter (tests and diagnostics). */
  countOf(key: string, window: CounterWindow, windowStart: number): number | null {
    return this.#counters.get(counterIdentity(key, window, windowStart))?.value.count ?? null;
  }

  /** Whether a session is known to be revoked. */
  isRevoked(sessionId: string): boolean {
    return this.#revoked.has(sessionId);
  }

  /** Entries held, counters and revocations (tests: pruning). */
  size(): number {
    return this.#counters.size + this.#revoked.size;
  }

  #raise(counter: CounterValue, now: number): void {
    const identity = counterIdentity(counter.key, counter.window, counter.windowStart);
    const stored = this.#counters.get(identity);
    const expiresAt = this.#expiryOf(counter, now);
    if (expiresAt <= now) return;
    this.#counters.set(identity, {
      value: { ...counter, count: raisedCount(stored?.value.count ?? null, counter.count) },
      expiresAt: Math.max(stored?.expiresAt ?? 0, expiresAt),
    });
  }

  #expiryOf(counter: CounterValue, now: number): number {
    const end = windowEndOf(counter.window, counter.windowStart);
    if (end !== null) return end;
    const sessionId = sessionIdOfKey(counter.key);
    return sessionId === null
      ? now + PLACEHOLDER_SESSION_TTL_MS
      : this.#sessionExpiry(sessionId, now);
  }

  /** The session's known expiry; a first sighting is bounded by the longest session TTL. */
  #sessionExpiry(sessionId: string, now: number): number {
    let expiresAt = this.#sessions.get(sessionId);
    if (expiresAt === undefined) {
      expiresAt = now + PLACEHOLDER_SESSION_TTL_MS;
      this.#sessions.set(sessionId, expiresAt);
    }
    return expiresAt;
  }

  #knowSession(sessionId: string, expiresAt: number): void {
    const known = this.#sessions.get(sessionId);
    if (known !== undefined && known >= expiresAt) return;
    this.#sessions.set(sessionId, expiresAt);
    for (const entry of this.#counters.values()) {
      if (entry.value.window === "life" && sessionIdOfKey(entry.value.key) === sessionId) {
        entry.expiresAt = Math.max(entry.expiresAt, expiresAt);
      }
    }
    const revokedUntil = this.#revoked.get(sessionId);
    if (revokedUntil !== undefined) this.#revoked.set(sessionId, Math.max(revokedUntil, expiresAt));
  }

  /** Drops what expired; at most once per UTC hour unless `force`. */
  #prune(now: number, force = false): void {
    if (!force && now < this.#nextPrune) return;
    this.#nextPrune = hourStart(now) + HOUR_MS;
    for (const [identity, entry] of this.#counters) {
      if (entry.expiresAt <= now) this.#counters.delete(identity);
    }
    for (const [sessionId, expiresAt] of this.#revoked) {
      if (expiresAt <= now) this.#revoked.delete(sessionId);
    }
    for (const [sessionId, expiresAt] of this.#sessions) {
      if (expiresAt <= now) this.#sessions.delete(sessionId);
    }
  }
}
