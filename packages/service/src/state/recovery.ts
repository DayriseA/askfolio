// Recovery from degraded mode (docs/05 §8.5 "Recovery", D20). While degraded, every
// `ASKFOLIO_STATE_RETRY_MS` the service calls `ping` on Convex (the timer is `unref`, so it never
// keeps the process up, and a suspended machine simply resumes it). When a probe succeeds and no
// turn is in flight on the memory store, the replay gate closes and what remains to replay (the
// ledger rows, the counters of the current windows and the revocations recorded in memory) is cut
// into chunks, ledger rows first, each one `replayDegraded` call within the replay ceilings of
// `@askfolio/shared` (a margin under the per-mutation limits of Convex). Everything fits one chunk
// in the common case, hence one call. The chunks are built once, when the gate closes, so none
// carries memory content written after it. Each chunk that committed is marked replayed in the
// memory store, so the next probe resumes after it; the reference moves back to Convex
// (`StoreSwitch.restore`) only after the last chunk committed, with no memory turn in flight and
// nothing left to replay (a lease finished on memory during the replay leaves rows for the next
// probe). If a chunk fails, the service stays degraded and the next probe sends what was not
// marked. A chunk that timed out may still have committed: it is sent again, so its rows are
// counted twice, which errs on the safe side (docs/05 §8.5); counters (`max`) and revocations are
// idempotent. Question-log rows written in memory are never replayed. Probes never overlap.
import {
  type BudgetState,
  type CounterValue,
  REPLAY_CHUNK_MAX_ELEMENTS,
  REPLAY_CHUNK_MAX_READS,
  REPLAY_CHUNK_MAX_WRITES,
  REPLAY_COSTS,
  type StateStore,
} from "@askfolio/shared";
import {
  errorClassOf,
  isStateUnavailableError,
  type MemoryStateStore,
  type ReplayExport,
  wellFormed,
  windowEndOf,
} from "@askfolio/state";
import type { Logger } from "../logger.js";
import type { Clock } from "./clock.js";
import type { StoreSwitch } from "./degraded.js";

/** What one probe did. */
export type ProbeOutcome =
  /** Not degraded, or another probe was running. */
  | "idle"
  /** `ping` failed: still degraded. */
  | "unreachable"
  /**
   * Convex answers, but a turn is in flight on the memory store, or memory received content
   * during the replay: still degraded, the next probe replays the rest.
   */
  | "busy"
  /** A replay chunk failed: still degraded; the chunks that committed are not sent again. */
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
  /** Receives the `BudgetState` each replay call returned (the remote budget mirror). */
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

/** One `replayDegraded` call's worth of what memory recorded (the call adds `now`). */
export type ReplayChunk = ReplayExport;

type Cost = { readonly writes: number; readonly reads: number };

function emptyChunk(): ReplayChunk {
  return { spend: [], counters: [], revokedSessions: [] };
}

/**
 * `pending` cut into chunks, in order (ledger rows, then counters, then revocations), each one
 * within `REPLAY_CHUNK_MAX_ELEMENTS` per array and, every element counted at its worst case
 * (`REPLAY_COSTS`), within `REPLAY_CHUNK_MAX_WRITES` and `REPLAY_CHUNK_MAX_READS`. Always at
 * least one chunk, empty when nothing is pending (the call still returns the budget state).
 */
export function replayChunks(pending: ReplayExport): ReplayChunk[] {
  const chunks: ReplayChunk[] = [];
  let chunk = emptyChunk();
  let writes = REPLAY_COSTS.call.writes;
  let reads = REPLAY_COSTS.call.reads;
  // Makes room in the current chunk for one more element of an array holding `length` elements.
  const room = (length: number, cost: Cost): void => {
    if (
      length >= REPLAY_CHUNK_MAX_ELEMENTS ||
      writes + cost.writes > REPLAY_CHUNK_MAX_WRITES ||
      reads + cost.reads > REPLAY_CHUNK_MAX_READS
    ) {
      chunks.push(chunk);
      chunk = emptyChunk();
      writes = REPLAY_COSTS.call.writes;
      reads = REPLAY_COSTS.call.reads;
    }
    writes += cost.writes;
    reads += cost.reads;
  };
  for (const row of pending.spend) {
    room(chunk.spend.length, REPLAY_COSTS.spend);
    chunk.spend.push(row);
  }
  for (const counter of pending.counters) {
    room(chunk.counters.length, REPLAY_COSTS.counter);
    chunk.counters.push(counter);
  }
  for (const sessionId of pending.revokedSessions) {
    room(chunk.revokedSessions.length, REPLAY_COSTS.revocation);
    chunk.revokedSessions.push(sessionId);
  }
  chunks.push(chunk);
  return chunks;
}

/** What `store` still has to replay at `now`; counters of ended windows are never sent. */
function pendingAt(store: MemoryStateStore, now: number): ReplayExport {
  const pending = store.pendingReplay();
  return { ...pending, counters: currentWindows(pending.counters, now) };
}

function isEmpty(pending: ReplayExport): boolean {
  return (
    pending.spend.length === 0 &&
    pending.counters.length === 0 &&
    pending.revokedSessions.length === 0
  );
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
      // From here to the chunks, nothing awaits: no call can reach the memory store in between.
      const memory = this.#switch.memory;
      const store = this.#switch.memoryStore;
      if (memory === null || store === null) return "idle";
      if (memory.inFlight > 0) return "busy";
      const openGate = this.#switch.closeGate();
      const chunks = replayChunks(pendingAt(store, this.#clock()));
      let committed = 0;
      try {
        for (const chunk of chunks) {
          const budget = await this.#remote.replayDegraded(
            wellFormed({ now: this.#clock(), ...chunk }),
          );
          // Committed: never sent again, even if the replay fails at a later chunk.
          store.markReplayed(chunk);
          committed += 1;
          this.#onBudget(budget);
        }
        const now = this.#clock();
        if (memory.inFlight > 0 || !isEmpty(pendingAt(store, now))) {
          this.#logger.info(
            { event: "state_recovery_deferred", chunks: chunks.length },
            "memory received state during the replay: the next probe replays the rest",
          );
          return "busy";
        }
        this.#switch.restore(store.exportForReplay(), now);
        return "recovered";
      } catch (error) {
        this.#logger.warn(
          {
            event: "state_recovery_failed",
            errorClass: classOf(error),
            unavailable: isStateUnavailableError(error),
            committedChunks: committed,
            chunks: chunks.length,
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
