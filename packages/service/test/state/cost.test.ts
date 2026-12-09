// Cost helpers (docs/05 §9.1).
import { SpendRowSchema } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  computeConfiguredCost,
  estimateJudgeCost,
  estimateTokens,
  judgeSpendRow,
  llmPricesOf,
  modelCallCost,
  spendRow,
} from "../../src/state/cost.js";
import { devConfig, T0 } from "../helpers.js";

const usage = {
  inputTokens: 10_000,
  cacheReadTokens: 6000,
  cacheWriteTokens: 1000,
  outputTokens: 500,
};

describe("cost", () => {
  it("prices a call with the four configured prices, cached tokens apart", () => {
    const prices = llmPricesOf(devConfig());
    expect(prices).toEqual({
      inputPerMtok: 1,
      cacheReadPerMtok: 0.1,
      cacheWritePerMtok: 1.25,
      outputPerMtok: 5,
    });
    // (3000 × 1 + 6000 × 0.1 + 1000 × 1.25 + 500 × 5) / 1e6
    expect(computeConfiguredCost(usage, prices)).toBeCloseTo(0.00735, 10);
  });

  it("follows ASKFOLIO_LLM_PRICE_* overrides", () => {
    const prices = llmPricesOf(
      devConfig({
        ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK: "2",
        ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK: "10",
      }),
    );
    expect(
      computeConfiguredCost({ ...usage, cacheReadTokens: 0, cacheWriteTokens: 0 }, prices),
    ).toBeCloseTo(0.025, 10);
  });

  it("never prices negative uncached input", () => {
    const prices = llmPricesOf(devConfig());
    expect(
      computeConfiguredCost(
        { inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, outputTokens: 0 },
        prices,
      ),
    ).toBeCloseTo(0.000002, 12);
  });

  it("prefers the provider's cost when reported", () => {
    const prices = llmPricesOf(devConfig());
    expect(modelCallCost(usage, 0.0123, prices)).toEqual({
      costUsd: 0.0123,
      costSource: "provider",
    });
    expect(modelCallCost(usage, undefined, prices).costSource).toBe("configured");
    expect(modelCallCost(usage, null, prices).costSource).toBe("configured");
  });

  it("estimates the judge from characters: ceil(chars / 3) tokens", () => {
    expect(estimateTokens(10)).toBe(4);
    expect(estimateTokens(9)).toBe(3);
    expect(estimateJudgeCost(3_000_000, 0.1)).toBeCloseTo(0.1, 10);
    const row = judgeSpendRow({
      at: T0,
      kind: "judge",
      requestId: "req-1",
      model: "gpt-6-luna",
      chars: 3001,
      judgePricePerMtok: 0.1,
    });
    expect(row).toMatchObject({
      day: "2026-10-22",
      kind: "judge",
      input_tokens: 1001,
      output_tokens: 0,
      cost_source: "estimated",
    });
    expect(row.cost_usd).toBeCloseTo(0.0001001, 12);
  });

  it("builds ledger rows that match the shared schema, day from the UTC time", () => {
    const at = Date.UTC(2026, 9, 22, 23, 59, 59);
    const row = spendRow({
      at,
      kind: "agent",
      requestId: "req-2",
      model: "deepseek/deepseek-v4.1-flash-1017",
      usage,
      costUsd: 0.001,
      costSource: "configured",
    });
    expect(SpendRowSchema.parse(row)).toEqual(row);
    expect(row).toEqual({
      at,
      day: "2026-10-22",
      kind: "agent",
      request_id: "req-2",
      model: "deepseek/deepseek-v4.1-flash-1017",
      input_tokens: 10_000,
      cache_read_tokens: 6000,
      cache_write_tokens: 1000,
      output_tokens: 500,
      cost_usd: 0.001,
      cost_source: "configured",
    });
  });

  it("writes budget_weight only when it is not 1 (D34)", () => {
    const base = {
      at: Date.UTC(2026, 9, 22),
      kind: "agent",
      requestId: "req-3",
      model: "claude-haiku-5-5",
      usage,
      costUsd: 1,
      costSource: "configured",
    } as const;
    expect(spendRow(base)).not.toHaveProperty("budget_weight");
    expect(spendRow({ ...base, budgetWeight: 1 })).not.toHaveProperty("budget_weight");
    expect(spendRow({ ...base, budgetWeight: 0.15 })).toMatchObject({
      cost_usd: 1,
      budget_weight: 0.15,
    });
  });
});
