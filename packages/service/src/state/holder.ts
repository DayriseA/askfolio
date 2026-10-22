// The one object through which the service reaches its state (docs/05 §8, D19). Every caller
// uses the holder, never a store directly, so that degraded mode (task 16) can move the
// reference to the process's `MemoryStateStore` and back with `replace`, in one place.
//
// What the holder adds to every call, whatever the implementation behind it:
// - every string of the arguments made well formed (`toWellFormed()`, docs/05 §8), so no visitor
//   input can make a store validator reject a call;
// - the `BudgetState` the call returned, refusals included, fed to the budget mirror (health);
// - a log line with the operation name, its duration and, on failure, the error class only:
//   never the arguments (IP hashes, visitor text) nor the error message.
import type {
  Admission,
  AdmitTurnInput,
  AdmittedTurn,
  BudgetState,
  CreateSessionInput,
  FinishTurnInput,
  FinishTurnResult,
  ObservationInput,
  RecordSpendInput,
  ReplayInput,
  StateStore,
} from "@askfolio/shared";
import { errorClassOf, isStateUnavailableError, wellFormed } from "@askfolio/state";
import type { Logger } from "../logger.js";

/** Which implementation the holder currently uses. */
export type StoreKind = "convex" | "memory";

export type StateHolderOptions = {
  store: StateStore;
  kind: StoreKind;
  logger: Logger;
  /** Receives every `BudgetState` a call returned (the budget mirror). */
  onBudget: (state: BudgetState) => void;
};

export class StateHolder implements StateStore {
  #store: StateStore;
  #kind: StoreKind;
  readonly #logger: Logger;
  readonly #onBudget: (state: BudgetState) => void;

  constructor(options: StateHolderOptions) {
    this.#store = options.store;
    this.#kind = options.kind;
    this.#logger = options.logger;
    this.#onBudget = options.onBudget;
  }

  /** The implementation in use. */
  get kind(): StoreKind {
    return this.#kind;
  }

  /** The store in use (task 16 reads it to switch). */
  get store(): StateStore {
    return this.#store;
  }

  /** Moves the reference to another store: the seam of degraded mode (task 16). */
  replace(store: StateStore, kind: StoreKind): void {
    this.#store = store;
    this.#kind = kind;
  }

  dailySalt(day: string, candidate: Uint8Array): Promise<Uint8Array> {
    return this.#call("dailySalt", (store) => store.dailySalt(wellFormed(day), candidate));
  }

  async createSession(input: CreateSessionInput): Promise<Admission<null>> {
    const result = await this.#call("createSession", (store) =>
      store.createSession(wellFormed(input)),
    );
    this.#onBudget(result.budget);
    return result;
  }

  async admitTurn(input: AdmitTurnInput): Promise<Admission<AdmittedTurn>> {
    const result = await this.#call("admitTurn", (store) => store.admitTurn(wellFormed(input)));
    this.#onBudget(result.budget);
    return result;
  }

  async finishTurn(input: FinishTurnInput): Promise<FinishTurnResult> {
    const result = await this.#call("finishTurn", (store) => store.finishTurn(wellFormed(input)));
    this.#onBudget(result.budget);
    return result;
  }

  async recordSpend(input: RecordSpendInput): Promise<BudgetState> {
    const result = await this.#call("recordSpend", (store) => store.recordSpend(wellFormed(input)));
    this.#onBudget(result);
    return result;
  }

  async replayDegraded(input: ReplayInput): Promise<BudgetState> {
    const result = await this.#call("replayDegraded", (store) =>
      store.replayDegraded(wellFormed(input)),
    );
    this.#onBudget(result);
    return result;
  }

  recordObservation(input: ObservationInput): Promise<void> {
    return this.#call("recordObservation", (store) => store.recordObservation(wellFormed(input)));
  }

  async budgetState(day: string): Promise<BudgetState> {
    const result = await this.#call("budgetState", (store) => store.budgetState(wellFormed(day)));
    this.#onBudget(result);
    return result;
  }

  ping(): Promise<void> {
    return this.#call("ping", (store) => store.ping());
  }

  async #call<T>(operation: string, run: (store: StateStore) => Promise<T>): Promise<T> {
    const start = performance.now();
    const store = this.#kind;
    try {
      const result = await run(this.#store);
      this.#logger.debug(
        { event: "state_call", operation, store, durationMs: elapsed(start) },
        "state store call",
      );
      return result;
    } catch (error) {
      this.#logger.warn(
        {
          event: "state_call_failed",
          operation,
          store,
          durationMs: elapsed(start),
          errorClass: errorClassOf(error),
          unavailable: isStateUnavailableError(error),
        },
        "state store call failed",
      );
      throw error;
    }
  }
}

function elapsed(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}
