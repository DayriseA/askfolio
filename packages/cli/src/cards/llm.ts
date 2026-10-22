// The card model call (docs/04-snapshot-and-manifest.md §6.3; docs/05-agent-runtime.md §2.1-2.2;
// AGENTS.md "LLM provider"). The model is always built from configuration through one explicit
// `@ai-sdk/openai-compatible` provider instance named `askfolio`, never from a bare model id
// (which would route through the Vercel AI Gateway). Each call: temperature 0, the card JSON
// Schema as `response_format` (schema mode), a 120 s timeout, at most 4,000 output tokens (8,000
// for `summary-only`), the provider options of `ASKFOLIO_LLM_PROVIDER_OPTIONS` or their default.
// HTTP 429 and 5xx are retried 3 times after 1 s, 4 s and 16 s; anything else that prevents an
// answer is `llm_unavailable` (exit 6).
//
// Decisions (S28, S29, S68): the AI SDK's own retries are off (`maxRetries: 0`), the backoff above
// is applied here; a 4xx answer whose body or message names `response_format` switches the call,
// and every later call of the same generation, to JSON object mode (`{ "type": "json_object" }`)
// once; the schema is sent with `strictJsonSchema: false` (an optional field such as `modules` is
// refused by strict providers; the Zod schema checks the output anyway); a network failure or a
// timeout is not retried; the card call reads neither `ASKFOLIO_LLM_TIMEOUT_MS` nor
// `ASKFOLIO_LLM_MAX_RETRIES`, which configure the service's agent steps.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { CliConfig, Tier } from "@askfolio/shared";
import {
  APICallError,
  generateText,
  type JSONValue,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  NoObjectGeneratedError,
  Output,
} from "ai";
import { CliError } from "../errors.js";
import type { Output as CliOutput } from "../output.js";
import { cardResponseJsonSchema } from "./schema.js";

/** The provider name: `providerOptions.askfolio` carries the integrator's request fields. */
export const CARD_PROVIDER_NAME = "askfolio";
/** Timeout of one card call (§6.3). */
export const CARD_TIMEOUT_MS = 120_000;
/** `max_tokens` per tier (§6.3). */
export const CARD_MAX_OUTPUT_TOKENS: { readonly [T in Tier]: number } = Object.freeze({
  public: 4000,
  private: 4000,
  "summary-only": 8000,
});
/** Waits before the 3 retries of a 429 or 5xx answer (§6.3). */
export const CARD_RETRY_DELAYS_MS: readonly number[] = Object.freeze([1000, 4000, 16_000]);

/** A language model object: never a bare model id string. */
export type CardLanguageModel = Exclude<LanguageModel, string>;

/** The configuration a card call reads (`parseCliConfig(env, "build")`). */
export type CardLlmConfig = Pick<
  CliConfig<"build">,
  "llmBaseUrl" | "llmApiKey" | "llmProviderOptions" | "cardModel"
>;

/** `fetch` as the provider calls it; injected by tests, never set in production. */
export type FetchFunction = typeof globalThis.fetch;

/**
 * The card model `ASKFOLIO_CARD_MODEL` (default `ASKFOLIO_LLM_MODEL`) of the configured endpoint.
 * `supportsStructuredOutputs` lets a call send the JSON Schema; a call without a schema gets JSON
 * object mode.
 */
