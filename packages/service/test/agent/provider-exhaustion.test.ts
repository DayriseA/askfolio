// Provider exhaustion (D3, docs/05 §2.4, §2.6, §9.3, docs/06 §4.1): for the
// OpenAI-compatible provider an HTTP 402, or an HTTP 403 with OpenRouter's key-limit marker, is
// exhaustion and any other 403 counts the provider down; Anthropic's credits and spend limits;
// `isProviderExhausted` only when every listed provider is. The classifier alone, then a chat turn
// through the real OpenAI-compatible provider against a fake endpoint that answers the recorded
// refusal (no network call).

import { fixtureProjects } from "@askfolio/shared/node";
import { APICallError, RetryError } from "ai";
import { describe, expect, it, vi } from "vitest";
import { createAgentModel } from "../../src/agent/provider.js";
import {
  classifyProviderFailure,
  failureFields,
  isProviderExhausted,
  KEY_LIMIT_SOURCE,
  ProvidersExhaustedError,
} from "../../src/agent/provider-exhaustion.js";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { devConfig, T0 } from "../helpers.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  completionStream,
  drain,
  errorResponse,
  fakeProvider,
  KEY_LIMIT_403_BODY,
  MODERATION_403_BODY,
  providerRefusal,
  runtimeOf,
  turnInput,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

/** Exhaustion of the OpenAI-compatible provider. */
function exhausted(error: unknown): boolean {
  return classifyProviderFailure("openai-compatible", error) === "exhausted";
}

/** A 403 with only the given `error` object as its body. */
function forbidden(error: Record<string, unknown>): APICallError {
  return providerRefusal(403, JSON.stringify({ error }));
}

describe("the OpenAI-compatible provider's exhaustion", () => {
  it("is true for any HTTP 402, whatever its body", () => {
    expect(exhausted(providerRefusal(402, ""))).toBe(true);
    expect(exhausted(providerRefusal(402, '{"error":{"message":"Payment Required"}}'))).toBe(true);
  });

  it("is true for the recorded key-limit 403", () => {
    expect(exhausted(providerRefusal(403, KEY_LIMIT_403_BODY))).toBe(true);
  });

  it("accepts either marker on its own: the body's limit source, or the message", () => {
    expect(
      exhausted(
        forbidden({
          message: "Forbidden",
          code: 403,
          metadata: { limit_source: KEY_LIMIT_SOURCE },
        }),
      ),
    ).toBe(true);
    expect(exhausted(forbidden({ message: "Key limit exceeded (weekly limit)." }))).toBe(true);
    // No body (a proxy that dropped it): the error's own message.
    const bare = new APICallError({
      message: "key limit exceeded",
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 403,
      isRetryable: false,
    });
    expect(exhausted(bare)).toBe(true);
  });

  it("is false for a 403 that is not the key limit", () => {
    const generic = [
      providerRefusal(403, MODERATION_403_BODY),
      providerRefusal(403, ""),
      providerRefusal(403, "<html>Forbidden</html>"),
      forbidden({ message: "Forbidden", code: 403 }),
      forbidden({ message: "This model is not available in your region.", code: 403 }),
      forbidden({ message: "Key is disabled.", code: 403 }),
      forbidden({ message: "Forbidden", metadata: { limit_source: "provider_rate_limit" } }),
      forbidden({ message: "Forbidden", metadata: { scope: "key_limit" } }),
      // The words elsewhere in the message do not count: the message must start with them.
      forbidden({ message: "Forbidden. Note: a key limit exceeded error looks different." }),
    ];
    for (const error of generic) expect(exhausted(error)).toBe(false);
  });

  it("is false for the key-limit body on another status", () => {
    for (const status of [400, 401, 429, 500]) {
      expect(exhausted(providerRefusal(status, KEY_LIMIT_403_BODY))).toBe(false);
    }
  });

  it("is false for a look-alike that is not an APICallError", () => {
    const lookalike = Object.assign(new Error("Key limit exceeded"), {
      statusCode: 403,
      responseBody: KEY_LIMIT_403_BODY,
    });
    expect(exhausted(lookalike)).toBe(false);
    expect(exhausted(null)).toBe(false);
    expect(exhausted("Key limit exceeded")).toBe(false);
  });

  it("ignores a body too long to be an error body, then reads the message", () => {
    const padded = JSON.stringify({
      error: { message: "Forbidden", metadata: { limit_source: KEY_LIMIT_SOURCE } },
      padding: "x".repeat(20_000),
    });
    expect(exhausted(providerRefusal(403, padded))).toBe(false);
  });
});

