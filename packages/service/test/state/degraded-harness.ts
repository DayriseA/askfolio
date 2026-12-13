// Harness of the degraded-mode tests: a `ConvexStateStore` over the convex-test
// deployment of `@askfolio/state`, wrapped in a fault-injecting caller (connection error, HTTP 503,
// timeout, a refusal by the deployment, `state_unauthorized` from the real guard, a validator error
// from the real validators, a handler error, a mutation that commits and then times out), a fake
// UTC clock and a manual scheduler for the recovery probe. It can also inject a fault at the n-th call
// of an operation, the per-mutation limits of Convex enforced by convex-test, the arguments of
// every call, and per-call deployments (shards) for large replays; and the turns the tests run
// through the holder. No test reaches a real deployment.
import {
  RedactedString,
  type ServiceConfig,
  TURN_RESERVATION_USD,
  utcDayOf,
} from "@askfolio/shared";
import {
  ConvexStateStore,
  operationOf,
  type StateCaller,
  type StateFunctionOperation,
  TransportFailure,
} from "@askfolio/state";
import {
  admitInput,
  finishInput,
  type MakeConvexOptions,
  makeConvex,
  readTables,
  SECRET,
  spendRow,
  type TestConvex,
  testCaller,
} from "@askfolio/state/testing";
import { expect } from "vitest";
import type { ProbeScheduler } from "../../src/state/recovery.js";
import type { ServiceState } from "../../src/state/wiring.js";
import {
  devConfig,
  type FakeClock,
  fakeClock,
  LogCapture,
  siteverifyStub,
  siteverifySuccess,
  T0,
  testApp,
  testServiceState,
} from "../helpers.js";

export type Fault =
  /** A connection error (`fetch` threw). */
  | "connection"
  /** HTTP 503 from the deployment. */
  | "http503"
  /** The call exceeded `ASKFOLIO_STATE_TIMEOUT_MS`. */
  | "timeout"
  /** The deployment has no such function (functions not deployed, another deployment). */
  | "refused"
  /** The real guard refuses a wrong secret: `state_unauthorized`. */
  | "unauthorized"
  /** The real `v` validators refuse the arguments. */
  | "validator"
  /** The handler threw. */
  | "handler"
  /** The mutation commits, then the call times out. */
  | "commit-then-timeout";

/** Every fault that is an outage, hence switches. */
export const OUTAGES: readonly Fault[] = [
  "connection",
  "http503",
  "timeout",
  "refused",
  "unauthorized",
];

type Deferred = { promise: Promise<void>; release: () => void };