export function createCardModel(
  config: CardLlmConfig,
  options: { readonly fetch?: FetchFunction } = {},
): CardLanguageModel {
  const provider = createOpenAICompatible({
    name: CARD_PROVIDER_NAME,
    baseURL: config.llmBaseUrl,
    apiKey: config.llmApiKey.reveal(),
    includeUsage: true,
    supportsStructuredOutputs: true,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return provider.chatModel(config.cardModel);
}

export type ResponseMode = "json-schema" | "json-object";

export type CardLlmOptions = {
  readonly model: CardLanguageModel;
  /** `ASKFOLIO_LLM_PROVIDER_OPTIONS`, or `defaultProviderOptions(baseUrl)`. */
  readonly providerOptions: Readonly<Record<string, unknown>>;
  readonly output?: CliOutput;
  /** Waits between retries; `setTimeout` by default. */
  readonly sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Signals the switch to JSON object mode. */
class ResponseFormatRefused extends Error {}

function isRetryableStatus(status: number | undefined): boolean {
  return status === 429 || (status !== undefined && status >= 500 && status <= 599);
}

function namesResponseFormat(error: APICallError): boolean {
  return `${error.message}\n${error.responseBody ?? ""}`.includes("response_format");
}

function describe(error: unknown): string {
  if (APICallError.isInstance(error)) {
    return error.statusCode === undefined
      ? `the endpoint is unreachable (${error.message})`
      : `HTTP ${error.statusCode}: ${error.message}`;
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `no answer within ${CARD_TIMEOUT_MS / 1000} s`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The card calls of one generation: the first call and its repair share the response mode, so a
 * provider that refused the schema is asked for a JSON object both times.
 */
export class CardLlm {
  readonly #options: CardLlmOptions;
  #mode: ResponseMode = "json-schema";
  #calls = 0;

  constructor(options: CardLlmOptions) {
    this.#options = options;
  }

  get mode(): ResponseMode {
    return this.#mode;
  }

  /** HTTP requests made so far, retries included. */
  get calls(): number {
    return this.#calls;
  }

  /**
   * Sends `messages` with `instructions`; returns the text of the answer, parsed by nobody: the
   * card validation reads it. Throws `llm_unavailable`.
   */
  async complete(request: {
    readonly projectId: string;
    readonly tier: Tier;
    readonly instructions: string;
    readonly messages: readonly ModelMessage[];
  }): Promise<string> {
    for (;;) {
      try {
        return await this.#withRetries(request);
      } catch (error) {
        if (!(error instanceof ResponseFormatRefused)) throw error;
        this.#mode = "json-object";
        this.#options.output?.debug(
          `${request.projectId}: the endpoint refused the JSON schema; using JSON object mode`,
        );
      }
    }
  }

  async #withRetries(request: Parameters<CardLlm["complete"]>[0]): Promise<string> {
    const sleep = this.#options.sleep ?? defaultSleep;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.#once(request);
      } catch (error) {
        if (error instanceof ResponseFormatRefused) throw error;
        const status = APICallError.isInstance(error) ? error.statusCode : undefined;
        const delay = CARD_RETRY_DELAYS_MS[attempt];
        if (isRetryableStatus(status) && delay !== undefined) {
          this.#options.output?.debug(
            `${request.projectId}: card model answered HTTP ${status}; retrying in ${delay / 1000} s`,
          );
          await sleep(delay);
          continue;
        }
        throw new CliError(
          "llm_unavailable",
          `card generation failed for ${request.projectId}: ${describe(error)}`,
          { cause: error },
        );
      }
    }
  }

  async #once(request: Parameters<CardLlm["complete"]>[0]): Promise<string> {
    const output =
      this.#mode === "json-schema"
        ? Output.object({
            schema: jsonSchema(cardResponseJsonSchema(request.tier)),
            name: "card",
          })
        : Output.json({ name: "card" });
    this.#calls += 1;
    try {
      const result = await generateText({
        model: this.#options.model,
        instructions: request.instructions,
        messages: [...request.messages],
        output,
        temperature: 0,
        maxOutputTokens: CARD_MAX_OUTPUT_TOKENS[request.tier],
        maxRetries: 0,
        timeout: CARD_TIMEOUT_MS,
        providerOptions: {
          [CARD_PROVIDER_NAME]: {
            // Validated as a JSON object by the configuration schema.
            ...(this.#options.providerOptions as Record<string, JSONValue>),
            strictJsonSchema: false,
          },
        },
      });
      return result.text;
    } catch (error) {
      // The SDK parses the answer as JSON; a text that does not parse is the validation's to
      // report (and repair), not a call failure.
      if (NoObjectGeneratedError.isInstance(error)) return error.text ?? "";
      if (
        this.#mode === "json-schema" &&
        APICallError.isInstance(error) &&
        error.statusCode !== undefined &&
        error.statusCode >= 400 &&
        error.statusCode < 500 &&
        error.statusCode !== 429 &&
        namesResponseFormat(error)
      ) {
        throw new ResponseFormatRefused();
      }
      throw error;
    }
  }
}
