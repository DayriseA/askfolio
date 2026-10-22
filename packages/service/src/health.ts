// `GET /v1/health` (docs/03-api-contract.md §9): public, served from memory. It never calls the
// state store, the LLM or the snapshot directory: the snapshot fields come from the version loaded
// at startup, `budget` and `state` from in-memory providers kept up to date by the state wiring
// (budget mirror, task 15; degraded mode, task 16).
import { readFileSync } from "node:fs";
import type { HealthBudget, HealthResponse, StateStoreState } from "@askfolio/shared";
import { healthSnapshot, type SnapshotVersion } from "./snapshot/version.js";

/** The last budget state the service saw, from memory. */
export type BudgetStateProvider = { current(): HealthBudget };
/** Whether the service answers from the remote state store or from memory (degraded mode). */
export type StateStatusProvider = { current(): StateStoreState };

/** Until the state wiring exists, the budget is reported `ok`. */
export const OK_BUDGET: BudgetStateProvider = Object.freeze({ current: () => "ok" as const });
/** Until degraded mode exists, the state store is reported `ok`. */
export const OK_STATE: StateStatusProvider = Object.freeze({ current: () => "ok" as const });

/** `version` of `@askfolio/service`'s `package.json`, read once (from `dist/` or `src/`). */
export function readServiceVersion(): string {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version?: unknown };
  if (typeof manifest.version !== "string" || manifest.version === "") {
    throw new Error("@askfolio/service package.json has no version");
  }
  return manifest.version;
}

export type HealthSource = {
  readonly version: string;
  readonly snapshot: SnapshotVersion | null;
  readonly turnstileSiteKey: string;
  readonly budget: BudgetStateProvider;
  readonly state: StateStatusProvider;
};

export function healthResponse(source: HealthSource): HealthResponse {
  return {
    version: source.version,
    snapshot: healthSnapshot(source.snapshot),
    budget: source.budget.current(),
    state: source.state.current(),
    turnstileSiteKey: source.turnstileSiteKey,
  };
}
