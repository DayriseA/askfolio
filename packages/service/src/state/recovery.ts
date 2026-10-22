// Recovery from degraded mode (docs/05 §8.5 "Recovery", D20). While degraded, every
// `ASKFOLIO_STATE_RETRY_MS` the service calls `ping` on Convex (the timer is `unref`, so it never
// keeps the process up, and a suspended machine simply resumes it). When a probe succeeds and no
// turn is in flight on the memory store, one `replayDegraded` mutation sends the ledger rows, the
// counters of the current windows and the revocations recorded in memory, so the day's remote
// total and the quotas include the outage; then the reference moves back to Convex
// (`StoreSwitch.restore`). If the replay fails, the service stays degraded and tries again at the
// next probe. A timed-out replay may still have committed: its rows are then counted twice, which
// errs on the safe side (docs/05 §8.5). Question-log rows written in memory are never replayed.
// Probes never overlap.
import type { BudgetState, CounterValue, StateStore } from "@askfolio/shared";
import { errorClassOf, isStateUnavailableError, wellFormed, windowEndOf } from "@askfolio/state";
import type { Logger } from "../logger.js";
import type { Clock } from "./clock.js";
import type { StoreSwitch } from "./degraded.js";

/** What one probe did. */
export type ProbeOutcome =
  /** Not degraded, or another probe was running. */
  | "idle"
  /** `ping` failed: still degraded. */
  | "unreachable"
  /** Convex answers, but a turn is in flight on the memory store: the next probe tries again. */
  | "busy"
  /** The replay failed: still degraded. */
  | "replay_failed"
  /** Back on Convex. */
  | "recovered";

/** The timer functions of the probe (tests pass a manual scheduler). */
export type ProbeScheduler = {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

export const systemScheduler: ProbeScheduler = {
  setInterval(run, ms) {
    const handle = setInterval(run, ms);
    handle.unref();
    return handle;
  },
  clearInterval(handle) {
    clearInterval(handle as ReturnType<typeof setInterval>);
  },
};

export type RecoveryOptions = {
  /** The Convex store (never the holder: the probe and the replay must not switch). */
  remote: StateStore;
  switch: StoreSwitch;
  clock: Clock;
  logger: Logger;
  /** `ASKFOLIO_STATE_RETRY_MS`. */
  retryMs: number;
  /** Receives the `BudgetState` the replay returned (the remote budget mirror). */
  onBudget: (state: BudgetState) => void;
  scheduler?: ProbeScheduler;
};

/** Counters whose window has not ended at `now` (`life` counters always). */
export function currentWindows(counters: readonly CounterValue[], now: number): CounterValue[] {
  return counters.filter((counter) => {
    const end = windowEndOf(counter.window, counter.windowStart);
    return end === null || end > now;
  });
}

export class Recovery {
  readonly #remote: StateStore;
  readonly #switch: StoreSwitch;
  readonly #clock: Clock;
  readonly #logger: Logger;
  readonly #retryMs: number;
  readonly #onBudget: (state: BudgetState) => void;
  readonly #scheduler: ProbeScheduler;
  #timer: unknown = null;
  #probing = false;

  constructor(options: RecoveryOptions) {
    this.#remote = options.remote;
    this.#switch = options.switch;
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#retryMs = options.retryMs;
    this.#onBudget = options.onBudget;
    this.#scheduler = options.scheduler ?? systemScheduler;
  }

  /** Starts the periodic probe (entering degraded mode); idempotent. */
  start(): void {
    if (this.#timer !== null) return;
    this.#timer = this.#scheduler.setInterval(() => {
      void this.probe();
    }, this.#retryMs);
  }

  /** Stops the periodic probe (recovery, shutdown); idempotent. */
  stop(): void {
    if (this.#timer === null) return;
    this.#scheduler.clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Whether the periodic probe runs. */
  get running(): boolean {
    return this.#timer !== null;
  }

  /** One probe: `ping`, then, when no memory turn is in flight, the replay and the switch back. */
  async probe(): Promise<ProbeOutcome> {
    if (this.#probing || !this.#switch.degraded) return "idle";
    this.#probing = true;
    try {
      try {
        await this.#remote.ping();
      } catch (error) {
        this.#logger.debug(
          { event: "state_probe_failed", errorClass: classOf(error) },
          "state store still unreachable",
        );
        return "unreachable";
      }
      // From here to the export, nothing awaits: no call can reach the memory store in between.
      const memory = this.#switch.memory;
      const store = this.#switch.memoryStore;
      if (memory === null || store === null) return "idle";
      if (memory.inFlight > 0) return "busy";
      const openGate = this.#switch.closeGate();
      try {
        const recorded = store.exportForReplay();
        const now = this.#clock();
        const budget = await this.#remote.replayDegraded(
          wellFormed({
            now,
            spend: recorded.spend,
            counters: currentWindows(recorded.counters, now),
            revokedSessions: recorded.revokedSessions,
          }),
        );
        this.#onBudget(budget);
        this.#switch.restore(recorded, now);
        return "recovered";
      } catch (error) {
        this.#logger.warn(
          {
            event: "state_recovery_failed",
            errorClass: classOf(error),
            unavailable: isStateUnavailableError(error),
          },
          "replay to the state store failed: staying in degraded mode",
        );
        return "replay_failed";
      } finally {
        openGate();
      }
    } finally {
      this.#probing = false;
    }
  }
}

/** The underlying error class of a state store error, else the error's own class. */
function classOf(error: unknown): string {
  return typeof error === "object" && error !== null && "errorClass" in error
    ? String((error as { errorClass: unknown }).errorClass)
    : errorClassOf(error);
}