function deferred(): Deferred {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export type FaultyNetworkOptions = MakeConvexOptions & {
  /**
   * Operations whose every call runs on a fresh deployment of its own (`shards`). convex-test
   * scans every document on each indexed read, so replaying tens of thousands of documents into
   * one deployment takes minutes; the per-mutation limits apply to each call either way.
   */
  shardOperations?: readonly StateFunctionOperation[];
};

/** The convex-test caller with faults injected per call. */
export class FaultyNetwork {
  readonly t: TestConvex;
  /** The deployments of the calls of `shardOperations`, one per call, in call order. */
  readonly shards: TestConvex[] = [];
  readonly #convexOptions: MakeConvexOptions;
  readonly #shardOperations: ReadonlySet<string>;
  readonly caller: StateCaller;
  /** Operations of every call, in order, faults included. */
  readonly calls: string[] = [];
  /** The arguments of every call, in the order of `calls`. */
  readonly args: Record<string, unknown>[] = [];
  #down: Fault | null = null;
  readonly #once = new Map<string, Fault[]>();
  readonly #held = new Map<string, Deferred[]>();
  readonly #nth = new Map<string, { countdown: number; fault: Fault }>();
  readonly #rules = new Map<string, (args: Record<string, unknown>) => Fault | null>();

  constructor(options: FaultyNetworkOptions = {}) {
    const { shardOperations = [], ...convex } = options;
    this.#convexOptions = convex;
    this.#shardOperations = new Set(shardOperations);
    this.t = makeConvex(convex);
    const inner = testCaller(this.t);
    type Call = (reference: never, args: never) => Promise<never>;
    const call =
      (kind: "query" | "mutation") =>
      async (reference: never, args: never): Promise<never> => {
        const operation = operationOf(reference) ?? "unknown";
        this.calls.push(operation);
        this.args.push(args as Record<string, unknown>);
        const held = this.#held.get(operation)?.shift();
        if (held !== undefined) await held.promise;
        const fault =
          this.#nthFault(operation) ??
          this.#rules.get(operation)?.(args as Record<string, unknown>) ??
          this.#once.get(operation)?.shift() ??
          this.#down;
        const shard = this.#shardOperations.has(operation) ? this.#newShard() : null;
        const run = (shard === null ? inner : testCaller(shard))[kind] as Call;
        const withArgs = (extra: Record<string, unknown>) =>
          run(reference, { ...(args as Record<string, unknown>), ...extra } as never);
        switch (fault) {
          case null:
            return run(reference, args);
          case "connection":
            throw new TransportFailure("transport", "TypeError");
          case "http503":
            throw new TransportFailure("transport", "HttpStatus");
          case "timeout":
            throw new TransportFailure("timeout", "TimeoutError");
          case "refused":
            throw new Error(`Could not find public function for '${operation}'`);
          case "unauthorized":
            return withArgs({ secret: "a-wrong-state-secret-0123456789-abcdefgh" });
          case "validator":
            return withArgs({ unexpectedField: 1 });
          case "handler":
            throw new Error("Uncaught Error: the handler failed");
          case "commit-then-timeout":
            await run(reference, args);
            throw new TransportFailure("timeout", "TimeoutError");
        }
      };
    this.caller = { query: call("query"), mutation: call("mutation") } as StateCaller;
  }

  /** Every call fails with `fault` until `up`. */
  down(fault: Fault = "connection"): void {
    this.#down = fault;
  }

  up(): void {
    this.#down = null;
  }

  /** The next call of `operation` fails with `fault` (queued per operation). */
  failNext(operation: StateFunctionOperation, fault: Fault): void {
    const queue = this.#once.get(operation) ?? [];
    queue.push(fault);
    this.#once.set(operation, queue);
  }

  /** The `n`-th call of `operation` from now (1 for the next one) fails with `fault`. */
  failNth(operation: StateFunctionOperation, n: number, fault: Fault): void {
    this.#nth.set(operation, { countdown: n, fault });
  }

  /** Every call of `operation` fails with what `rule` returns for its arguments (`null`: none). */
  faultWhen(
    operation: StateFunctionOperation,
    rule: ((args: Record<string, unknown>) => Fault | null) | null,
  ): void {
    if (rule === null) this.#rules.delete(operation);
    else this.#rules.set(operation, rule);
  }

  #newShard(): TestConvex {
    const shard = makeConvex(this.#convexOptions);
    this.shards.push(shard);
    return shard;
  }

  #nthFault(operation: string): Fault | undefined {
    const nth = this.#nth.get(operation);
    if (nth === undefined) return undefined;
    nth.countdown -= 1;
    if (nth.countdown > 0) return undefined;
    this.#nth.delete(operation);
    return nth.fault;
  }

  /** The next call of `operation` waits until the returned function is called. */
  hold(operation: StateFunctionOperation): () => void {
    const gate = deferred();
    const queue = this.#held.get(operation) ?? [];
    queue.push(gate);
    this.#held.set(operation, queue);
    return gate.release;
  }

  /** Every table of the deployment. */
  tables() {
    return readTables(this.t);
  }
}

/** A recovery probe scheduler the test fires by hand. */
export class ManualScheduler implements ProbeScheduler {
  run: (() => void) | null = null;
  intervalMs: number | null = null;
  armed = 0;

