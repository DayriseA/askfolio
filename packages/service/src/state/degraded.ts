// Degraded mode: the store switch (docs/05 §8.5, D15). Every decision to leave or return to
// Convex is taken here, so the classification of docs/05 §8.5 is testable in isolation:
//
// - `switchesToDegraded`: only a `StateUnavailableError` of a Convex call switches: a transport
//   failure (connection error, HTTP 5xx), a call past `ASKFOLIO_STATE_TIMEOUT_MS`, a refusal by the
//   deployment itself (a Free plan cap, functions not deployed), or the guard's
//   `state_unauthorized`. `classifyStateError` of `@askfolio/state` gives the class. A
//   `StateFunctionError` (argument validation, a handler error: what visitor input could provoke),
//   any other error, and every error of a memory store never switch.
// - `StoreSwitch.degradeNow`: one reference moves to a new `MemoryStateStore` seeded from the
//   counter cache (never from zero, unless the process never saw Convex), its hourly retention
//   started; `state_degraded` is logged at `error` with the operation, the reason and the error
//   class only, never arguments; health reports `state: "degraded"`; the recovery probe starts.
// - `StoreSwitch.restore`: after the last replay chunk committed (recovery.ts), the reference moves
//   back to Convex, the memory store's counters and revocations are merged into the cache, the
//   memory store is dropped (the next switch builds a fresh one), `state_recovered` is logged.
//
// The replay gate: while the replay chunks are in flight, no call may reach the memory store being
// replayed (its writes would be lost when it is dropped). Calls wait for the gate, then run on the
// store in use once the replay settled. Each side counts the turns admitted on it and not finished
// yet: recovery waits until the memory side has none, and the reservation passed to admissions
// covers them.
import {
  type CounterValue,
  CounterValueSchema,
  SessionIdSchema,
  type StateStore,
  type StateStoreState,
} from "@askfolio/shared";
import {
  errorClassOf,
  isStateUnavailableError,
  MemoryStateStore,
  type ReplayExport,
  type StateUnavailableError,
} from "@askfolio/state";
import type { StateStatusProvider } from "../health.js";
import type { Logger } from "../logger.js";
import type { Clock } from "./clock.js";
import type { CounterCache } from "./counter-cache.js";
import type { DegradedBudget } from "./degraded-budget.js";

/** Which implementation a side is. */
export type StoreKind = "convex" | "memory";

/** One store the holder can call, and the turns in flight on it. */
export class StoreSide {
  readonly kind: StoreKind;
  readonly store: StateStore;
  /** `true` for the memory store of degraded mode (not for a development memory store). */
  readonly degraded: boolean;
  #inFlight = 0;

  constructor(kind: StoreKind, store: StateStore, degraded: boolean) {
    this.kind = kind;
    this.store = store;
    this.degraded = degraded;
  }

  /** Turns admitted on this side and not finished yet. */
  get inFlight(): number {
    return this.#inFlight;
  }

  /** Counts one turn in flight; the returned function ends it, once. */
  begin(): () => void {
    this.#inFlight += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#inFlight -= 1;
    };
  }
}

/** Whether a failed call on `side` switches the process to degraded mode. */
export function switchesToDegraded(
  side: StoreSide,
  error: unknown,
): error is StateUnavailableError {
  return side.kind === "convex" && !side.degraded && isStateUnavailableError(error);
}

export type StoreSwitchOptions = {
  /** The configured store; switching applies only when it is Convex. */
  primary: StateStore;
  kind: StoreKind;
  clock: Clock;
  logger: Logger;
  cache: CounterCache;
  budget: DegradedBudget;
  /** Called when the process enters degraded mode (starts the recovery probe). */
  onDegraded?: () => void;
  /** Called when the process is back on Convex (stops the recovery probe). */
  onRecovered?: () => void;
};

type Gate = { promise: Promise<void>; open: () => void };

export class StoreSwitch implements StateStatusProvider {
  readonly primary: StoreSide;
  readonly #clock: Clock;
  readonly #logger: Logger;
  readonly #cache: CounterCache;
  readonly #budget: DegradedBudget;
  readonly #onDegraded: () => void;
  readonly #onRecovered: () => void;
  #memoryStore: MemoryStateStore | null = null;
  #memory: StoreSide | null = null;
  #gate: Gate | null = null;
  #generation = 0;

  constructor(options: StoreSwitchOptions) {
    this.primary = new StoreSide(options.kind, options.primary, false);
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#cache = options.cache;
    this.#budget = options.budget;
    this.#onDegraded = options.onDegraded ?? (() => undefined);
    this.#onRecovered = options.onRecovered ?? (() => undefined);
  }

  /** Whether degraded mode can apply: the configured store is Convex. */
  get enabled(): boolean {
    return this.primary.kind === "convex";
  }

