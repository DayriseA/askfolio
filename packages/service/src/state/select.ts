// Store selection at startup (docs/10 §2.7, §7; docs/05 §8): `ASKFOLIO_STATE_URL` set →
// `ConvexStateStore` over the HTTP caller, every call bounded by `ASKFOLIO_STATE_TIMEOUT_MS` (a
// replay call of degraded mode by `STATE_REPLAY_TIMEOUT_MS` when longer) and
// carrying `ASKFOLIO_STATE_SECRET`; empty (development only, refused in production by the
// configuration) → one `MemoryStateStore` for the whole life of the process, with its hourly
// retention timer. The memory store of an unconfigured development service is not degraded mode:
// health reports `state: "ok"`. The configuration already logs the `memory_state_store` startup
// warning; this module logs which store was chosen, never the URL's secret.
import { type ServiceConfig, STATE_REPLAY_TIMEOUT_MS, type StateStore } from "@askfolio/shared";
import {
  ConvexStateStore,
  createHttpCaller,
  type HttpCallerOptions,
  MemoryStateStore,
  type StateCaller,
} from "@askfolio/state";
import type { Logger } from "../logger.js";
import type { Clock } from "./clock.js";
import type { StoreKind } from "./degraded.js";

export type StoreSelectionDeps = {
  /** Builds the Convex caller; `createHttpCaller` by default (tests pass a fake factory). */
  createCaller?: (options: HttpCallerOptions) => StateCaller;
  /**
   * The `fetch` of the HTTP caller: the service passes `resilientFetch` (docs/05 §2.4, §8), which
   * the caller still bounds with `ASKFOLIO_STATE_TIMEOUT_MS`; the global `fetch` when absent.
   */
  fetch?: typeof globalThis.fetch;
  /** Clock of the memory store's retention timer. */
  clock: Clock;
};

export type SelectedStore = {
  readonly store: StateStore;
  readonly kind: StoreKind;
  /** Stops what the store runs in the background (the memory retention timer). */
  stop(): void;
};

export function selectStateStore(
  config: ServiceConfig,
  logger: Logger,
  deps: StoreSelectionDeps,
): SelectedStore {
  const selection = config.stateStore;
  if (selection.kind === "memory") {
    const store = new MemoryStateStore({ clock: deps.clock });
    store.startRetention();
    logger.info({ event: "state_store", store: "memory" }, "state kept in memory");
    return { store, kind: "memory", stop: () => store.stopRetention() };
  }
  const createCaller = deps.createCaller ?? createHttpCaller;
  const caller = createCaller({
    url: selection.url,
    timeoutMs: config.stateTimeoutMs,
    // A replay chunk is thousands of database operations: its own, longer deadline (docs/05 §8.5).
    operationTimeoutsMs: {
      replayDegraded: Math.max(config.stateTimeoutMs, STATE_REPLAY_TIMEOUT_MS),
    },
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  });
  const store = new ConvexStateStore({ caller, secret: selection.secret });
  logger.info(
    { event: "state_store", store: "convex", timeoutMs: config.stateTimeoutMs },
    "state kept in Convex",
  );
  return { store, kind: "convex", stop: () => undefined };
}
