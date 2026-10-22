// The agent's LLM client (docs/05-agent-runtime.md §2.1; AGENTS.md "LLM provider", rule 14): one
// explicit `@ai-sdk/openai-compatible` provider instance built from configuration at startup,
// never a bare model id string (a string would route through the Vercel AI Gateway). Any
// OpenAI-compatible endpoint works by configuration only: nothing here is specific to one host.
//
//   createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true,
//                            fetch: resilientFetch, metadataExtractor: openRouterCostExtractor })
//   llm(ASKFOLIO_LLM_MODEL)
//
// `convertUsage` adds the cache writes to the usage (cost.ts).
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ServiceConfig } from "@askfolio/shared";
import type { LanguageModel } from "ai";
import { openRouterCostExtractor, openRouterUsage } from "./cost.js";
import { AGENT_PROVIDER_NAME } from "./provider-options.js";
import type { FetchFunction } from "./resilient-fetch.js";

/** A language model object: never a bare model id string. */
export type AgentLanguageModel = Exclude<LanguageModel, string>;

export type AgentModelConfig = Pick<ServiceConfig, "llmBaseUrl" | "llmApiKey" | "llmModel">;

/** The agent's model, `ASKFOLIO_LLM_MODEL` of `ASKFOLIO_LLM_BASE_URL`, calling through `fetch`. */
export function createAgentModel(
  config: AgentModelConfig,
  options: { readonly fetch: FetchFunction },
): AgentLanguageModel {
  const llm = createOpenAICompatible({
    name: AGENT_PROVIDER_NAME,
    baseURL: config.llmBaseUrl,
    apiKey: config.llmApiKey.reveal(),
    includeUsage: true,
    fetch: options.fetch,
    metadataExtractor: openRouterCostExtractor,
    convertUsage: openRouterUsage,
  });
  return llm(config.llmModel);
}
