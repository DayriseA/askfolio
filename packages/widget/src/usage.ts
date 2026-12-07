// What a client keeps of the day's limits (docs/03-api-contract.md §2.2, docs/08-widget.md §7,
// docs/14-headless-client.md §5): the visitor's share and the service's budget, as the service
// last said them, for the UTC day they are of. The widget (lifecycle.ts) and the headless client
// (client.ts) both keep them here, so the rule is written once.
//
// The rule (task 67, the owner's decision of 2026-12-06): what a response says of the day's
// limits is dated by the moment its request was sent, by the visitor's clock. A response whose
// request was sent before a 00:00 UTC and that is read at or after it says nothing the client
// can use: the service may have counted the day before or the new day, and nothing in the
// contract tells which. Its fields are dropped and what is held stays (a value of the new day,
// received meanwhile from another response, included). This errs on the harmless side: a dropped
// value costs a gauge or a line until the service speaks again, a stale one costs the visitor a
// day.
//
// A client module (task 44, the headless client): it imports only other client modules and
// zod-free values of `@askfolio/shared`, and touches no DOM at import time.
import type { Usage } from "./stream.js";

/** The first 00:00 UTC after `now`, in ms since epoch. */
export function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

const NOTHING: Usage = Object.freeze({ share: null, level: null });

/** The share and the budget last said, for the UTC day of the request that carried them. */
export class DayUsage {
  #usage: Usage = NOTHING;
  /** The 00:00 UTC at which what is held stops holding. */
  #until = 0;

  /**
   * Keeps what a response said; a field it did not say keeps its last value. `sentAt` is when
   * its request was sent (a moment taken earlier than the request only drops more); `now`, when
   * the response is read.
   */
  receive(usage: Usage, sentAt: number, now: number = Date.now()): void {
    if (usage.share === null && usage.level === null) return;
    const until = nextUtcMidnight(sentAt);
    // Read at or after the 00:00 UTC that followed its send. This also covers a response sent
    // on a day before the one held: what is held was sent no later than `now`, so its day ends
    // after `until`. What is held never moves back to an older day.
    if (now >= until) return;
    if (until > this.#until) {
      this.#usage = NOTHING;
      this.#until = until;
    }
    this.#usage = {
      share: usage.share ?? this.#usage.share,
      level: usage.level ?? this.#usage.level,
    };
  }

  /** What holds at `now`: nothing once the day of the values held has ended. */
  read(now: number = Date.now()): Usage {
    return now < this.#until ? this.#usage : NOTHING;
  }
}
