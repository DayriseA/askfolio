// The failover model (D3; docs/05-agent-runtime.md §2.6): one `LanguageModelV4` over the listed
// providers, used by every model call of the service (the tool loop of chat and of job-offer phase
// B, the rewrite, job-offer phases A and C). AI SDK 7 has no failover primitive.
//
// - A call goes to the first provider of `ProviderHealth.order()` (exhausted providers left out,
//   those down after the others), shaped for it by its entry's `prepare` (instructions, provider
//   options, the history's reasoning parts and tool-call identifiers).
// - Any failure before the provider produced its first content part sends the same call to the
//   next provider, except an abort (the visitor left or stopped, the turn's deadline passed):
//   nobody waits for the answer then. A streamed call to a provider that is not the last of the
//   order is buffered until its first content part, which must come within
//   `LLM_PROVIDER_FIRST_PART_TIMEOUT_MS`; the last provider's stream is passed through as it comes,
//   under the AI SDK's own first-chunk timeout. After the first content part the stream is passed
//   through as it comes: an error part reaches the caller like any other part. A refusal (`content-filter`) is a finish, not a failure.
// - Every failure is classified and recorded (`provider-exhaustion.ts`) and logged with the
//   provider, the status, the error type and the error code, never the body or the message.
// - The `finish` part, or the generate result, says which provider served under
//   `providerMetadata.askfolioServedBy.provider`; the usage and the provider metadata are those
//   of the provider that served.
// - A tool call answered to `toolChoice: "none"` (a provider that ignores it) is left out of the
//   answer (§4): the AI SDK would turn the whole answer, text and usage included, into a
//   `ToolChoiceViolationError`.
// - Retries (§2.4): the AI SDK's `maxRetries` wraps this model. When only one provider was tried,
//   its error is thrown as it is and retried like any error of a single provider; when two were tried, `ProvidersFailedError`
//   is thrown, which the AI SDK does not retry, so two providers never multiply the attempts of a
//   failing call. When every listed provider is exhausted, `ProvidersExhaustedError`. An error part
//   of a stream reaches the AI SDK as not retryable, since `maxRetries` would otherwise repeat the
//   step on top of the loop's own single retry of a failed stream.
import { LLM_PROVIDER_FIRST_PART_TIMEOUT_MS, type LlmProviderKind } from "@askfolio/shared";
import type { LanguageModel, ProviderMetadata } from "ai";
import type { Logger } from "../logger.js";
import {
  classifyProviderFailure,
  failureFields,
  notRetriedBySdk,
  type ProviderHealth,
  ProvidersExhaustedError,
} from "./provider-exhaustion.js";

