// The one object through which the service reaches its state (docs/05 §8, §8.5, D19, D20). Every
// caller uses the holder, never a store directly. Behind it sits the configured store and, when
// that store is Convex, the switch of degraded mode (`degraded.ts`): a call that fails with
// `StateUnavailableError` moves the single reference to a `MemoryStateStore` seeded from the
// counter cache and is retried once there; any other error reaches the caller unchanged.
//
// What the holder adds to every call, whatever the store behind it:
// - every string of the arguments made well formed (`toWellFormed()`, docs/05 §8), so no visitor
//   input can make a store validator reject a call;
// - on a degraded memory admission, the degraded budget of the day as the budget argument
//   (`degraded-budget.ts`); on every admission, a reservation of at least `TURN_RESERVATION_USD` per turn in
//   flight on any side (docs/05 §9.2);
// - the `BudgetState` the call returned, refusals included, fed to the remote budget mirror for
//   the configured store or to the degraded budget for the memory store of degraded mode (health);
// - the counters and revocations admissions and finishes show, fed to the counter cache, the
//   visitor's spend counter (D31) among them;
// - a log line with the operation name, the store kind, its duration and, on failure, the error
//   class only: never the arguments (IP hashes, visitor text) nor the error message.
//
// Turns: `admitTurn` returns, with an admitted turn, a `TurnLease` bound to the store the turn was
// admitted on. The turn finishes on that store (`lease.finish`; a Convex finish that fails as an
// outage is retried on memory, like any call), and it counts as in flight on that side until
// then, so recovery never replays a memory store with a turn still running on it.
import {
  type Admission,
  type AdmitTurnInput,
  type AdmittedTurn,
  type BudgetLevel,
  type BudgetState,
  type CounterValue,
  type CreateSessionInput,
  type FinishTurnInput,
  type FinishTurnResult,
  type HealthBudget,
  largerUsd,
  type ObservationInput,
  type RecordSpendInput,
  type StateStore,
  type StateStoreState,
  smallerUsd,
  TURN_RESERVATION_USD,
  type VisitorSpend,
} from "@askfolio/shared";
import {
  errorClassOf,
  isStateFunctionError,
  isStateUnavailableError,
  wellFormed,
} from "@askfolio/state";
import type { BudgetStateProvider, StateStatusProvider } from "../health.js";
import type { Logger } from "../logger.js";
import type { BudgetMirror } from "./budget-mirror.js";
import { type Clock, utcDay } from "./clock.js";
import { CounterCache } from "./counter-cache.js";
import { type StoreKind, type StoreSide, StoreSwitch, switchesToDegraded } from "./degraded.js";
import { type BudgetHeadroom, DegradedBudget } from "./degraded-budget.js";
import { type ProbeOutcome, type ProbeScheduler, Recovery } from "./recovery.js";

export type { StoreKind } from "./degraded.js";

export type StateHolderOptions = {
  /** The configured store: Convex, or the memory store of a development service. */
  store: StateStore;
  kind: StoreKind;
  logger: Logger;
  clock: Clock;
  /** The remote budget mirror: every `BudgetState` of the configured store. */
  budget: BudgetMirror;
  /** `ASKFOLIO_DAILY_BUDGET_USD`. */
  budgetUsd: number;
  /** `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`. */
  degradedBudgetFraction: number;
  /** `ASKFOLIO_STATE_RETRY_MS`. */
  retryMs: number;
  /** Timer of the recovery probe (tests); `setInterval` with `unref` by default. */
  scheduler?: ProbeScheduler;
};

/** A turn admitted on one side: it finishes there and counts as in flight until then. */
export type TurnLease = {
  /** The store the turn was admitted on. */
  readonly kind: StoreKind;
  /** Whether that store is the memory store of degraded mode. */
  readonly degraded: boolean;
  /**
   * `finishTurn` on the turn's store, once. A function error (argument validation, a handler
   * error) reaches the caller after the turn's ledger rows were retried alone with `recordSpend`,
   * so spend is never lost. Ends the turn in every case.
   */
  finish(input: FinishTurnInput): Promise<FinishTurnResult>;
  /** `recordObservation` on the store the turn finished on (docs/05 §5.7). */
  recordObservation(input: ObservationInput): Promise<void>;
  /** Ends the turn without finishing it (a route's `finally`); idempotent. */
  release(): void;
};

export type TurnAdmission = {
  admission: Admission<AdmittedTurn>;
  /** The lease of an admitted turn; `null` when the admission refused. */
  turn: TurnLease | null;
};

type Ran<T> = { value: T; side: StoreSide };

