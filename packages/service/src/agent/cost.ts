// Usage and cost of the agent's model calls (docs/05-agent-runtime.md §1.4, §2.3, §9.1).
//
// OpenRouter returns a `usage` object on every response, with `usage.cost` (USD) and the cached
// tokens (`prompt_tokens_details.cached_tokens`, `cache_write_tokens`); in streaming mode it is in
// the last SSE chunk. `openRouterCostExtractor`, the provider's `metadataExtractor`, exposes the
// cost as `providerMetadata.askfolio.costUsd`; `openRouterUsage`, the provider's `convertUsage`,
// adds the cache writes the default converter leaves out, so the AI SDK usage carries
// `inputTokenDetails.cacheReadTokens` and `cacheWriteTokens`. Each call becomes one record:
// input (total, cached included), cache read, cache write and output tokens, `costUsd` and
// `costSource`: `provider` when the provider reported a cost, `configured` otherwise (the
// `ASKFOLIO_LLM_PRICE_*` prices, `modelCallCost` of task 15). A call without usage (aborted by a
// disconnect, failed mid-stream) is estimated from its streamed characters, `ceil(chars / 3)`
// output tokens (§9.1).
//
// Per provider (D34, §9.1): a call is priced by the rule of the provider that served it, named by
// the failover model (`servedProviderOf`). The OpenAI-compatible provider: as above, at budget
// weight 1. The Anthropic provider reports no cost: `configured`, from the usage and the
// `ASKFOLIO_ANTHROPIC_PRICE_*` prices, times `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` (D36) when
// the request's prompt (input, cache reads and cache writes) exceeds
// `ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS`, at the budget weight `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT`.
// A call whose provider is unknown (no usage came back, or every provider failed) is priced
// against the visitor: the first listed provider's model, the dearest of the listed prices, the
// configured long-prompt factor when Anthropic is listed, weight 1.
import type {
  MetadataExtractor,
  OpenAICompatibleProviderSettings,
} from "@ai-sdk/openai-compatible";
import {
  ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS,
  type LlmProviderKind,
  type ServiceConfig,
} from "@askfolio/shared";
import type { LanguageModelUsage, ProviderMetadata } from "ai";
import {
  estimateTokens,
  type LlmPrices,
  llmPricesOf,
  modelCallCost,
  type TokenUsage,
} from "../state/cost.js";
import { servedProviderOf } from "./failover.js";
import { AGENT_PROVIDER_NAME } from "./provider-options.js";

type UsageObject = {
  readonly cost?: unknown;
  readonly prompt_tokens?: unknown;
  readonly completion_tokens?: unknown;
  readonly prompt_tokens_details?: {
    readonly cached_tokens?: unknown;
    readonly cache_write_tokens?: unknown;
  } | null;
  readonly completion_tokens_details?: { readonly reasoning_tokens?: unknown } | null;
};

function usageOf(body: unknown): UsageObject | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const usage = (body as { usage?: unknown }).usage;
  return typeof usage === "object" && usage !== null ? (usage as UsageObject) : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function count(value: unknown): number {
  const number = finiteNumber(value);
  return number === undefined || number < 0 ? 0 : number;
}

function costMetadata(costUsd: number | undefined): ProviderMetadata | undefined {
  return costUsd === undefined ? undefined : { [AGENT_PROVIDER_NAME]: { costUsd } };
}

/** `usage.cost` of the final body or the last stream chunk → `providerMetadata.askfolio.costUsd`. */
export const openRouterCostExtractor: MetadataExtractor = {
  extractMetadata: async ({ parsedBody }) => costMetadata(finiteNumber(usageOf(parsedBody)?.cost)),
  createStreamExtractor: () => {
    let costUsd: number | undefined;
    return {
      processChunk(parsedChunk) {
        const cost = finiteNumber(usageOf(parsedChunk)?.cost);
        if (cost !== undefined) costUsd = cost;
      },
      buildMetadata: () => costMetadata(costUsd),
    };
  },
};

/**
 * The provider's `convertUsage`: the default OpenAI-compatible mapping plus the cache writes
 * (`prompt_tokens_details.cache_write_tokens`).
 */
type ConvertUsage = NonNullable<OpenAICompatibleProviderSettings["convertUsage"]>;
type ConvertedUsage = ReturnType<ConvertUsage>;

