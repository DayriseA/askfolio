// The state wiring of one service process: the selected store behind its holder (with degraded
// mode when the store is Convex), the clock, the budget mirror and the providers health reads, the
// daily salt and the IP hasher, the concurrency slots and the Turnstile client. Built once at startup (`service.ts`) and passed to the application; tests
// build it around a `MemoryStateStore`, a fake clock and a stubbed Siteverify.
import { randomBytes } from "node:crypto";
import { type ServiceConfig, utcDayOf } from "@askfolio/shared";
import { errorClassOf, isStateUnavailableError } from "@askfolio/state";
import type { BudgetStateProvider, StateStatusProvider } from "../health.js";
import type { Logger } from "../logger.js";
import { BudgetMirror } from "./budget-mirror.js";
import { type Clock, systemClock } from "./clock.js";
import { StateHolder } from "./holder.js";
import { IpHasher } from "./ip-hash.js";
import type { ProbeScheduler } from "./recovery.js";
import { SaltCache } from "./salt-cache.js";
import { type SelectedStore, type StoreSelectionDeps, selectStateStore } from "./select.js";
import { ConcurrencySlots } from "./slots.js";
import { createTurnstileClient, type TurnstileVerifier } from "./turnstile.js";

export type ServiceState = {
  readonly clock: Clock;
  readonly holder: StateHolder;
  /** The states of the configured store; the provider-402 flag. */
  readonly budget: BudgetMirror;
  /** The health `budget` field: the mirror, or the degraded budget while degraded. */
  readonly healthBudget: BudgetStateProvider;
  /** The health `state` field: `degraded` while answering from the degraded memory store. */
  readonly stateStatus: StateStatusProvider;
  readonly salts: SaltCache;
  readonly ipHasher: IpHasher;
  readonly slots: ConcurrencySlots;
  readonly turnstile: TurnstileVerifier;
  /** Source of session ids and salt candidates: `crypto.randomBytes`. */
  readonly random: (size: number) => Uint8Array;
  /** Stops background work (retention timers, the recovery probe). */
  stop(): void;
};

export type ServiceStateDeps = Partial<Pick<StoreSelectionDeps, "createCaller" | "fetch">> & {
  readonly clock?: Clock;
  /** A store chosen by the caller instead of `selectStateStore` (tests). */
  readonly store?: SelectedStore;
  /** The `fetch` of the Turnstile client (tests stub Siteverify, S14). */
  readonly turnstileFetch?: typeof globalThis.fetch;
  /** The Turnstile client itself, instead of the Siteverify one (tests). */
  readonly turnstile?: TurnstileVerifier;
  readonly random?: (size: number) => Uint8Array;
  /** Timer of the recovery probe (tests). */
  readonly probeScheduler?: ProbeScheduler;
};

export function createServiceState(
  config: ServiceConfig,
  logger: Logger,
  deps: ServiceStateDeps = {},
): ServiceState {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? ((size: number) => new Uint8Array(randomBytes(size)));
  const selected =
    deps.store ??
    selectStateStore(config, logger, {
      clock,
      ...(deps.createCaller === undefined ? {} : { createCaller: deps.createCaller }),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    });
  const budget = new BudgetMirror({ clock, budgetUsd: config.dailyBudgetUsd });
  const holder = new StateHolder({
    store: selected.store,
    kind: selected.kind,
    logger,
    clock,
    budget,
    budgetUsd: config.dailyBudgetUsd,
    degradedBudgetFraction: config.stateDegradedBudgetFraction,
    retryMs: config.stateRetryMs,
    ...(deps.probeScheduler === undefined ? {} : { scheduler: deps.probeScheduler }),
  });
  const salts = new SaltCache({ store: holder, random });
  const turnstile =
    deps.turnstile ??
    createTurnstileClient({
      secret: config.turnstileSecret,
      testSecret: config.turnstileTestSecret,
      allowedOrigins: config.allowedOrigins,
      development: config.env === "development",
      ...(deps.turnstileFetch === undefined ? {} : { fetch: deps.turnstileFetch }),
    });
  return {
    clock,
    holder,
    budget,
    healthBudget: holder.healthBudget,
    stateStatus: holder.status,
    salts,
    ipHasher: new IpHasher({ salts, clock }),
    slots: new ConcurrencySlots({
      maxConcurrentStreams: config.maxConcurrentStreams,
      maxStreamsPerSession: config.maxStreamsPerSession,
    }),
    turnstile,
    random,
    stop: () => {
      holder.stop();
      selected.stop();
    },
  };
}

/**
 * Reads the day's budget once at startup, so health is right from the first request
 * (docs/05 §8.2 `spend.budget`). An unreachable Convex switches the holder to degraded mode here,
 * so the service starts degraded (docs/05 §8.5); a function error is logged with its class only
 * and the service starts anyway.
 */
export async function readStartupBudget(state: ServiceState, logger: Logger): Promise<void> {
  try {
    await state.holder.budgetState(utcDayOf(state.clock()));
  } catch (error) {
    logger.error(
      {
        event: "startup_budget_failed",
        errorClass: errorClassOf(error),
        unavailable: isStateUnavailableError(error),
      },
      "cannot read the day's budget from the state store",
    );
  }
}
