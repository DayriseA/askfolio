// The agent's LLM client (D3; docs/05-agent-runtime.md §2.1, §2.6; AGENTS.md "LLM provider",
// rule 14): one explicit provider instance per listed provider, built from configuration at
// startup, never a bare model id string (a string would route through the Vercel AI Gateway), and
// the failover model over them in the order of `ASKFOLIO_LLM_PROVIDERS`.
//
//   openai-compatible  createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true,
//                        fetch: resilientFetch, metadataExtractor: openRouterCostExtractor,
//                        convertUsage: openRouterUsage })(ASKFOLIO_LLM_MODEL)
//   anthropic          createAnthropic({ baseURL, apiKey, fetch: resilientFetch })(ASKFOLIO_ANTHROPIC_MODEL)
//
// Each provider receives the call shaped for it (`prepare`):
// - openai-compatible: the instructions as one system string, segment 1, a blank line, the scope
//   block (and, for a job offer, a blank line and the job-offer prompt), so that its request does
//   not depend on whether a second provider is listed; only `providerOptions.askfolio`; no reasoning part the
//   Anthropic provider produced.
// - anthropic: the instructions as system blocks, segment 1 and the scope block each with its
//   cache breakpoint; only `providerOptions.anthropic`; no reasoning part without Anthropic's
//   signature; tool-call identifiers limited to the characters the Messages API accepts.
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LlmProviderKind, ServiceConfig } from "@askfolio/shared";
import type { LanguageModel } from "ai";
import type { Logger } from "../logger.js";
import { openRouterCostExtractor, openRouterUsage } from "./cost.js";
import {
  createFailoverModel,
  type FailoverEntry,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
} from "./failover.js";
import { SYSTEM_BLOCK_SEPARATOR } from "./prompts.js";
import { ProviderHealth } from "./provider-exhaustion.js";
import { AGENT_PROVIDER_NAME, ANTHROPIC_PROVIDER_NAME } from "./provider-options.js";
import type { FetchFunction } from "./resilient-fetch.js";

/** A language model object: never a bare model id string. */
export type AgentLanguageModel = Exclude<LanguageModel, string>;

export type AgentModelConfig = Pick<
  ServiceConfig,
  | "llmProviders"
  | "llmBaseUrl"
  | "llmApiKey"
  | "llmModel"
  | "anthropicBaseUrl"
  | "anthropicApiKey"
  | "anthropicModel"
>;

type Prompt = LanguageModelV4CallOptions["prompt"];
type Message = Prompt[number];

/** The characters of a Messages API tool-use identifier. */
const ANTHROPIC_TOOL_ID_REJECTED = /[^A-Za-z0-9_-]/g;

function onlyProviderOptions(options: LanguageModelV4CallOptions, name: string) {
  const own = options.providerOptions?.[name];
  return own === undefined ? {} : { providerOptions: { [name]: own } };
}

function isAnthropicReasoning(part: { type: string; providerOptions?: object }): boolean {
  return (
    part.type === "reasoning" &&
    (part.providerOptions as Record<string, unknown> | undefined)?.[ANTHROPIC_PROVIDER_NAME] !==
      undefined
  );
}

/** The leading system messages joined into one, without provider options. */
function oneSystemMessage(prompt: Prompt): Prompt {
  let count = 0;
  while (prompt[count]?.role === "system") count += 1;
  if (count === 0 || (count === 1 && prompt[0]?.providerOptions === undefined)) return prompt;
  const text = prompt
    .slice(0, count)
    .map((message) => message.content as string)
    .join(SYSTEM_BLOCK_SEPARATOR);
  return [{ role: "system", content: text }, ...prompt.slice(count)];
}

/** The assistant messages without the reasoning parts `keep` refuses. */
function filterReasoning(prompt: Prompt, keep: (part: { type: string }) => boolean): Prompt {
  return prompt.map((message): Message => {
    if (message.role !== "assistant") return message;
    const content = message.content.filter((part) => part.type !== "reasoning" || keep(part));
    return content.length === message.content.length ? message : { ...message, content };
  });
}

/**
 * The prompt without the reasoning of assistant messages before the last user message. Anthropic
 * reads the thinking of the turn in progress only (the tool loop after the last user message) and
 * ignores an earlier turn's; it refuses one whose signature was bound to another prefix, which a
 * call that replays a loop's messages under a new note has (job-offer phase C, the rewrite).
 */
