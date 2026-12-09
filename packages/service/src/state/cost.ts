// Cost accounting helpers (docs/05 §9.1): the cost of one model or judge call and the
// `spend_ledger` row that records it. Rows are written by `turns.finish` (task 20) or
// `spend.record` (tasks 19, 16); this module only computes them.
//
//   provider reported a cost:  cost = costUsd                                (source "provider")
//   else:                      uncached = input − cache read − cache write   (source "configured")
//                              cost = (uncached × input + cache read × cache read price
//                                      + cache write × cache write price + output × output) / 1e6
//   judge:                     cost = ceil(chars / 3) × judge input price / 1e6 (source "estimated")
import {
  CHARS_PER_ESTIMATED_TOKEN,
  type ServiceConfig,
  type SpendRow,
  SpendRowSchema,
  utcDayOf,
} from "@askfolio/shared";
import type { z } from "zod";

/** Token counts of one call; `inputTokens` is the total, cached tokens included. */
export type TokenUsage = {
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
};

/** The four `ASKFOLIO_LLM_PRICE_*` prices, USD per million tokens. */
export type LlmPrices = {
  readonly inputPerMtok: number;
  readonly cacheReadPerMtok: number;
  readonly cacheWritePerMtok: number;
  readonly outputPerMtok: number;
};

const MTOK = 1_000_000;

export function llmPricesOf(
  config: Pick<
    ServiceConfig,
    | "llmPriceInputPerMtok"
    | "llmPriceCacheReadPerMtok"
    | "llmPriceCacheWritePerMtok"
    | "llmPriceOutputPerMtok"
  >,
): LlmPrices {
  return {
    inputPerMtok: config.llmPriceInputPerMtok,
    cacheReadPerMtok: config.llmPriceCacheReadPerMtok,
    cacheWritePerMtok: config.llmPriceCacheWritePerMtok,
    outputPerMtok: config.llmPriceOutputPerMtok,
  };
}

/** Cost of a call from its usage and the configured prices (source `configured`). */
export function computeConfiguredCost(usage: TokenUsage, prices: LlmPrices): number {
  const uncached = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  return (
    (uncached * prices.inputPerMtok +
      usage.cacheReadTokens * prices.cacheReadPerMtok +
      usage.cacheWriteTokens * prices.cacheWritePerMtok +
      usage.outputTokens * prices.outputPerMtok) /
    MTOK
  );
}

/** Tokens estimated from characters: `ceil(chars / 3)`. */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_ESTIMATED_TOKEN);
}

/** Estimated cost of one judge call over `chars` characters of input and rubric. */
export function estimateJudgeCost(chars: number, judgePricePerMtok: number): number {
  return (estimateTokens(chars) * judgePricePerMtok) / MTOK;
}

/** Cost and source of a model call: the provider's cost when reported, else the configured one. */
export function modelCallCost(
  usage: TokenUsage,
  providerCostUsd: number | null | undefined,
  prices: LlmPrices,
): { costUsd: number; costSource: "provider" | "configured" } {
  if (typeof providerCostUsd === "number" && Number.isFinite(providerCostUsd)) {
    return { costUsd: Math.max(0, providerCostUsd), costSource: "provider" };
  }
  return { costUsd: computeConfiguredCost(usage, prices), costSource: "configured" };
}

export type SpendRowInput = {
  readonly at: number;
  readonly kind: SpendRow["kind"];
  readonly requestId: string;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly costUsd: number;
  readonly costSource: SpendRow["cost_source"];
  /**
   * What the call counts against the daily budget and the visitor's ceiling, per USD (D34):
   * written as `budget_weight` only when it is not 1, so the rows of weight 1 are those of before.
   */
  readonly budgetWeight?: number;
};

/** One `spend_ledger` row, checked against the shared schema (`day` is the UTC day of `at`). */
export function spendRow(input: SpendRowInput): SpendRow {
  return SpendRowSchema.parse({
    at: input.at,
    day: utcDayOf(input.at),
    kind: input.kind,
    request_id: input.requestId,
    model: input.model,
    input_tokens: input.usage.inputTokens,
    cache_read_tokens: input.usage.cacheReadTokens,
    cache_write_tokens: input.usage.cacheWriteTokens,
    output_tokens: input.usage.outputTokens,
    cost_usd: input.costUsd,
    cost_source: input.costSource,
    ...(input.budgetWeight === undefined || input.budgetWeight === 1
      ? {}
      : { budget_weight: input.budgetWeight }),
  } satisfies z.input<typeof SpendRowSchema>);
}

/** The ledger row of one judge call (`kind` `judge` or `judge_observe`), cost estimated. */
export function judgeSpendRow(input: {
  readonly at: number;
  readonly kind: "judge" | "judge_observe";
  readonly requestId: string;
  readonly model: string;
  readonly chars: number;
  readonly judgePricePerMtok: number;
}): SpendRow {
  return spendRow({
    at: input.at,
    kind: input.kind,
    requestId: input.requestId,
    model: input.model,
    usage: {
      inputTokens: estimateTokens(input.chars),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    },
    costUsd: estimateJudgeCost(input.chars, input.judgePricePerMtok),
    costSource: "estimated",
  });
}