  setInterval(run: () => void, ms: number): unknown {
    this.run = run;
    this.intervalMs = ms;
    this.armed += 1;
    return this.armed;
  }

  clearInterval(): void {
    this.run = null;
  }
}

export type DegradedSetup = {
  net: FaultyNetwork;
  store: ConvexStateStore;
  clock: FakeClock;
  log: LogCapture;
  config: ServiceConfig;
  state: ServiceState;
  scheduler: ManualScheduler;
  /** `GET /v1/health`, parsed. */
  health(): Promise<{ state: string; budget: string }>;
  /** `POST /v1/sessions` with a stubbed Siteverify, from `ip`. */
  postSession(ip?: string): Promise<Response>;
};

/** A service state over `ConvexStateStore` and the faulty network, selected as Convex. */
export function degradedSetup(
  env: Record<string, string> = {},
  options: { clock?: FakeClock; convex?: FaultyNetworkOptions } = {},
): DegradedSetup {
  const net = new FaultyNetwork(options.convex);
  const store = new ConvexStateStore({ caller: net.caller, secret: new RedactedString(SECRET) });
  const clock = options.clock ?? fakeClock();
  const log = new LogCapture();
  const config = devConfig(env);
  const scheduler = new ManualScheduler();
  const state = testServiceState(config, {
    clock,
    store,
    kind: "convex",
    log,
    probeScheduler: scheduler,
    turnstileFetch: siteverifyStub(siteverifySuccess()).fetch,
  });
  const { app } = testApp({ config, serviceState: state, log });
  return {
    net,
    store,
    clock,
    log,
    config,
    state,
    scheduler,
    health: async () =>
      (await (await app.request("/v1/health")).json()) as { state: string; budget: string },
    postSession: async (ip = "203.0.113.7") =>
      await app.request("/v1/sessions", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          "Fly-Client-IP": ip,
        },
        body: JSON.stringify({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }),
      }),
  };
}

/** The UTC day of `T0`, the fake clock's start. */
export const TODAY = utcDayOf(T0);

type Holder = DegradedSetup["state"]["holder"];

/** Admits one turn and finishes it at once (not saved); the admission's code, or `ok`. */
export async function turn(
  holder: Holder,
  options: Parameters<typeof admitInput>[0],
  finish: Partial<Parameters<typeof finishInput>[0]> = {},
): Promise<string> {
  const { admission, turn: lease } = await holder.admitTurn(admitInput(options));
  if (!admission.ok) return admission.code;
  await lease?.finish(finishInput({ now: options.now, session: options.session, ...finish }));
  return "ok";
}

/**
 * One turn that spends `costUsd`; the admission's code, or `ok`. `budgetUsd` is the configured
 * budget a route passes (`ASKFOLIO_DAILY_BUDGET_USD`, 2 in `devConfig`).
 */
export async function spend(
  holder: Holder,
  now: number,
  costUsd: number,
  options: { session?: number; budgetUsd?: number } = {},
): Promise<string> {
  const session = options.session ?? 1;
  // As a route: the incoming turn's slot is held, so the reservation counts it (docs/05 §9.2).
  const reservedUsd = TURN_RESERVATION_USD * (holder.inFlightTurns() + 1);
  return await turn(
    holder,
    { now, session, budgetUsd: options.budgetUsd ?? 2, reservedUsd },
    { spend: [spendRow(now, costUsd)] },
  );
}

/** One turn admitted on the memory store that spends `costUsd`, finished at once. */
export async function memoryTurn(
  setup: DegradedSetup,
  now: number,
  costUsd: number,
): Promise<void> {
  const { admission, turn: lease } = await setup.state.holder.admitTurn(admitInput({ now }));
  expect(admission.ok).toBe(true);
  expect(lease?.kind).toBe("memory");
  await lease?.finish(finishInput({ now, spend: [spendRow(now, costUsd)] }));
}
