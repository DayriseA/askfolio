// Provider options of every agent model call (docs/05-agent-runtime.md §1.4, §2.2). The
// OpenAI-compatible provider copies the fields of `providerOptions.askfolio` into the request body:
//
//   ...ASKFOLIO_LLM_PROVIDER_OPTIONS (or its default: privacy routing on OpenRouter, {} elsewhere)
//   cache_control: { type: "ephemeral" }   ASKFOLIO_LLM_CACHE_CONTROL=auto, an `anthropic/` model,
//                                          and the integrator did not set `cache_control`
//   session_id: sha256(conversation id)    first 32 hex characters, base URL host `openrouter.ai`
//   reasoningEffort: ASKFOLIO_LLM_REASONING_EFFORT
//                                          when set, and the integrator set none of
//                                          `reasoning_effort`, `reasoningEffort`, `reasoning`
//
// The reasoning effort (D29): `reasoningEffort` is the provider option the OpenAI-compatible
// provider writes to the body as `reasoning_effort`, the field OpenAI and OpenRouter read (OpenRouter
// as a shorthand of `reasoning.effort`). The provider writes `reasoning_effort` after the copied
// fields, so an integrator's own `reasoning_effort` would be overwritten, by `undefined` when no
// effort is set: it is passed as `reasoningEffort` instead, which the provider writes as the same
// field. An integrator's field always wins over the variable; `reasoning` (OpenRouter's object)
// counts, since OpenRouter refuses a `reasoning_effort` that differs from `reasoning.effort`.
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
  "llmBaseUrl" | "llmModel" | "llmProviderOptions" | "llmCacheControl" | "llmReasoningEffort"
>;

/** Integrator fields that set the reasoning effort; any of them wins over the variable. */
const INTEGRATOR_REASONING_FIELDS = ["reasoning_effort", "reasoningEffort", "reasoning"] as const;

/**
 * The reasoning-effort fields of a call: the integrator's `reasoning_effort` moved to
 * `reasoningEffort` (which the provider writes as `reasoning_effort`), or the variable when the
 * integrator set no reasoning field, or nothing.
 */
function reasoningFields(
  integrator: JSONObject,
  effort: ProviderOptionsConfig["llmReasoningEffort"],
): { rest: JSONObject; fields: JSONObject } {
  const { reasoning_effort: integratorEffort, ...rest } = integrator;
  if (typeof integratorEffort === "string" && !Object.hasOwn(integrator, "reasoningEffort")) {
    return { rest, fields: { reasoningEffort: integratorEffort } };
  }
  if (INTEGRATOR_REASONING_FIELDS.some((field) => Object.hasOwn(integrator, field))) {
    return { rest: integrator, fields: {} };
  }
  return { rest: integrator, fields: effort === null ? {} : { reasoningEffort: effort } };
}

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
  const reasoning = reasoningFields(integrator, config.llmReasoningEffort);
  return {
    [AGENT_PROVIDER_NAME]: {
      ...reasoning.rest,
      ...reasoning.fields,
      ...(anthropicAuto ? { cache_control: { type: "ephemeral" } } : {}),
      ...(isOpenRouter && conversationId !== null ? { session_id: stickyKey(conversationId) } : {}),
    },
  };
}
