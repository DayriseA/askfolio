// The StateStore conformance suite (docs/05 §8.3 "Tests"): the same scenarios against every
// implementation. It knows the store only through the harness: the memory store here, the
// Convex functions through `ConvexStateStore` over `convex-test` (`convex/conformance.test.ts`).
import { describe } from "vitest";
import { admissionScenarios } from "./admission.js";
import { finishScenarios } from "./finish.js";
import type { MakeHarness } from "./harness.js";
import { retentionScenarios } from "./retention.js";
import { saltScenarios, sessionScenarios } from "./salts-and-sessions.js";
import { spendScenarios } from "./spend.js";
import { visitorScenarios } from "./visitor.js";
import { wellFormedScenarios } from "./well-formed.js";

export type { ConformanceHarness, MakeHarness } from "./harness.js";

/** Declares every conformance scenario under `name`, each test on a fresh harness. */
export function describeStateStoreConformance(name: string, makeStore: MakeHarness): void {
  describe(`StateStore conformance: ${name}`, () => {
    saltScenarios(makeStore);
    sessionScenarios(makeStore);
    admissionScenarios(makeStore);
    finishScenarios(makeStore);
    spendScenarios(makeStore);
    visitorScenarios(makeStore);
    retentionScenarios(makeStore);
    wellFormedScenarios(makeStore);
  });
}