/** The provider-level model interface (`@ai-sdk/provider`), as the `ai` package exposes it. */
export type LanguageModelV4 = Extract<LanguageModel, { readonly specificationVersion: "v4" }>;
export type LanguageModelV4CallOptions = Parameters<LanguageModelV4["doStream"]>[0];
type StreamResult = Awaited<ReturnType<LanguageModelV4["doStream"]>>;
type GenerateResult = Awaited<ReturnType<LanguageModelV4["doGenerate"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** The provider metadata key that names the provider that served a call. */
export const SERVED_BY_METADATA_KEY = "askfolioServedBy";

export type FailoverEntry = {
  readonly kind: LlmProviderKind;
  readonly model: LanguageModelV4;
  /** The call as this provider receives it. */
  readonly prepare: (options: LanguageModelV4CallOptions) => LanguageModelV4CallOptions;
};

/** Two providers were tried and both failed: thrown so that the AI SDK does not retry. */
export class ProvidersFailedError extends Error {
  override readonly name = "ProvidersFailedError";
  readonly errors: readonly unknown[];
  constructor(errors: readonly unknown[]) {
    super("every provider tried failed", { cause: errors.at(-1) });
    this.errors = errors;
  }
}

/** A provider that is not the last of the order produced no content part in time. */
export class FirstPartTimeoutError extends Error {
  override readonly name = "FirstPartTimeoutError";
  constructor() {
    super("the provider produced no content part in time");
  }
}

/** A provider that is not the last of the order closed its stream before any content or finish. */
export class StreamEndedEarlyError extends Error {
  override readonly name = "StreamEndedEarlyError";
  constructor() {
    super("the provider closed its stream before any content part");
  }
}

/**
 * Parts that are not content: a provider that sent only these has produced nothing yet. `custom` is
 * a provider's own part, never text, reasoning or a tool call: the Anthropic provider sends one
 * when the API opens a message (`anthropic.message_start`), before any content block.
 */
const NOT_CONTENT: ReadonlySet<string> = new Set([
  "stream-start",
  "response-metadata",
  "raw",
  "custom",
]);

/** The parts of a streamed tool call. */
const TOOL_CALL_PARTS: ReadonlySet<string> = new Set([
  "tool-input-start",
  "tool-input-delta",
  "tool-input-end",
  "tool-call",
]);

/** The provider that served a call, from its provider metadata; `null` when not marked. */
export function servedProviderOf(metadata: ProviderMetadata | undefined): LlmProviderKind | null {
  const provider = metadata?.[SERVED_BY_METADATA_KEY]?.provider;
  return provider === "openai-compatible" || provider === "anthropic" ? provider : null;
}

function servedBy(metadata: ProviderMetadata | undefined, kind: LlmProviderKind): ProviderMetadata {
  return { ...metadata, [SERVED_BY_METADATA_KEY]: { provider: kind } };
}

/** `reader.read()`, or a rejection as soon as `signal` aborts. */
function readWithin<T>(
  reader: ReadableStreamDefaultReader<T>,
  signal: AbortSignal,
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<T>["read"]>>> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** The buffered parts, then the rest of the provider's stream. */
function replay(
  buffered: readonly StreamPart[],
  reader: ReadableStreamDefaultReader<StreamPart>,
): ReadableStream<StreamPart> {
  let index = 0;
  return new ReadableStream<StreamPart>({
    async pull(controller) {
      if (index < buffered.length) {
        controller.enqueue(buffered[index] as StreamPart);
        index += 1;
        return;
      }
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

export type FailoverModelDeps = {
  readonly entries: readonly FailoverEntry[];
  readonly health: ProviderHealth;
  readonly logger?: Pick<Logger, "warn" | "error">;
  /** `LLM_PROVIDER_FIRST_PART_TIMEOUT_MS` by default (tests lower it). */
  readonly firstPartTimeoutMs?: number;
};

export function createFailoverModel(deps: FailoverModelDeps): LanguageModelV4 {
  const { entries, health } = deps;
  const first = entries[0];
  if (first === undefined) throw new Error("the failover model needs at least one provider");
  const byKind = new Map(entries.map((entry) => [entry.kind, entry]));
  const firstPartTimeoutMs = deps.firstPartTimeoutMs ?? LLM_PROVIDER_FIRST_PART_TIMEOUT_MS;

  const recordFailure = (kind: LlmProviderKind, error: unknown, next: boolean): void => {
    const failure = classifyProviderFailure(kind, error);
    health.record(kind, failure);
    const fields = { event: "llm_provider_failed", provider: kind, failure, failover: next };
    const details = { ...fields, ...failureFields(error) };
    if (failure === "request") {
      deps.logger?.error(details, "the provider refused the request: a fault of the request?");
    } else {
      deps.logger?.warn(details, "the provider failed");
    }
  };

  /**
   * Marks the finish with the provider that served; classifies an error part; leaves out the tool
   * calls of a call that allows none.
   */
  const tap = (kind: LlmProviderKind, call: LanguageModelV4CallOptions) =>
    new TransformStream<StreamPart, StreamPart>({
      transform(part, controller) {
        if (call.toolChoice?.type === "none" && TOOL_CALL_PARTS.has(part.type)) return;
        if (part.type === "finish") {
          controller.enqueue({ ...part, providerMetadata: servedBy(part.providerMetadata, kind) });
          return;
        }
        if (part.type === "error") {
          recordFailure(kind, part.error, false);
          if (health.allExhausted()) {
            controller.enqueue({
              type: "error",
              error: new ProvidersExhaustedError({ cause: part.error }),
            });
            return;
          }
          controller.enqueue({ type: "error", error: notRetriedBySdk(part.error) });
          return;
        }
        controller.enqueue(part);
      },
    });

  async function inOrder<T>(
    options: LanguageModelV4CallOptions,
    run: (entry: FailoverEntry, call: LanguageModelV4CallOptions, last: boolean) => Promise<T>,
  ): Promise<T> {
    const order = health.order().flatMap((kind) => byKind.get(kind) ?? []);
    if (order.length === 0) throw new ProvidersExhaustedError();
    const errors: unknown[] = [];
    for (const [index, entry] of order.entries()) {
      const last = index === order.length - 1;
      try {
        const result = await run(entry, entry.prepare(options), last);
        health.served(entry.kind);
        return result;
      } catch (error) {
        // An abort ends the call: nobody waits for an answer from another provider.
        if (options.abortSignal?.aborted === true) throw error;
        recordFailure(entry.kind, error, !last);
        errors.push(error);
      }
    }
    if (health.allExhausted()) throw new ProvidersExhaustedError({ cause: errors.at(-1) });
    if (errors.length === 1) throw errors[0];
    throw new ProvidersFailedError(errors);
  }

  /** A streamed call to a provider that is not the last: buffered until its first content part. */
  async function firstPartOf(
    entry: FailoverEntry,
    call: LanguageModelV4CallOptions,
  ): Promise<StreamResult> {
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(new FirstPartTimeoutError()), firstPartTimeoutMs);
    const signal =
      call.abortSignal === undefined
        ? timer.signal
        : AbortSignal.any([call.abortSignal, timer.signal]);
    try {
      const result = await entry.model.doStream({ ...call, abortSignal: signal });
      const reader = result.stream.getReader();
      const buffered: StreamPart[] = [];
      try {
        for (;;) {
          const next = await readWithin(reader, signal);
          // Closed with no content part and no finish: no answer, the next provider is tried.
          if (next.done) throw new StreamEndedEarlyError();
          if (next.value.type === "error") throw next.value.error;
          buffered.push(next.value);
          if (!NOT_CONTENT.has(next.value.type)) break;
        }
      } catch (error) {
        reader.cancel().catch(() => undefined);
        throw error;
      }
      return { ...result, stream: replay(buffered, reader).pipeThrough(tap(entry.kind, call)) };
    } catch (error) {
      if (timer.signal.aborted && call.abortSignal?.aborted !== true) throw timer.signal.reason;
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    specificationVersion: "v4",
    provider: first.model.provider,
    modelId: first.model.modelId,
    supportedUrls: first.model.supportedUrls,
    doStream: (options) =>
      inOrder(options, async (entry, call, last): Promise<StreamResult> => {
        if (!last) return firstPartOf(entry, call);
        const result = await entry.model.doStream(call);
        return { ...result, stream: result.stream.pipeThrough(tap(entry.kind, call)) };
      }),
    doGenerate: (options) =>
      inOrder(options, async (entry, call): Promise<GenerateResult> => {
        const result = await entry.model.doGenerate(call);
        const content =
          call.toolChoice?.type === "none"
            ? result.content.filter((part) => part.type !== "tool-call")
            : result.content;
        return {
          ...result,
          content,
          providerMetadata: servedBy(result.providerMetadata, entry.kind),
        };
      }),
  };
}
