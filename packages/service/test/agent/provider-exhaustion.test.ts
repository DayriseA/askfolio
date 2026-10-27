// Provider exhaustion (task 27c; docs/05 §2.4, §9.3; docs/06 §4.1; S94): an HTTP 402, or an HTTP
// 403 with OpenRouter's key-limit marker, is exhaustion; any other 403 is a provider error. The
// matcher alone, then a chat turn through the real OpenAI-compatible provider against a fake
// endpoint that answers the recorded refusal (no network call).
import { APICallError, RetryError } from "ai";
import { describe, expect, it, vi } from "vitest";
import { createAgentModel } from "../../src/agent/provider.js";
import {
  isKeyLimitRefusal,
  isProviderExhausted,
  KEY_LIMIT_SOURCE,
} from "../../src/agent/provider-exhaustion.js";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { devConfig, T0 } from "../helpers.js";
import {
  drain,
  errorResponse,
  fakeProvider,
  KEY_LIMIT_403_BODY,
  MODERATION_403_BODY,
  providerRefusal,
  runtimeOf,
  turnInput,
  useAgentSnapshot,
} from "./helpers.js";

const snapshot = useAgentSnapshot();

/** A 403 with only the given `error` object as its body. */
function forbidden(error: Record<string, unknown>): APICallError {
  return providerRefusal(403, JSON.stringify({ error }));
}

describe("isProviderExhausted", () => {
  it("is true for any HTTP 402, whatever its body", () => {
    expect(isProviderExhausted(providerRefusal(402, ""))).toBe(true);
    expect(
      isProviderExhausted(providerRefusal(402, '{"error":{"message":"Payment Required"}}')),
    ).toBe(true);
  });

  it("is true for the recorded key-limit 403", () => {
    const error = providerRefusal(403, KEY_LIMIT_403_BODY);
    expect(isKeyLimitRefusal(error)).toBe(true);
    expect(isProviderExhausted(error)).toBe(true);
  });

  it("accepts either marker on its own: the body's limit source, or the message", () => {
    expect(
      isProviderExhausted(
        forbidden({
          message: "Forbidden",
          code: 403,
          metadata: { limit_source: KEY_LIMIT_SOURCE },
        }),
      ),
    ).toBe(true);
    expect(isProviderExhausted(forbidden({ message: "Key limit exceeded (weekly limit)." }))).toBe(
      true,
    );
    // No body (a proxy that dropped it): the error's own message.
    const bare = new APICallError({
      message: "key limit exceeded",
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 403,
      isRetryable: false,
    });
    expect(isProviderExhausted(bare)).toBe(true);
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
    for (const error of generic) expect(isProviderExhausted(error)).toBe(false);
  });

  it("is false for the key-limit body on another status", () => {
    for (const status of [400, 401, 429, 500]) {
      expect(isProviderExhausted(providerRefusal(status, KEY_LIMIT_403_BODY))).toBe(false);
    }
  });

  it("is false for a look-alike that is not an APICallError", () => {
    const lookalike = Object.assign(new Error("Key limit exceeded"), {
      statusCode: 403,
      responseBody: KEY_LIMIT_403_BODY,
    });
    expect(isProviderExhausted(lookalike)).toBe(false);
    expect(isProviderExhausted(null)).toBe(false);
    expect(isProviderExhausted("Key limit exceeded")).toBe(false);
  });

  it("ignores a body too long to be an error body, then reads the message", () => {
    const padded = JSON.stringify({
      error: { message: "Forbidden", metadata: { limit_source: KEY_LIMIT_SOURCE } },
      padding: "x".repeat(20_000),
    });
    expect(isProviderExhausted(providerRefusal(403, padded))).toBe(false);
  });

  it("finds a refusal in a RetryError or a cause chain", () => {
    const keyLimit = providerRefusal(403, KEY_LIMIT_403_BODY);
    const retry = new RetryError({
      message: "Failed after 3 attempts.",
      reason: "maxRetriesExceeded",
      errors: [new Error("socket hang up"), keyLimit],
    });
    expect(isProviderExhausted(retry)).toBe(true);
    expect(isProviderExhausted(new Error("wrapped", { cause: keyLimit }))).toBe(true);
    const generic = providerRefusal(403, MODERATION_403_BODY);
    expect(isProviderExhausted(new Error("wrapped", { cause: generic }))).toBe(false);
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
