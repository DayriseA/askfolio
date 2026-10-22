/// <reference types="vite/client" />
// convex-test setup shared by the Convex tests (docs/05 §8.3 "Tests"): the functions of `convex/`
// run against an in-memory backend, loaded with `import.meta.glob` (convex-test finds the root
// through `_generated/`). No test calls a real deployment. The conformance harness of task 05
// runs the suite through `ConvexStateStore` whose caller is the convex-test instance.
import {
  CONVEX_MAX_DOCUMENTS_WRITTEN,
  CONVEX_MAX_INDEX_RANGES_READ,
  RedactedString,
} from "@askfolio/shared";
import { type TestConvex as ConvexTestInstance, convexTest } from "convex-test";
import { vi } from "vitest";
import { internal } from "../../convex/_generated/api.js";
import schema from "../../convex/schema.js";
import type { StateCaller } from "../../src/convex-functions.js";
import { ConvexStateStore } from "../../src/convex-store.js";
import type { StateTables } from "../../src/rules/records.js";
import type { ConformanceHarness } from "../conformance/harness.js";

/** The functions' modules, as convex-test loads them. */
export const modules = import.meta.glob([
  "../../convex/**/*.ts",
  "../../convex/_generated/*.js",
  "!../../convex/**/*.d.ts",
]);

/** `ASKFOLIO_STATE_SECRET` of the test deployment: 40 characters. */
export const SECRET = "test-state-secret-0123456789-abcdefghijk";

export type TestConvex = ConvexTestInstance<typeof schema>;

/**
 * The per-mutation limits of Convex as convex-test enforces them (`transactionLimits`): the
 * documents written (`CONVEX_MAX_DOCUMENTS_WRITTEN`, 16 000) and the index ranges read
 * (`CONVEX_MAX_INDEX_RANGES_READ`, 4096), the values of convex-test's own defaults.
 */
export const CONVEX_TRANSACTION_LIMITS = Object.freeze({
  documentsWritten: CONVEX_MAX_DOCUMENTS_WRITTEN,
  databaseQueries: CONVEX_MAX_INDEX_RANGES_READ,
});

export type MakeConvexOptions = {
  /** Enforce the per-mutation limits of Convex (`CONVEX_TRANSACTION_LIMITS`, or the given ones). */
  transactionLimits?: true | { documentsWritten?: number; databaseQueries?: number };
};

/** A fresh in-memory deployment whose environment holds `SECRET`. */
export function makeConvex(options: MakeConvexOptions = {}): TestConvex {
  vi.stubEnv("ASKFOLIO_STATE_SECRET", SECRET);
  if (options.transactionLimits === undefined) return convexTest(schema, modules);
  const transactionLimits =
    options.transactionLimits === true
      ? { ...CONVEX_TRANSACTION_LIMITS }
      : { ...CONVEX_TRANSACTION_LIMITS, ...options.transactionLimits };
  return convexTest({ schema, modules, transactionLimits }) as TestConvex;
}

/** The convex-test instance as the two-method caller of `ConvexStateStore`. */
export function testCaller(t: TestConvex): StateCaller {
  // convex-test types its arguments as a rest tuple; the caller passes one arguments object.
  type Call = (reference: unknown, args: unknown) => Promise<never>;
  return {
    query: (reference, args) => (t.query as Call)(reference, args),
    mutation: (reference, args) => (t.mutation as Call)(reference, args),
  };
}

export function makeStore(t: TestConvex, secret = SECRET): ConvexStateStore {
  return new ConvexStateStore({ caller: testCaller(t), secret: new RedactedString(secret) });
}

/** Runs the retention at `now` (server time faked), then every batch it reschedules. */
export async function runRetention(t: TestConvex, now: number): Promise<void> {
  vi.useFakeTimers({ now, toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    await t.mutation(internal.retention.run, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  } finally {
    vi.useRealTimers();
  }
}

/** Every table in the shapes of docs/05 §8.1: system fields stripped, `_id` kept on the log. */
export async function readTables(t: TestConvex): Promise<StateTables> {
  // `t.run` returns Convex values: salts come back as `ArrayBuffer`, converted here.
  const tables = await t.run(async (ctx) => {
    const strip = <T extends { _id: unknown; _creationTime: number }>({
      _id,
      _creationTime,
      ...doc
    }: T) => doc;
    const all = <N extends keyof StateTables>(table: N) => ctx.db.query(table).collect();
    return {
      daily_salts: (await all("daily_salts")).map(strip),
      sessions: (await all("sessions")).map(strip),
      conversations: (await all("conversations")).map(strip),
      conversation_messages: (await all("conversation_messages")).map(strip),
      rate_counters: (await all("rate_counters")).map(strip),
      spend_ledger: (await all("spend_ledger")).map(strip),
      daily_spend: (await all("daily_spend")).map(strip),
      question_log: (await all("question_log")).map(({ _creationTime, ...doc }) => doc),
    };
  });
  return {
    ...tables,
    daily_salts: tables.daily_salts.map(({ day, salt }) => ({ day, salt: new Uint8Array(salt) })),
    // The stored strings were checked against the branded and template-literal types on write.
  } as unknown as StateTables;
}

/** The conformance harness over a fresh deployment. */
export function makeConvexHarness(): ConformanceHarness {
  const t = makeConvex();
  return {
    store: makeStore(t),
    runRetention: (now) => runRetention(t, now),
    tables: () => readTables(t),
  };
}
