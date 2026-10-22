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
import type {
  MetadataExtractor,
  OpenAICompatibleProviderSettings,
} from "@ai-sdk/openai-compatible";
import type { LanguageModelUsage, ProviderMetadata } from "ai";
import { estimateTokens, type LlmPrices, modelCallCost, type TokenUsage } from "../state/cost.js";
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
  readonly model: string;
  readonly costUsd: number;
  readonly costSource: "provider" | "configured";
  /** `true` when the call returned no usage and its tokens were estimated from its characters. */
  readonly estimated: boolean;
};

/** `true` when the AI SDK usage holds no token count at all (a call that returned none). */
export function isEmptyUsage(usage: LanguageModelUsage | undefined): boolean {
  return (
    usage === undefined || (usage.inputTokens === undefined && usage.outputTokens === undefined)
  );
}

/** The record of a call that returned its usage. */
export function callRecordFromUsage(input: {
  readonly step: number;
  readonly model: string;
  readonly usage: LanguageModelUsage;
  readonly providerMetadata: ProviderMetadata | undefined;
  readonly prices: LlmPrices;
}): ModelCallRecord {
  const tokens: TokenUsage = {
    inputTokens: count(input.usage.inputTokens),
    cacheReadTokens: count(input.usage.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: count(input.usage.inputTokenDetails?.cacheWriteTokens),
    outputTokens: count(input.usage.outputTokens),
  };
  const cost = modelCallCost(tokens, providerCostUsd(input.providerMetadata), input.prices);
  return Object.freeze({
    step: input.step,
    model: input.model,
    ...tokens,
    ...cost,
    estimated: false,
  });
}

/** The record of a call without usage: `ceil(chars / 3)` output tokens at the configured price. */
export function estimatedCallRecord(input: {
  readonly step: number;
  readonly model: string;
  readonly streamedChars: number;
  readonly prices: LlmPrices;
}): ModelCallRecord {
  const tokens: TokenUsage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: estimateTokens(input.streamedChars),
  };
  return Object.freeze({
    step: input.step,
    model: input.model,
    ...tokens,
    ...modelCallCost(tokens, undefined, input.prices),
    estimated: true,
  });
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