export const openRouterUsage: ConvertUsage = (raw) => {
  const usage = raw as UsageObject | null | undefined;
  const promptTokens = count(usage?.prompt_tokens);
  const completionTokens = count(usage?.completion_tokens);
  const cacheRead = count(usage?.prompt_tokens_details?.cached_tokens);
  const cacheWrite = count(usage?.prompt_tokens_details?.cache_write_tokens);
  const reasoning = count(usage?.completion_tokens_details?.reasoning_tokens);
  return {
    inputTokens: {
      total: usage == null ? undefined : promptTokens,
      noCache: usage == null ? undefined : Math.max(0, promptTokens - cacheRead - cacheWrite),
      cacheRead: usage == null ? undefined : cacheRead,
      cacheWrite: usage == null ? undefined : cacheWrite,
    },
    outputTokens: {
      total: usage == null ? undefined : completionTokens,
      text: usage == null ? undefined : Math.max(0, completionTokens - reasoning),
      reasoning: usage == null ? undefined : reasoning,
    },
    ...(usage == null ? {} : { raw: usage as unknown as NonNullable<ConvertedUsage["raw"]> }),
  };
};

/** The provider-reported cost of a call, from its provider metadata. */
export function providerCostUsd(metadata: ProviderMetadata | undefined): number | undefined {
  return finiteNumber(metadata?.[AGENT_PROVIDER_NAME]?.costUsd);
}

/** One model call of a turn, as the ledger records it (docs/05 §2.3, §9.1). */
export type ModelCallRecord = TokenUsage & {
  /** The 1-based step of the turn. */
  readonly step: number;
  /** The model of the provider that served the call. */
  readonly model: string;
  /** The real cost: the ledger, the question log and the spend net of a turn read it. */
  readonly costUsd: number;
  readonly costSource: "provider" | "configured";
  /** What the call counts against the daily budget and the visitor's ceiling, per USD (D34). */
  readonly budgetWeight: number;
  /** `true` when the call returned no usage and its tokens were estimated from its characters. */
  readonly estimated: boolean;
};

/** How the calls of one provider are priced. */
export type ProviderPricing = {
  readonly model: string;
  readonly prices: LlmPrices;
  /** The provider's own cost is used when it reports one (the OpenAI-compatible provider). */
  readonly reportsCost: boolean;
  /** The multiple of the prices above the long-prompt threshold; 1 when there is no tier (D36). */
  readonly longPromptFactor: number;
  readonly budgetWeight: number;
};

/** The pricing of every listed provider, and the one of a call whose provider is unknown. */
export type CallPricing = {
  readonly byProvider: Readonly<Partial<Record<LlmProviderKind, ProviderPricing>>>;
  readonly unknown: ProviderPricing;
};

export type CallPricingConfig = Pick<
  ServiceConfig,
  | "llmProviders"
  | "llmModel"
  | "llmPriceInputPerMtok"
  | "llmPriceCacheReadPerMtok"
  | "llmPriceCacheWritePerMtok"
  | "llmPriceOutputPerMtok"
  | "anthropicModel"
  | "anthropicPriceInputPerMtok"
  | "anthropicPriceCacheReadPerMtok"
  | "anthropicPriceCacheWritePerMtok"
  | "anthropicPriceOutputPerMtok"
  | "anthropicLongPromptPriceFactor"
  | "anthropicBudgetWeight"
>;

function providerPricing(kind: LlmProviderKind, config: CallPricingConfig): ProviderPricing {
  if (kind === "openai-compatible") {
    return {
      model: config.llmModel,
      prices: llmPricesOf(config),
      reportsCost: true,
      longPromptFactor: 1,
      budgetWeight: 1,
    };
  }
  return {
    model: config.anthropicModel,
    prices: {
      inputPerMtok: config.anthropicPriceInputPerMtok,
      cacheReadPerMtok: config.anthropicPriceCacheReadPerMtok,
      cacheWritePerMtok: config.anthropicPriceCacheWritePerMtok,
      outputPerMtok: config.anthropicPriceOutputPerMtok,
    },
    reportsCost: false,
    longPromptFactor: config.anthropicLongPromptPriceFactor,
    budgetWeight: config.anthropicBudgetWeight,
  };
}