  /** Whether the process answers from the degraded memory store. */
  get degraded(): boolean {
    return this.#memory !== null;
  }

  /**
   * Bumped by every return to Convex: a Convex call that started under an older generation and
   * fails as an outage reports a state that is already over (the holder retries it on the store in
   * use instead of switching).
   */
  get generation(): number {
    return this.#generation;
  }

  /** The degraded memory side, `null` when not degraded. */
  get memory(): StoreSide | null {
    return this.#memory;
  }

  /** The degraded memory store itself (recovery exports it), `null` when not degraded. */
  get memoryStore(): MemoryStateStore | null {
    return this.#memoryStore;
  }

  /** The health `state` field. */
  current(): StateStoreState {
    return this.degraded ? "degraded" : "ok";
  }

  /** Turns in flight on every side. */
  inFlightTurns(): number {
    return this.primary.inFlight + (this.#memory?.inFlight ?? 0);
  }

  /** The side new calls use; `null` while the replay gate is closed (wait for `gateOpened`). */
  sideNow(): StoreSide | null {
    if (this.#gate !== null) return null;
    return this.#memory ?? this.primary;
  }

  /** Resolves when the replay gate opens (at once when it is open). */
  gateOpened(): Promise<void> {
    return this.#gate?.promise ?? Promise.resolve();
  }

  /**
   * Enters degraded mode after `error` on a Convex call of `operation`, unless already degraded,
   * and returns the memory side the call is retried on; `null` while the replay gate is closed.
   */
  degradeNow(operation: string, error: StateUnavailableError): StoreSide | null {
    if (this.#gate !== null) return null;
    if (this.#memory !== null) return this.#memory;
    const now = this.#clock();
    const store = new MemoryStateStore({ seed: this.#validSeed(now), clock: this.#clock });
    store.startRetention();
    this.#memoryStore = store;
    this.#memory = new StoreSide("memory", store, true);
    this.#budget.reset();
    this.#logger.error(
      { event: "state_degraded", operation, reason: error.reason, errorClass: error.errorClass },
      "state store unreachable: answering from memory (degraded mode)",
    );
    this.#onDegraded();
    return this.#memory;
  }

  /**
   * Values seen from Convex while degraded (a turn admitted before the switch, finishing late)
   * raise the memory store's counters and revocations, so memory never counts less than Convex.
   */
  raiseMemory(counters: readonly CounterValue[], revokedSessions: readonly string[]): void {
    const store = this.#memoryStore;
    if (store === null || (counters.length === 0 && revokedSessions.length === 0)) return;
    store
      .replayDegraded({
        now: this.#clock(),
        spend: [],
        counters: [...counters],
        revokedSessions: [...revokedSessions],
      })
      .catch((error: unknown) => {
        this.#logger.error(
          { event: "state_memory_raise_failed", errorClass: errorClassOf(error) },
          "cannot raise the memory counters",
        );
      });
  }

  /** Closes the replay gate; the returned function opens it. */
  closeGate(): () => void {
    let open: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    const gate: Gate = { promise, open };
    this.#gate = gate;
    return () => {
      if (this.#gate === gate) this.#gate = null;
      gate.open();
    };
  }

  /**
   * Back on Convex once every chunk of the replay committed; `recorded` is the full export,
   * `replayedSpendRows` the ledger rows the last probe replayed.
   */
  restore(recorded: ReplayExport, now: number, replayedSpendRows: number): void {
    if (this.#memoryStore === null) return;
    this.#cache.merge(recorded, now);
    this.#memoryStore.stopRetention();
    this.#memoryStore = null;
    this.#memory = null;
    this.#generation += 1;
    this.#budget.reset();
    this.#logger.info(
      { event: "state_recovered", replayedSpendRows },
      "state store reachable again: back on Convex",
    );
    this.#onRecovered();
  }

  /**
   * The cache's seed, each entry checked on its own against the schemas the memory store applies,
   * so that one bad entry never stops the switch; the number dropped is logged, never the values.
   */
  #validSeed(now: number) {
    const seed = this.#cache.seed(now);
    const counters = seed.counters.filter(
      (counter) => CounterValueSchema.safeParse(counter).success,
    );
    const revokedSessions = seed.revokedSessions.filter(
      (sessionId) => SessionIdSchema.safeParse(sessionId).success,
    );
    const dropped =
      seed.counters.length - counters.length + seed.revokedSessions.length - revokedSessions.length;
    if (dropped > 0) {
      this.#logger.warn(
        { event: "state_seed_entries_dropped", dropped },
        "invalid counter cache entries left out of the memory seed",
      );
    }
    return { now, counters, revokedSessions };
  }

  /** Stops the memory store's retention timer (shutdown). */
  stop(): void {
    this.#memoryStore?.stopRetention();
  }
}