describe("isProviderExhausted: every listed provider exhausted (D3)", () => {
  it("finds the failover's ProvidersExhaustedError in a RetryError or a cause chain", () => {
    const allExhausted = new ProvidersExhaustedError({
      cause: providerRefusal(403, KEY_LIMIT_403_BODY),
    });
    const retry = new RetryError({
      message: "Failed after 3 attempts.",
      reason: "maxRetriesExceeded",
      errors: [new Error("socket hang up"), allExhausted],
    });
    expect(isProviderExhausted(allExhausted)).toBe(true);
    expect(isProviderExhausted(retry)).toBe(true);
    expect(isProviderExhausted(new Error("wrapped", { cause: allExhausted }))).toBe(true);
  });

  it("is false for one provider's refusal alone: another provider may still serve", () => {
    expect(isProviderExhausted(providerRefusal(402, ""))).toBe(false);
    expect(isProviderExhausted(providerRefusal(403, KEY_LIMIT_403_BODY))).toBe(false);
    expect(isProviderExhausted(null)).toBe(false);
  });
});

/** A stream error as `@ai-sdk/provider-utils` marks it (`createProviderStreamError`). */
function createProviderStreamError(fields: Record<string, unknown>): object {
  return Object.defineProperty({ ...fields }, Symbol.for("vercel.ai.providerStreamError"), {
    value: true,
  });
}