/** The pricing of the configured providers (D34, docs/05 §9.1). */
export function callPricingOf(config: CallPricingConfig): CallPricing {
  const listed = config.llmProviders.map((kind) => providerPricing(kind, config));
  const first = listed[0] as ProviderPricing;
  const dearest = (key: keyof LlmPrices) => Math.max(...listed.map((p) => p.prices[key]));
  // With one provider, every call is that provider's.
  const unknown: ProviderPricing =
    listed.length === 1
      ? first
      : {
          model: first.model,
          prices: {
            inputPerMtok: dearest("inputPerMtok"),
            cacheReadPerMtok: dearest("cacheReadPerMtok"),
            cacheWritePerMtok: dearest("cacheWritePerMtok"),
            outputPerMtok: dearest("outputPerMtok"),
          },
          reportsCost: false,
          longPromptFactor: Math.max(...listed.map((p) => p.longPromptFactor)),
          budgetWeight: 1,
        };
  return Object.freeze({
    byProvider: Object.freeze(
      Object.fromEntries(config.llmProviders.map((kind, index) => [kind, listed[index]])),
    ),
    unknown,
  });
}

/** The pricing of the provider that served a call, or the unknown provider's. */
function pricingOf(pricing: CallPricing, metadata: ProviderMetadata | undefined): ProviderPricing {
  const served = servedProviderOf(metadata);
  return (served === null ? undefined : pricing.byProvider[served]) ?? pricing.unknown;
}

/** The record of a call from its tokens, by the rule of `provider`. */
function recordOf(
  step: number,
  tokens: TokenUsage,
  provider: ProviderPricing,
  providerCost: number | undefined,
  estimated: boolean,
): ModelCallRecord {
  const cost = modelCallCost(
    tokens,
    provider.reportsCost ? providerCost : undefined,
    provider.prices,
  );
  const factor =
    cost.costSource === "configured" && tokens.inputTokens > ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS
      ? provider.longPromptFactor
      : 1;
  return Object.freeze({
    step,
    model: provider.model,
    ...tokens,
    costUsd: cost.costUsd * factor,
    costSource: cost.costSource,
    budgetWeight: provider.budgetWeight,
    estimated,
  });
}

/** `true` when the AI SDK usage holds no token count at all (a call that returned none). */
export function isEmptyUsage(usage: LanguageModelUsage | undefined): boolean {
  return (
    usage === undefined || (usage.inputTokens === undefined && usage.outputTokens === undefined)
  );
}

/** The record of a call that returned its usage, priced by the provider that served it. */
export function callRecordFromUsage(input: {
  readonly step: number;
  readonly usage: LanguageModelUsage;
  readonly providerMetadata: ProviderMetadata | undefined;
  readonly pricing: CallPricing;
}): ModelCallRecord {
  const tokens: TokenUsage = {
    inputTokens: count(input.usage.inputTokens),
    cacheReadTokens: count(input.usage.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: count(input.usage.inputTokenDetails?.cacheWriteTokens),
    outputTokens: count(input.usage.outputTokens),
  };
  const provider = pricingOf(input.pricing, input.providerMetadata);
  return recordOf(input.step, tokens, provider, providerCostUsd(input.providerMetadata), false);
}

/** The record of a call without usage: `ceil(chars / 3)` output tokens at the configured price. */
export function estimatedCallRecord(input: {
  readonly step: number;
  readonly streamedChars: number;
  readonly pricing: CallPricing;
  readonly providerMetadata?: ProviderMetadata | undefined;
}): ModelCallRecord {
  const tokens: TokenUsage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: estimateTokens(input.streamedChars),
  };
  return recordOf(
    input.step,
    tokens,
    pricingOf(input.pricing, input.providerMetadata),
    undefined,
    true,
  );
}

/**
 * The record of a single call that failed without usage (the rewrite, job-offer phases A and C):
 * its input estimated from the request's characters, pessimistically (S81 (f)), since a provider
 * may have processed it; the provider is unknown.
 */
export function failedCallRecord(input: {
  readonly step: number;
  readonly requestChars: number;
  readonly pricing: CallPricing;
}): ModelCallRecord {
  const tokens: TokenUsage = {
    inputTokens: estimateTokens(input.requestChars),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  };
  return recordOf(input.step, tokens, input.pricing.unknown, undefined, true);
}

/** Token and cost totals of a list of calls. */
export function sumCalls(calls: readonly ModelCallRecord[]): TokenUsage & { costUsd: number } {
  return calls.reduce(
    (total, call) => ({
      inputTokens: total.inputTokens + call.inputTokens,
      cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
      outputTokens: total.outputTokens + call.outputTokens,
      costUsd: total.costUsd + call.costUsd,
    }),
    { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 },
  );
}
