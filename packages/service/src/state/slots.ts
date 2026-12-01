// Concurrency slots (docs/03 §10, docs/05 §8.2, docs/06 §4.7): at most
// `ASKFOLIO_MAX_CONCURRENT_STREAMS` agent turns at once in the process and
// `ASKFOLIO_MAX_STREAMS_PER_SESSION` per session (chat and job offer together). They stay in
// process, since exactly one machine runs. A turn without a slot is refused with
// `429 rate_limited` and `Retry-After: 5`, before admission, so it consumes no quota. A slot is
// released exactly once, in a `finally` block, on success, error and abort alike, so no crash path
// can leak one. The turns in flight also give the budget reservation passed to admission
// (`reservedUsd`, docs/05 §9.2).
import { CONCURRENCY_RETRY_AFTER_SECONDS, TURN_RESERVATION_USD } from "@askfolio/shared";

export type SlotGrant =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly retryAfterSeconds: number };

export class ConcurrencySlots {
  readonly #global: number;
  readonly #perSession: number;
  #inFlight = 0;
  readonly #bySession = new Map<string, number>();

  constructor(options: { maxConcurrentStreams: number; maxStreamsPerSession: number }) {
    this.#global = options.maxConcurrentStreams;
    this.#perSession = options.maxStreamsPerSession;
  }

  /** Takes a slot for a turn of `sessionId`; the grant's `release` is idempotent. */
  acquire(sessionId: string): SlotGrant {
    const held = this.#bySession.get(sessionId) ?? 0;
    if (this.#inFlight >= this.#global || held >= this.#perSession) {
      return { ok: false, retryAfterSeconds: CONCURRENCY_RETRY_AFTER_SECONDS };
    }
    this.#inFlight += 1;
    this.#bySession.set(sessionId, held + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.#inFlight -= 1;
        const left = (this.#bySession.get(sessionId) ?? 1) - 1;
        if (left <= 0) this.#bySession.delete(sessionId);
        else this.#bySession.set(sessionId, left);
      },
    };
  }

  /**
   * Runs `turn` holding a slot of `sessionId`, released in `finally` whether it resolves, throws
   * or is aborted; a refusal when no slot is free.
   */
  async run<T>(
    sessionId: string,
    turn: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; retryAfterSeconds: number }> {
    const grant = this.acquire(sessionId);
    if (!grant.ok) return grant;
    try {
      return { ok: true, value: await turn() };
    } finally {
      grant.release();
    }
  }

  /** Agent turns in flight in the process. */
  inFlight(): number {
    return this.#inFlight;
  }

  /** The budget reserved for the turns in flight: `TURN_RESERVATION_USD` each (docs/05 §9.2). */
  reservedUsd(): number {
    return TURN_RESERVATION_USD * this.#inFlight;
  }
}