export class StateHolder {
  readonly #logger: Logger;
  readonly #clock: Clock;
  readonly #mirror: BudgetMirror;
  readonly #cache = new CounterCache();
  readonly #budget: DegradedBudget;
  readonly #switch: StoreSwitch;
  readonly #recovery: Recovery;

  constructor(options: StateHolderOptions) {
    this.#logger = options.logger;
    this.#clock = options.clock;
    this.#mirror = options.budget;
    let degraded = (): boolean => false;
    this.#budget = new DegradedBudget({
      clock: options.clock,
      budgetUsd: options.budgetUsd,
      fraction: options.degradedBudgetFraction,
      remote: options.budget,
      isDegraded: () => degraded(),
    });
    let recovery: Recovery | null = null;
    this.#switch = new StoreSwitch({
      primary: options.store,
      kind: options.kind,
      clock: options.clock,
      logger: options.logger,
      cache: this.#cache,
      budget: this.#budget,
      onDegraded: () => recovery?.start(),
      onRecovered: () => recovery?.stop(),
    });
    degraded = () => this.#switch.degraded;
    this.#recovery = new Recovery({
      remote: options.store,
      switch: this.#switch,
      clock: options.clock,
      logger: options.logger,
      retryMs: options.retryMs,
      onBudget: (state) => this.#mirror.observe(state),
      ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }),
    });
    recovery = this.#recovery;
  }

  /** The implementation in use. */
  get kind(): StoreKind {
    return (this.#switch.memory ?? this.#switch.primary).kind;
  }

  /** The store in use. */
  get store(): StateStore {
    return (this.#switch.memory ?? this.#switch.primary).store;
  }

  /** Whether the service answers from the memory store of degraded mode. */
  get degraded(): boolean {
    return this.#switch.degraded;
  }

  /** The health `state` field. */
  readonly status: StateStatusProvider = {
    current: (): StateStoreState => this.#switch.current(),
  };

  /** The health `budget` field, in every mode (the degraded budget while degraded). */
  readonly healthBudget: BudgetStateProvider = {
    current: (): HealthBudget => this.#budget.current(),
    level: (): BudgetLevel => this.#budget.level(),
  };

  /** The budget level clients read (docs/03 §2.2), in the current mode. */
  budgetLevel(): BudgetLevel {
    return this.#budget.level();
  }

  /** The degraded allowance of `day`, in USD (diagnostics and tests). */
  degradedAllowanceFor(day: string): number {
    return this.#budget.allowanceFor(day);
  }

  /**
   * The budget of the current UTC day in the current mode and what remains of it (the remote
   * mirror, or the degraded budget while degraded): observation mode skips its judge calls below
   * 10 % (docs/05 §5.7, task 19).
   */
  budgetHeadroom(): BudgetHeadroom {
    return this.#budget.headroomFor(utcDay(this.#clock()));
  }

  /** The counter cache (tests and diagnostics). */
  get counterCache(): CounterCache {
    return this.#cache;
  }

  /** Turns admitted and not finished, on every side. */
  inFlightTurns(): number {
    return this.#switch.inFlightTurns();
  }

  /** Whether the recovery probe runs. */
  get probing(): boolean {
    return this.#recovery.running;
  }

  /** One recovery probe now (the timer calls the same). */
  probe(): Promise<ProbeOutcome> {
    return this.#recovery.probe();
  }

  /** Stops the background work: the recovery probe and the memory store's retention. */
  stop(): void {
    this.#recovery.stop();
    this.#switch.stop();
  }

  async dailySalt(day: string, candidate: Uint8Array): Promise<Uint8Array> {
    const validDay = wellFormed(day);
    const { value } = await this.#call("dailySalt", (side) =>
      side.store.dailySalt(validDay, candidate),
    );
    return value;
  }

  async createSession(input: CreateSessionInput): Promise<Admission<null>> {
    const valid = wellFormed(input);
    const { value, side } = await this.#call("createSession", (s) =>
      s.store.createSession(this.#admissionInput(s, valid)),
    );
    this.#observeBudget(side, value.budget);
    this.#observeVisitorSpend(side, value.visitorSpend, valid.now);
    if (value.ok) {
      this.#observeCounters(side, value.counters, valid.now, {
        sessionId: valid.sessionId,
        expiresAt: valid.expiresAt,
      });
    }
    return value;
  }

  async admitTurn(input: AdmitTurnInput): Promise<TurnAdmission> {
    const valid = wellFormed(input);
    // The turn counts as in flight on its side from before the call, so no recovery can start
    // between the admission and the lease; it ends again when the admission refuses or fails.
    const inFlight: { end: () => void } = { end: () => undefined };
    const { value: admission, side } = await this.#call("admitTurn", (s) => {
      inFlight.end();
      const admissionInput = this.#admissionInput(s, valid);
      inFlight.end = s.begin();
      return s.store.admitTurn(admissionInput);
    }).catch((error: unknown) => {
      inFlight.end();
      throw error;
    });
    this.#observeBudget(side, admission.budget);
    this.#observeVisitorSpend(side, admission.visitorSpend, valid.now);
    if (!admission.ok) {
      inFlight.end();
      if (admission.code === "unauthorized" && valid.session.expiresAt > valid.now) {
        // A valid, unexpired token refused: the session is revoked in the store.
        this.#observeRevocation(side, valid.session.sessionId, valid.now, valid.session.expiresAt);
      }
      return { admission, turn: null };
    }
    this.#observeCounters(side, admission.counters, valid.now, {
      sessionId: valid.session.sessionId,
      expiresAt: valid.session.expiresAt,
    });
    return { admission, turn: this.#lease(side, inFlight.end) };
  }

  async recordSpend(input: RecordSpendInput): Promise<BudgetState> {
    const { value, side } = await this.#recordSpend(wellFormed(input));
    return this.#observedBudget(side, value);
  }

  async recordObservation(input: ObservationInput): Promise<void> {
    const valid = wellFormed(input);
    await this.#call("recordObservation", (side) => side.store.recordObservation(valid));
  }

  async budgetState(day: string): Promise<BudgetState> {
    const validDay = wellFormed(day);
    const { value, side } = await this.#call("budgetState", (s) => s.store.budgetState(validDay));
    return this.#observedBudget(side, value);
  }

  async ping(): Promise<void> {
    await this.#call("ping", (side) => side.store.ping());
  }

  #lease(admittedOn: StoreSide, end: () => void): TurnLease {
    let finishedOn = admittedOn;
    let finished = false;
    let released = false;
    let finishing = false;
    // `release` during a finish leaves the count to the finish, which ends it once its rows landed.
    const release = (): void => {
      released = true;
      if (!finishing) end();
    };
    return {
      kind: admittedOn.kind,
      degraded: admittedOn.degraded,
      finish: async (input) => {
        // A finish after `release` counts in flight again until its rows landed, so no recovery
        // can export the memory store in between.
        const again = released ? admittedOn.begin() : null;
        finishing = true;
        try {
          if (finished) throw new Error("the turn was already finished");
          finished = true;
          return await this.#finish(admittedOn, wellFormed(input), (side) => {
            finishedOn = side;
          });
        } finally {
          finishing = false;
          again?.();
          end();
        }
      },
      recordObservation: async (input) => {
        const valid = wellFormed(input);
        await this.#call(
          "recordObservation",
          (side) => side.store.recordObservation(valid),
          finishedOn,
        );
      },
      release,
    };
  }

  async #finish(
    admittedOn: StoreSide,
    input: FinishTurnInput,
    ranOn: (side: StoreSide) => void,
  ): Promise<FinishTurnResult> {
    let last = admittedOn;
    // A turn admitted on a degraded memory store that recovery has since dropped (a lease finished
    // after `release`) finishes on the side in use: rows written to the dropped store would never
    // be replayed.
    const pinned =
      admittedOn.degraded && admittedOn !== this.#switch.memory ? undefined : admittedOn;
    try {
      const { value, side } = await this.#call(
        "finishTurn",
        (s) => {
          last = s;
          ranOn(s);
          return s.store.finishTurn(input);
        },
        pinned,
      );
      this.#observeBudget(side, value.budget);
      this.#observeVisitorSpend(side, value.visitorSpend, input.now);
      if (input.offTopic && this.#switch.enabled) {
        const counter = this.#cache.observeOffTopic(
          input.sessionId,
          input.now,
          input.limits.maxOffTopicPerSession,
        );
        if (!side.degraded) {
          this.#switch.raiseMemory(
            [counter],
            this.#cache.isRevoked(input.sessionId) ? [input.sessionId] : [],
          );
        }
      }
      return value;
    } catch (error) {
      if (isStateFunctionError(error) && input.spend.length > 0) {
        // docs/05 §8.5: a function error of `turns.finish` never loses the turn's spend.
        try {
          const { value, side } = await this.#recordSpend(
            { now: input.now, rows: input.spend },
            last,
          );
          this.#observedBudget(side, value);
          this.#logger.warn(
            { event: "turn_spend_recorded_alone", rows: input.spend.length },
            "turn finish failed; its ledger rows were recorded alone",
          );
        } catch (spendError) {
          this.#logger.error(
            { event: "turn_spend_lost", errorClass: errorClassOf(spendError) },
            "turn finish failed and its ledger rows could not be recorded",
          );
        }
      }
      throw error;
    }
  }

  #recordSpend(input: RecordSpendInput, pinned?: StoreSide): Promise<Ran<BudgetState>> {
    return this.#call("recordSpend", (side) => side.store.recordSpend(input), pinned);
  }

  /**
   * The admission input for `side`: a reservation for every turn in flight on any side and, on
   * the memory store of degraded mode, the degraded budget of the admission's UTC day.
   */
  #admissionInput<I extends { now: number; budgetUsd: number; reservedUsd: number }>(
    side: StoreSide,
    input: I,
  ): I {
    // Selections, not arithmetic (`largerUsd`, `smallerUsd` of the shared money helper): each
    // result is one of its two operands, bit for bit. Both reservations are
    // `TURN_RESERVATION_USD` × a count of turns, so the larger one is the larger count's; the
    // budget is the configured one or the allowance. The store's rule then compares the selected
    // numbers with `spendReaches`, whose roundings are monotone.
    const reservedUsd = largerUsd(
      input.reservedUsd,
      TURN_RESERVATION_USD * this.#switch.inFlightTurns(),
    );
    if (!side.degraded) return { ...input, reservedUsd };
    const allowance = this.#budget.allowanceFor(utcDay(input.now));
    return { ...input, reservedUsd, budgetUsd: smallerUsd(input.budgetUsd, allowance) };
  }

  #observedBudget(side: StoreSide, state: BudgetState): BudgetState {
    this.#observeBudget(side, state);
    return state;
  }

  #observeBudget(side: StoreSide, state: BudgetState): void {
    if (side.degraded) this.#budget.observe(state);
    else this.#mirror.observe(state);
  }

  #observeCounters(
    side: StoreSide,
    counters: readonly CounterValue[],
    now: number,
    session: { sessionId: string; expiresAt: number },
  ): void {
    if (!this.#switch.enabled) return;
    this.#cache.observeCounters(counters, now, session);
    if (!side.degraded) this.#switch.raiseMemory(counters, []);
  }

  /**
   * The visitor's spend counter an operation returned (D31): into the counter cache, so that a
   * memory store of degraded mode starts from it, and into the running memory store when the
   * operation ran on Convex, as any counter. A replay keeps the larger value (docs/05 §8.5).
   */
  #observeVisitorSpend(side: StoreSide, spend: VisitorSpend | undefined, now: number): void {
    if (spend === undefined || !this.#switch.enabled) return;
    this.#cache.observeCounters([spend], now);
    if (!side.degraded) this.#switch.raiseMemory([spend], []);
  }

  #observeRevocation(side: StoreSide, sessionId: string, now: number, expiresAt: number): void {
    if (!this.#switch.enabled) return;
    this.#cache.observeRevocation(sessionId, now, expiresAt);
    if (!side.degraded) this.#switch.raiseMemory([], [sessionId]);
  }

  /**
   * Runs `run` on `pinned` or on the side in use; a Convex failure that is an outage switches to
   * degraded mode and runs `run` once more, on the memory store. `run` is invoked synchronously
   * once a side is chosen, so a memory call always applies before any recovery can export. An
   * outage of a call that started before a recovery is stale: it is retried once on the side in
   * use instead of switching (a fresh failure of that retry switches).
   */
  async #call<T>(
    operation: string,
    run: (side: StoreSide) => Promise<T>,
    pinned?: StoreSide,
    staleRetried = false,
  ): Promise<Ran<T>> {
    let side = pinned ?? this.#switch.sideNow();
    while (side === null) {
      await this.#switch.gateOpened();
      side = this.#switch.sideNow();
    }
    const generation = this.#switch.generation;
    try {
      return { value: await this.#timed(operation, side, run), side };
    } catch (error) {
      if (!switchesToDegraded(side, error)) throw error;
      if (generation !== this.#switch.generation && !staleRetried) {
        this.#logger.info(
          { event: "state_stale_outage_retried", operation },
          "an outage reported before the recovery: retrying on the store in use",
        );
        return this.#call(operation, run, undefined, true);
      }
      let memory = this.#switch.degradeNow(operation, error);
      while (memory === null) {
        await this.#switch.gateOpened();
        memory = this.#switch.degradeNow(operation, error);
      }
      return { value: await this.#timed(operation, memory, run), side: memory };
    }
  }

  async #timed<T>(
    operation: string,
    side: StoreSide,
    run: (side: StoreSide) => Promise<T>,
  ): Promise<T> {
    const start = performance.now();
    try {
      const result = await run(side);
      this.#logger.debug(
        {
          event: "state_call",
          operation,
          store: side.kind,
          degraded: side.degraded,
          durationMs: elapsed(start),
        },
        "state store call",
      );
      return result;
    } catch (error) {
      this.#logger.warn(
        {
          event: "state_call_failed",
          operation,
          store: side.kind,
          degraded: side.degraded,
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
