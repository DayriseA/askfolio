// Provider options of every agent model call (docs/05-agent-runtime.md §1.4, §2.2). The
// OpenAI-compatible provider copies the fields of `providerOptions.askfolio` into the request body:
//
//   ...ASKFOLIO_LLM_PROVIDER_OPTIONS (or its default: privacy routing on OpenRouter, {} elsewhere)
//   cache_control: { type: "ephemeral" }   ASKFOLIO_LLM_CACHE_CONTROL=auto, an `anthropic/` model,
//                                          and the integrator did not set `cache_control`
//   session_id: sha256(conversation id)    first 32 hex characters, base URL host `openrouter.ai`
//
// `session_id` is a routing field of the request body, never part of the prompt, so it does not
// break the byte-stable prefix (rule 10). Decision (S80 (c)): a turn without a conversation id
// sends no `session_id`.
import { createHash } from "node:crypto";
import { isOpenRouterBaseUrl, type ServiceConfig } from "@askfolio/shared";
import type { JSONValue } from "ai";

type JSONObject = Record<string, JSONValue>;

/** The provider name: `providerOptions.askfolio` carries the request fields. */
export const AGENT_PROVIDER_NAME = "askfolio";

/** Characters of the SHA-256 hex digest sent as OpenRouter `session_id`. */
export const STICKY_KEY_HEX_CHARS = 32;

export type ProviderOptionsConfig = Pick<
  ServiceConfig,
  "llmBaseUrl" | "llmModel" | "llmProviderOptions" | "llmCacheControl"
>;

/** The OpenRouter sticky-routing key of a conversation. */
export function stickyKey(conversationId: string): string {
  return createHash("sha256")
    .update(conversationId, "utf8")
    .digest("hex")
    .slice(0, STICKY_KEY_HEX_CHARS);
}

/** The request fields of one call, under the provider name. */
export function buildProviderOptions(
  config: ProviderOptionsConfig,
  conversationId: string | null,
): { [AGENT_PROVIDER_NAME]: JSONObject } {
  // Validated as a JSON object by the configuration schema.
  const integrator = config.llmProviderOptions as JSONObject;
  const anthropicAuto =
    config.llmCacheControl === "auto" &&
    config.llmModel.startsWith("anthropic/") &&
    !Object.hasOwn(integrator, "cache_control");
  const isOpenRouter = isOpenRouterBaseUrl(config.llmBaseUrl);
  return {
    [AGENT_PROVIDER_NAME]: {
      ...integrator,
      ...(anthropicAuto ? { cache_control: { type: "ephemeral" } } : {}),
      ...(isOpenRouter && conversationId !== null ? { session_id: stickyKey(conversationId) } : {}),
    },
  };
}
