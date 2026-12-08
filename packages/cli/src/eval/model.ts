// The grader model of `askfolio eval` (docs/07-maintainer-cli.md §2.7; AGENTS.md "LLM provider"):
// always built from configuration through one explicit `@ai-sdk/openai-compatible` provider
// instance named `askfolio`, never from a bare model id (which would route through the Vercel AI
// Gateway). The model id is `--model`, else `ASKFOLIO_LLM_MODEL` (S100 (e)).
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { CliConfig } from "@askfolio/shared";
import type { LanguageModel } from "ai";

/** The provider name: `providerOptions.askfolio` carries the integrator's request fields. */
export const GRADER_PROVIDER_NAME = "askfolio";

/** A language model object: never a bare model id string. */
export type GraderLanguageModel = Exclude<LanguageModel, string>;

/** What the grader model is built from: the endpoint of `eval`'s configuration and a model id. */
export type GraderLlmConfig = Pick<CliConfig<"eval --grader api">, "llmBaseUrl" | "llmApiKey"> & {
  readonly model: string;
};

/** `fetch` as the provider calls it; injected by tests, never set in production. */
export type FetchFunction = typeof globalThis.fetch;

/** The grader model `config.model` of the configured endpoint. */
export function createGraderModel(
  config: GraderLlmConfig,
  options: { readonly fetch?: FetchFunction } = {},
): GraderLanguageModel {
  const provider = createOpenAICompatible({
    name: GRADER_PROVIDER_NAME,
    baseURL: config.llmBaseUrl,
    apiKey: config.llmApiKey.reveal(),
    includeUsage: true,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return provider.chatModel(config.model);
}