/** A refusal as `@ai-sdk/anthropic` builds it: the body's `error.message` as the message. */
function anthropicRefusal(statusCode: number, error: Record<string, unknown>): APICallError {
  return new APICallError({
    message: typeof error.message === "string" ? error.message : `HTTP ${statusCode}`,
    url: "https://api.anthropic.com/v1/messages",
    requestBodyValues: {},
    statusCode,
    responseBody: JSON.stringify({ type: "error", error }),
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

describe("classifyProviderFailure (D3)", () => {
  it("reads Anthropic's credits and spend limits as exhaustion", () => {
    const cases = [
      anthropicRefusal(402, { type: "billing_error", message: "Payment required." }),
      anthropicRefusal(400, {
        type: "invalid_request_error",
        message:
          "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
      }),
      anthropicRefusal(400, {
        type: "invalid_request_error",
        message: "You have reached your specified workspace API usage limits.",
      }),
      anthropicRefusal(429, {
        type: "rate_limit_error",
        message: "Spend limit reached.",
        details: { error_code: "enforced_spend_limit_reached" },
      }),
      anthropicRefusal(429, {
        type: "rate_limit_error",
        message: "Spend limit reached.",
        details: { error_code: "contract_spend_limit_reached" },
      }),
    ];
    for (const error of cases) {
      expect(classifyProviderFailure("anthropic", error)).toBe("exhausted");
    }
    // OpenRouter's key-limit 403 is not an Anthropic signal, and the reverse.
    expect(classifyProviderFailure("anthropic", providerRefusal(403, KEY_LIMIT_403_BODY))).toBe(
      "down",
    );
    expect(classifyProviderFailure("openai-compatible", cases[1])).toBe("request");
  });

  it("reads a stream error's status and data, as the AI SDK normalises it", () => {
    const streamError = createProviderStreamError({
      message: "Overloaded",
      type: "overloaded_error",
      statusCode: 529,
      data: { type: "overloaded_error", message: "Overloaded" },
    });
    expect(classifyProviderFailure("anthropic", streamError)).toBe("down");
    const billing = createProviderStreamError({
      message: "Your credit balance is too low to access the Anthropic API.",
      type: "invalid_request_error",
      statusCode: 400,
      data: { type: "invalid_request_error", message: "Your credit balance is too low." },
    });
    expect(classifyProviderFailure("anthropic", billing)).toBe("exhausted");
  });

  it("counts a provider down on 401, 403, 404, 408, 429, 5xx, 529 and a network error", () => {
    for (const status of [401, 403, 404, 408, 429, 500, 503, 529]) {
      expect(classifyProviderFailure("anthropic", anthropicRefusal(status, {}))).toBe("down");
      expect(classifyProviderFailure("openai-compatible", providerRefusal(status, ""))).toBe(
        "down",
      );
    }
    const network = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    expect(classifyProviderFailure("anthropic", network)).toBe("down");
  });

  it("counts any other 400, 413 or 422 as a fault of the request", () => {
    for (const status of [400, 413, 422]) {
      const error = anthropicRefusal(status, { type: "invalid_request_error", message: "bad" });
      expect(classifyProviderFailure("anthropic", error)).toBe("request");
      expect(classifyProviderFailure("openai-compatible", providerRefusal(status, ""))).toBe(
        "request",
      );
    }
  });

  it("logs the status, the type and the code, never the message or the body", () => {
    const error = anthropicRefusal(429, {
      type: "rate_limit_error",
      message: "secret-looking message",
      details: { error_code: "enforced_spend_limit_reached" },
    });
    expect(failureFields(error)).toEqual({
      status: 429,
      errorType: "rate_limit_error",
      errorCode: "enforced_spend_limit_reached",
    });
    expect(JSON.stringify(failureFields(error))).not.toContain("secret-looking");
  });
});

describe("a chat turn through the real provider against a refusing endpoint", () => {
  async function turnAgainst(status: number, body: string) {
    const provider = fakeProvider(() => errorResponse(status, body));
    const mirror = new BudgetMirror({ clock: () => T0, budgetUsd: 2 });
    const exhausted = vi.fn(() => mirror.setProviderExhausted());
    const model = createAgentModel(devConfig(), { fetch: provider.fetch });
    const runtime = await runtimeOf(model, {}, { onProviderExhausted: exhausted });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    return { result, exhausted, mirror, requests: provider.requests };
  }

  it("a key-limit 403 sets the flag after one request, like a 402", async () => {
    for (const [status, body] of [
      [403, KEY_LIMIT_403_BODY],
      [402, '{"error":{"message":"Insufficient credits","code":402}}'],
    ] as const) {
      const { result, exhausted, mirror, requests } = await turnAgainst(status, body);
      expect(requests).toHaveLength(1);
      expect(exhausted).toHaveBeenCalledTimes(1);
      expect(mirror.current()).toBe("exhausted");
      expect(mirror.providerRefusal()).not.toBeNull();
      expect(result).toMatchObject({ finish: "error", error: { kind: "provider_exhausted" } });
    }
  });

  it("a moderation 403 is a provider error and leaves the budget ok", async () => {
    const { result, exhausted, mirror, requests } = await turnAgainst(403, MODERATION_403_BODY);
    expect(requests).toHaveLength(1);
    expect(exhausted).not.toHaveBeenCalled();
    expect(mirror.current()).toBe("ok");
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider" } });
  });
});

describe("a stream of the real provider that opens with a retryable error", () => {
  // The AI SDK's `maxRetries` would repeat the step by itself, on top of the loop's own retry of a
  // failed stream: a turn repeats it once, whatever `ASKFOLIO_LLM_MAX_RETRIES` above 0 (docs/05 §2.4).
  // `retry-after-ms` keeps the AI SDK's wait before the retry (2 s without it) out of the test.
  const overloaded = () =>
    new Response(`data: ${JSON.stringify({ error: { message: "Overloaded", code: 502 } })}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream", "retry-after-ms": "1" },
    });

  async function turnOf(respond: (request: number) => Response | string) {
    let request = 0;
    const provider = fakeProvider(() => {
      request += 1;
      return respond(request);
    });
    const env = { ASKFOLIO_LLM_MAX_RETRIES: "2" };
    const model = createAgentModel(devConfig(env), { fetch: provider.fetch });
    const runtime = await runtimeOf(model, env);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    return { result, requests: provider.requests };
  }

  it("is retried once, then ends the turn", async () => {
    const { result, requests } = await turnOf(overloaded);
    expect(requests).toHaveLength(2);
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider" } });
  });

  it("answers when the retry succeeds", async () => {
    const { result, requests } = await turnOf((request) =>
      request === 1 ? overloaded() : completionStream("Recovered."),
    );
    expect(requests).toHaveLength(2);
    expect(result).toMatchObject({ finish: "ok", text: "Recovered." });
  });
});
