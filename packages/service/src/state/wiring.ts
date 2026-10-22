// The state wiring of one service process: the selected store behind its holder, the clock, the
// budget mirror health reads, the daily salt and the IP hasher, the concurrency slots and the
// Turnstile client. Built once at startup (`service.ts`) and passed to the application; tests
// build it around a `MemoryStateStore`, a fake clock and a stubbed Siteverify.
import { randomBytes } from "node:crypto";
import { type ServiceConfig, utcDayOf } from "@askfolio/shared";
import { errorClassOf, isStateUnavailableError } from "@askfolio/state";
import type { Logger } from "../logger.js";
import { BudgetMirror } from "./budget-mirror.js";
import { type Clock, systemClock } from "./clock.js";
import { StateHolder } from "./holder.js";
import { IpHasher } from "./ip-hash.js";
import { SaltCache } from "./salt-cache.js";
import { type SelectedStore, type StoreSelectionDeps, selectStateStore } from "./select.js";
import { ConcurrencySlots } from "./slots.js";
import { createTurnstileClient, type TurnstileVerifier } from "./turnstile.js";

export type ServiceState = {
  readonly clock: Clock;
  readonly holder: StateHolder;
  readonly budget: BudgetMirror;
  readonly salts: SaltCache;
  readonly ipHasher: IpHasher;
  readonly slots: ConcurrencySlots;
  readonly turnstile: TurnstileVerifier;
  /** Source of session ids and salt candidates: `crypto.randomBytes`. */
  readonly random: (size: number) => Uint8Array;
  /** Stops background work (the memory store's retention timer). */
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
    onBudget: (state) => budget.observe(state),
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
    salts,
    ipHasher: new IpHasher({ salts, clock }),
    slots: new ConcurrencySlots({
      maxConcurrentStreams: config.maxConcurrentStreams,
      maxStreamsPerSession: config.maxStreamsPerSession,
    }),
    turnstile,
    random,
    stop: () => selected.stop(),
  };
}

/**
 * Reads the day's budget once at startup, so health is right from the first request
 * (docs/05 §8.2 `spend.budget`). A failure is logged with its class only and the service starts
 * anyway; task 16 turns an unreachable store here into starting degraded.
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