function currentTurnReasoningOnly(prompt: Prompt): Prompt {
  const lastUser = prompt.findLastIndex((message) => message.role === "user");
  return prompt.map((message, index): Message => {
    if (message.role !== "assistant" || index > lastUser) return message;
    const content = message.content.filter((part) => part.type !== "reasoning");
    return content.length === message.content.length ? message : { ...message, content };
  });
}

function anthropicToolId(id: string): string {
  return id.replace(ANTHROPIC_TOOL_ID_REJECTED, "_");
}

function withAnthropicToolIds(prompt: Prompt): Prompt {
  return prompt.map((message): Message => {
    if (message.role === "assistant") {
      return {
        ...message,
        content: message.content.map((part) =>
          part.type === "tool-call" || part.type === "tool-result"
            ? { ...part, toolCallId: anthropicToolId(part.toolCallId) }
            : part,
        ),
      };
    }
    if (message.role === "tool") {
      return {
        ...message,
        content: message.content.map((part) =>
          part.type === "tool-result"
            ? { ...part, toolCallId: anthropicToolId(part.toolCallId) }
            : part,
        ),
      };
    }
    return message;
  });
}

/** The call as the OpenAI-compatible provider receives it. */
export function prepareOpenAICompatible(
  options: LanguageModelV4CallOptions,
): LanguageModelV4CallOptions {
  const { providerOptions: _, ...rest } = options;
  const prompt = filterReasoning(
    oneSystemMessage(options.prompt),
    (part) => !isAnthropicReasoning(part),
  );
  return { ...rest, ...onlyProviderOptions(options, AGENT_PROVIDER_NAME), prompt };
}

/** The call as the Anthropic provider receives it. */
export function prepareAnthropic(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const { providerOptions: _, ...rest } = options;
  const prompt = withAnthropicToolIds(
    currentTurnReasoningOnly(filterReasoning(options.prompt, isAnthropicReasoning)),
  );
  return { ...rest, ...onlyProviderOptions(options, ANTHROPIC_PROVIDER_NAME), prompt };
}

function providerModel(
  kind: LlmProviderKind,
  config: AgentModelConfig,
  fetch: FetchFunction,
): LanguageModelV4 {
  if (kind === "anthropic") {
    if (config.anthropicApiKey === null) throw new Error("ASKFOLIO_ANTHROPIC_API_KEY is not set");
    return createAnthropic({
      baseURL: config.anthropicBaseUrl,
      apiKey: config.anthropicApiKey.reveal(),
      fetch,
    })(config.anthropicModel);
  }
  if (config.llmApiKey === null) throw new Error("ASKFOLIO_LLM_API_KEY is not set");
  return createOpenAICompatible({
    name: AGENT_PROVIDER_NAME,
    baseURL: config.llmBaseUrl,
    apiKey: config.llmApiKey.reveal(),
    includeUsage: true,
    fetch,
    metadataExtractor: openRouterCostExtractor,
    convertUsage: openRouterUsage,
  })(config.llmModel);
}

/** The entry of one provider of the failover model. */
export function failoverEntry(kind: LlmProviderKind, model: LanguageModelV4): FailoverEntry {
  return {
    kind,
    model,
    prepare: kind === "anthropic" ? prepareAnthropic : prepareOpenAICompatible,
  };
}

export type AgentModelOptions = {
  readonly fetch: FetchFunction;
  readonly logger?: Pick<Logger, "warn" | "error">;
  /** The providers' state; a new one over `config.llmProviders` by default. */
  readonly health?: ProviderHealth;
  /** The clock of a new providers' state (the service's clock; `Date.now` by default). */
  readonly clock?: () => number;
  /** Replaces a listed provider's model (tests: a mock in place of the real instance). */
  readonly models?: Partial<Record<LlmProviderKind, LanguageModelV4>>;
  readonly firstPartTimeoutMs?: number;
};

/** The agent's model: the failover model over the listed providers, calling through `fetch`. */
export function createAgentModel(
  config: AgentModelConfig,
  options: AgentModelOptions,
): AgentLanguageModel {
  return createFailoverModel({
    entries: config.llmProviders.map((kind) =>
      failoverEntry(kind, options.models?.[kind] ?? providerModel(kind, config, options.fetch)),
    ),
    health: options.health ?? new ProviderHealth(config.llmProviders, options.clock),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.firstPartTimeoutMs === undefined
      ? {}
      : { firstPartTimeoutMs: options.firstPartTimeoutMs }),
  });
}
