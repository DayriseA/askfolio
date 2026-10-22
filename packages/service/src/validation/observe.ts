// Observation mode for public scope (docs/05-agent-runtime.md §5.7, §9.3): with
// `ASKFOLIO_JUDGE_OBSERVE_PUBLIC=true`, an answer that was delivered without a judge but touched
// `public` project files is sent to the judge after `done`, asynchronously. The verdict is stored
// as `observed_pass` or `observed_flag` with the probability on the turn's question-log row
// (`recordObservation`), and the call's ledger row (`kind: "judge_observe"`, cost estimated) goes
// through `recordSpend` of the state holder (tasks 15, 16), so it counts toward the budget
// (rule 12). Delivery is never affected: the answer was already sent, and this never throws.
//
// Calls are skipped when less than 10 % of the day's budget remains (`budgetHeadroom` of the
// holder: the budget mirror, or the degraded budget while degraded, S81 (k)), when the judge is
// not configured, when the turn has no question-log row, or when the answer was judged or touched
// no public project.
import {
  JUDGE_OBSERVE_MIN_REMAINING_FRACTION,
  type JudgeVerdict,
  type ObservationInput,
  type RecordSpendInput,
  type ServiceConfig,
  type Tier,
} from "@askfolio/shared";
import type { Logger } from "../logger.js";
import type { Clock } from "../state/clock.js";
import { judgeSpendRow } from "../state/cost.js";
import type { BudgetHeadroom } from "../state/degraded-budget.js";
import type { JudgeClient } from "./judge-client.js";

export type ObserveConfig = Pick<
  ServiceConfig,
  "judgeObservePublic" | "judgeThreshold" | "judgePriceInputPerMtok"
>;

export type ObserveDeps = {
  readonly config: ObserveConfig;
  readonly judge: JudgeClient | null;
  /** The state holder: the ledger row, and the budget left. */
  readonly holder: {
    recordSpend(input: RecordSpendInput): Promise<unknown>;
    budgetHeadroom(): BudgetHeadroom;
  };
  readonly clock: Clock;
  readonly logger?: Pick<Logger, "info" | "warn">;
};

export type ObserveInput = {
  /** The delivered text. */
  readonly text: string;
  /** The verdict the turn was delivered with; only `not_applied` answers are observed. */
  readonly judgeVerdict: JudgeVerdict;
  readonly touchedProjects: ReadonlyMap<string, Tier>;
  /** The question-log row of the turn (`finishTurn`), `null` when none was written. */
  readonly questionLogId: string | null;
  /** The request id of the turn, recorded on the ledger row. */
  readonly requestId: string;
  /** `recordObservation` on the store the turn finished on (`TurnLease`). */
  readonly recordObservation: (input: ObservationInput) => Promise<void>;
};

export type ObserveResult =
  | {
      readonly kind: "skipped";
      readonly reason: "disabled" | "not_public" | "no_judge" | "no_row" | "budget";
    }
  | { readonly kind: "observed"; readonly verdict: "observed_pass" | "observed_flag" }
  | { readonly kind: "failed"; readonly errorClass: string };

function touchedPublic(touched: ReadonlyMap<string, Tier>): boolean {
  for (const tier of touched.values()) if (tier === "public") return true;
  return false;
}

/** Why an answer is not observed, or `null` when it is. */
export function observationSkip(
  deps: Pick<ObserveDeps, "config" | "judge" | "holder">,
  input: Pick<ObserveInput, "judgeVerdict" | "touchedProjects" | "questionLogId">,
): Extract<ObserveResult, { kind: "skipped" }>["reason"] | null {
  if (!deps.config.judgeObservePublic) return "disabled";
  if (input.judgeVerdict !== "not_applied" || !touchedPublic(input.touchedProjects)) {
    return "not_public";
  }
  if (deps.judge === null) return "no_judge";
  if (input.questionLogId === null) return "no_row";
  const { budgetUsd, remainingUsd } = deps.holder.budgetHeadroom();
  if (budgetUsd <= 0 || remainingUsd < budgetUsd * JUDGE_OBSERVE_MIN_REMAINING_FRACTION) {
    return "budget";
  }
  return null;
}

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

/** Observes one delivered answer; resolves once done, never rejects. */
export async function observeAnswer(
  deps: ObserveDeps,
  input: ObserveInput,
): Promise<ObserveResult> {
  try {
    const skip = observationSkip(deps, input);
    if (skip !== null) return { kind: "skipped", reason: skip };
    const judge = deps.judge as JudgeClient;
    const questionLogId = input.questionLogId as string;
    const at = deps.clock();
    const result = await judge.judge(input.text);
    if (result.call.attempts > 0) {
      const row = judgeSpendRow({
        at,
        kind: "judge_observe",
        requestId: input.requestId,
        model: result.call.model,
        chars: result.call.chars,
        judgePricePerMtok: deps.config.judgePriceInputPerMtok,
      });
      await deps.holder.recordSpend({ now: deps.clock(), rows: [row] });
    }
    if (!result.ok) {
      deps.logger?.warn(
        { event: "judge_observe_failed", errorClass: result.failure },
        "observation-mode judge call failed",
      );
      return { kind: "failed", errorClass: result.failure };
    }
    const verdict =
      result.probability >= deps.config.judgeThreshold ? "observed_flag" : "observed_pass";
    await input.recordObservation({ questionLogId, verdict, probability: result.probability });
    deps.logger?.info(
      { event: "judge_observed", verdict, probability: result.probability },
      "observation-mode verdict recorded",
    );
    return { kind: "observed", verdict };
  } catch (error) {
    const errorClass = errorClassOf(error);
    deps.logger?.warn(
      { event: "judge_observe_failed", errorClass },
      "observation-mode judge call failed",
    );
    return { kind: "failed", errorClass };
  }
}
