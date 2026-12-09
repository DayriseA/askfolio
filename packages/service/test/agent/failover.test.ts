// The failover model (D34; docs/05 §2.4, §2.6, §9.3; task 68 acceptance criteria 2, 3, 4, 6): every
// model call goes to the first provider of the order that can serve it, and to the next one when
// the first fails before its first content part; never after it, never after an abort. Exhausted
// providers are skipped until 00:00 UTC, providers that are down are tried last, and
// `budget_exhausted` only when every listed provider is exhausted. Mock models only.
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { LanguageModelV4CallOptions } from "../../src/agent/failover.js";
import { instructionsText } from "../../src/agent/prompts.js";
import {
  createAgentModel,
  prepareAnthropic,
  prepareOpenAICompatible,
} from "../../src/agent/provider.js";
import { ProviderHealth } from "../../src/agent/provider-exhaustion.js";
import { runPhaseCall } from "../../src/job-offer/phases.js";
import { runRewrite } from "../../src/validation/rewrite.js";
import { devConfig, T0 } from "../helpers.js";
import { viewOf } from "../tools/helpers.js";
import {
  drain,
  runtimeOf,
  type StepScript,
  scriptedModel,
  turnInput,
  useAgentSnapshot,
} from "./helpers.js";

const snapshot = useAgentSnapshot();

const ANTHROPIC_FIRST = {
  ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
  ASKFOLIO_ANTHROPIC_API_KEY: "test-anthropic-key-0123456789",
};
const OPENAI_FIRST = { ...ANTHROPIC_FIRST, ASKFOLIO_LLM_PROVIDERS: "openai-compatible,anthropic" };

const READ_PROFILE = { toolName: "read_file", input: { path: "profile/PROFILE.md" } };

function refusal(statusCode: number, body = ""): APICallError {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: "https://provider.example/v1",
    requestBodyValues: {},
    statusCode,
    responseBody: body,
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

const unusedFetch: typeof globalThis.fetch = async () => {
  throw new Error("a mock provider made an HTTP request");
};

/** Two scripted providers behind the failover model, with a settable clock and a log spy. */
async function twoProviders(
  env: Record<string, string>,
  steps: { anthropic: readonly StepScript[]; openai: readonly StepScript[] },
  options: { firstPartTimeoutMs?: number } = {},
) {
  const anthropic = scriptedModel(steps.anthropic);
  const openai = scriptedModel(steps.openai);
  let now = T0;
  const clock = () => now;
  const logger = { warn: vi.fn(), error: vi.fn() };
  const config = devConfig(env);
  const health = new ProviderHealth(config.llmProviders, clock);
  const model = createAgentModel(config, {
    fetch: unusedFetch,
    models: { anthropic: anthropic.model, "openai-compatible": openai.model },
    health,
    logger,
    ...(options.firstPartTimeoutMs === undefined
      ? {}
      : { firstPartTimeoutMs: options.firstPartTimeoutMs }),
  });
  const exhausted = vi.fn();
  const runtime = await runtimeOf(model, env, { onProviderExhausted: exhausted });
  const turn = async (abortSignal?: AbortSignal) =>
    drain(
      runtime.runTurn({
        ...turnInput(snapshot(), "profile"),
        ...(abortSignal === undefined ? {} : { abortSignal }),
      }),
    );
  return {
    anthropic,
    openai,
    config,
    logger,
    exhausted,
    health,
    turn,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("a call that fails before its first content part goes to the next provider", () => {
  it.each([
    ["an HTTP error", { throws: refusal(503) }],
    ["an error that opens the stream", { error: refusal(529) }],
  ] as const)(
    "anthropic first: %s, then the OpenAI-compatible provider serves",
    async (_, failure) => {
      const t = await twoProviders(ANTHROPIC_FIRST, {
        anthropic: [failure],
        openai: [{ text: "Served by the fallback." }],
      });
      const { result } = await t.turn();
      expect(result).toMatchObject({ finish: "ok", text: "Served by the fallback." });
      expect(t.anthropic.calls).toHaveLength(1);
      expect(t.openai.calls).toHaveLength(1);
      // The ledger names the model that served, priced by its provider's rule.
      expect(result.calls.map((call) => call.model)).toEqual([t.config.llmModel]);
      expect(t.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "llm_provider_failed",
          provider: "anthropic",
          failover: true,
        }),
        expect.any(String),
      );
      expect(t.exhausted).not.toHaveBeenCalled();
    },
  );

  it("the other order: the OpenAI-compatible provider fails, Anthropic serves", async () => {
    const t = await twoProviders(OPENAI_FIRST, {
      anthropic: [{ text: "Served by Anthropic." }],
      openai: [{ throws: refusal(500) }],
    });
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "ok", text: "Served by Anthropic." });
    expect(result.calls.map((call) => call.model)).toEqual(["claude-haiku-5-5"]);
    // The Anthropic call is priced by the configured Anthropic prices (no provider cost).
    expect(result.calls[0]).toMatchObject({ costSource: "configured", budgetWeight: 1 });
  });

  it("a provider that produces no content part in time is left for the next one", async () => {
    const t = await twoProviders(
      ANTHROPIC_FIRST,
      { anthropic: [{ text: "Too late.", delayMs: 200 }], openai: [{ text: "On time." }] },
      { firstPartTimeoutMs: 50 },
    );
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "ok", text: "On time." });
    expect(t.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "anthropic",
        failure: "down",
        errorType: "FirstPartTimeoutError",
      }),
      expect.any(String),
    );
  });

  it("a stream closed before any content part or finish is not an answer: the next provider serves", async () => {
    const empty = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [{ type: "stream-start" as const, warnings: [] }],
        }),
      }),
    });
    const openai = scriptedModel([{ text: "Served by the fallback." }]);
    const logger = { warn: vi.fn(), error: vi.fn() };
    const config = devConfig(ANTHROPIC_FIRST);
    const health = new ProviderHealth(config.llmProviders, () => T0);
    const model = createAgentModel(config, {
      fetch: unusedFetch,
      models: { anthropic: empty, "openai-compatible": openai.model },
      health,
      logger,
    });
    const runtime = await runtimeOf(model, ANTHROPIC_FIRST);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result).toMatchObject({ finish: "ok", text: "Served by the fallback." });
    expect(openai.calls).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "anthropic",
        failure: "down",
        errorType: "StreamEndedEarlyError",
      }),
      expect.any(String),
    );
    // The provider is down, not cleared by a success: the next call tries it last.
    expect(health.order()).toEqual(["openai-compatible", "anthropic"]);
  });

  it("each provider is tried once: two providers do not multiply the attempts of a failing call", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ throws: refusal(503) }],
      openai: [{ throws: refusal(503) }],
    });
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider" } });
    expect(t.anthropic.calls).toHaveLength(1);
    expect(t.openai.calls).toHaveLength(1);
  });
});

describe("no failover after the first content part, nor after an abort (criterion 3)", () => {
  it("an error after the first content part follows the present path", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ text: "Partial answer", error: refusal(529) }],
      openai: [{ text: "Never asked." }],
    });
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider" } });
    expect(result.text).toContain("Partial answer");
    expect(t.openai.calls).toHaveLength(0);
  });

  it("the visitor's abort never causes a call to another provider", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ text: "Slow answer.", delayMs: 100 }],
      openai: [{ text: "Never asked." }],
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const { result } = await t.turn(controller.signal);
    expect(result.finish).toBe("client_abort");
    expect(t.openai.calls).toHaveLength(0);
  });

  it("a refusal by the model (content-filter) is an answer, not a failure", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ text: "I can't help with that.", finishReason: "content-filter" as "stop" }],
      openai: [{ text: "Never asked." }],
    });
    await t.turn();
    expect(t.openai.calls).toHaveLength(0);
  });
});

describe("what the service remembers of a failure (criterion 4)", () => {
  it("skips an exhausted provider until 00:00 UTC, without the service-wide flag", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ throws: refusal(402) }, { text: "Credits back." }],
      openai: [{ text: "Fallback." }],
    });
    await t.turn();
    await t.turn();
    expect(t.anthropic.calls).toHaveLength(1);
    expect(t.openai.calls).toHaveLength(2);
    expect(t.exhausted).not.toHaveBeenCalled();
    t.advance(24 * 3_600_000);
    const { result } = await t.turn();
    expect(result.text).toBe("Credits back.");
    expect(t.anthropic.calls).toHaveLength(2);
  });

  it("reports budget_exhausted only when every listed provider is exhausted", async () => {
    const credits = JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "Your credit balance is too low to access the Anthropic API.",
      },
    });
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ throws: refusal(400, credits) }],
      openai: [{ throws: refusal(402) }],
    });
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider_exhausted" } });
    expect(t.exhausted).toHaveBeenCalledTimes(1);
    // The next call reaches no provider at all.
    await t.turn();
    expect(t.anthropic.calls).toHaveLength(1);
    expect(t.openai.calls).toHaveLength(1);
  });

  it("tries a provider that is down after the others until its cooldown ends", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [{ throws: refusal(503) }, { text: "Anthropic again." }],
      openai: [{ text: "Fallback." }],
    });
    await t.turn();
    expect(t.health.order()).toEqual(["openai-compatible", "anthropic"]);
    await t.turn();
    expect(t.anthropic.calls).toHaveLength(1);
    t.advance(60_001);
    const { result } = await t.turn();
    expect(result.text).toBe("Anthropic again.");
  });

  it("keeps a provider first after a fault of the request, and logs it as an error", async () => {
    const t = await twoProviders(ANTHROPIC_FIRST, {
      anthropic: [
        { throws: refusal(400, '{"type":"error","error":{"type":"invalid_request_error"}}') },
      ],
      openai: [{ text: "Fallback." }],
    });
    await t.turn();
    expect(t.health.order()).toEqual(["anthropic", "openai-compatible"]);
    expect(t.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "anthropic", failure: "request", status: 400 }),
      expect.any(String),
    );
  });
});

describe("a turn whose steps are served by two providers (criterion 6)", () => {
  it.each([
    ["anthropic, then the OpenAI-compatible provider", ANTHROPIC_FIRST],
    ["the OpenAI-compatible provider, then anthropic", OPENAI_FIRST],
  ] as const)("completes: %s", async (_, env) => {
    const anthropicFirst = env === ANTHROPIC_FIRST;
    const failing: readonly StepScript[] = [
      { toolCalls: [READ_PROFILE] },
      { throws: refusal(503) },
    ];
    const serving: readonly StepScript[] = [{ text: "Answer from the second provider." }];
    const t = await twoProviders(env, {
      anthropic: anthropicFirst ? failing : serving,
      openai: anthropicFirst ? serving : failing,
    });
    const { result } = await t.turn();
    expect(result).toMatchObject({ finish: "ok", text: "Answer from the second provider." });
    const models = result.calls.map((call) => call.model);
    expect(models).toEqual(
      anthropicFirst
        ? ["claude-haiku-5-5", t.config.llmModel]
        : [t.config.llmModel, "claude-haiku-5-5"],
    );
    // The second provider received the first one's tool call and its result, in its own shape.
    const second = (anthropicFirst ? t.openai : t.anthropic).calls[0];
    const roles = second?.prompt.map((message) => message.role);
    expect(roles).toContain("tool");
    if (anthropicFirst) expect(roles?.filter((role) => role === "system")).toHaveLength(1);
    else expect(roles?.filter((role) => role === "system")).toHaveLength(2);
  });
});

describe("the call each provider receives", () => {
  const base: LanguageModelV4CallOptions = {
    prompt: [
      {
        role: "system",
        content: "S1",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
      {
        role: "system",
        content: "<scope>",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
      { role: "user", content: [{ type: "text", text: "Hi" }] },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "", providerOptions: { anthropic: { signature: "sig" } } },
          { type: "reasoning", text: "Other provider's reasoning." },
          {
            type: "tool-call",
            toolCallId: "functions.read_file:0",
            toolName: "read_file",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "functions.read_file:0",
            toolName: "read_file",
            output: { type: "text", value: "x" },
          },
        ],
      },
    ],
    providerOptions: { askfolio: { session_id: "k" }, anthropic: { effort: "high" } },
  };

  it("the OpenAI-compatible provider: one system string, its own options, no Anthropic reasoning", () => {
    const call = prepareOpenAICompatible(base);
    expect(call.prompt[0]).toEqual({ role: "system", content: "S1\n\n<scope>" });
    expect(call.providerOptions).toEqual({ askfolio: { session_id: "k" } });
    const assistant = call.prompt.find((message) => message.role === "assistant");
    expect(JSON.stringify(assistant)).not.toContain("sig");
    expect(JSON.stringify(assistant)).toContain("Other provider's reasoning.");
    expect(JSON.stringify(call.prompt)).toContain("functions.read_file:0");
  });

  it("anthropic: the system blocks with their breakpoints, its own options, its reasoning only, valid tool ids", () => {
    const call = prepareAnthropic(base);
    expect(call.prompt.slice(0, 2)).toEqual(base.prompt.slice(0, 2));
    expect(call.providerOptions).toEqual({ anthropic: { effort: "high" } });
    const text = JSON.stringify(call.prompt);
    expect(text).toContain("sig");
    expect(text).not.toContain("Other provider's reasoning.");
    expect(text).not.toContain("functions.read_file:0");
    expect(text.match(/functions_read_file_0/g)).toHaveLength(2);
  });

  it("anthropic: no thinking of an earlier turn, which a replay under a new note would make invalid", () => {
    // Job-offer phase C and the rewrite replay the loop's messages after a new user note: the
    // live check of 2026-12-09 met `Invalid signature in thinking block … bound to a different
    // conversation` there. Thinking before the last user message is dropped for Anthropic only.
    const replayed: LanguageModelV4CallOptions = {
      ...base,
      prompt: [
        ...base.prompt,
        { role: "user", content: [{ type: "text", text: "[Runtime] note" }] },
      ],
    };
    expect(JSON.stringify(prepareAnthropic(replayed).prompt)).not.toContain("sig");
    expect(JSON.stringify(prepareOpenAICompatible(replayed).prompt)).toContain(
      "Other provider's reasoning.",
    );
  });

  it("instructions joined for the OpenAI-compatible provider are byte for byte segment 1, a blank line, the scope block", async () => {
    const runtime = await runtimeOf(scriptedModel([{ text: "x" }]).model);
    const request = runtime.buildRequest({
      version: snapshot(),
      scope: "profile",
      history: [],
      message: "Hi",
    });
    const call = prepareOpenAICompatible({ prompt: [...request.instructions] });
    expect(call.prompt).toEqual([
      { role: "system", content: instructionsText(request.instructions) },
    ]);
  });
});

describe("the single calls: the rewrite and job-offer phases A and C (criterion 2)", () => {
  function generating(answer: { throws: unknown } | { text: string }) {
    const calls: LanguageModelV4CallOptions[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        calls.push(options);
        if ("throws" in answer) throw answer.throws;
        return {
          content: [{ type: "text", text: answer.text }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 50, text: 50, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    return { model, calls };
  }

  function failoverOf(env: Record<string, string>, failing: "anthropic" | "openai-compatible") {
    const down = generating({ throws: refusal(503) });
    const up = generating({ text: "Served." });
    const config = devConfig(env);
    const model = createAgentModel(config, {
      fetch: unusedFetch,
      models:
        failing === "anthropic"
          ? { anthropic: down.model, "openai-compatible": up.model }
          : { anthropic: up.model, "openai-compatible": down.model },
    });
    return { config, model, down, up };
  }

  it.each([
    ["anthropic", ANTHROPIC_FIRST],
    ["openai-compatible", OPENAI_FIRST],
  ] as const)("a phase call fails over when %s fails", async (failing, env) => {
    const { config, model, down, up } = failoverOf(env, failing);
    const runtime = await runtimeOf(model, env);
    const request = runtime.buildRequest({
      version: snapshot(),
      scope: "all",
      history: [],
      message: "Hi",
    });
    const result = await runPhaseCall(
      { config, model },
      {
        view: viewOf(snapshot(), "all"),
        instructions: request.instructions,
        messages: request.messages,
        maxOutputTokens: 4000,
        totalMs: 10_000,
      },
    );
    expect(result).toMatchObject({ ok: true, text: "Served." });
    expect(result.call.model).toBe(
      failing === "anthropic" ? config.llmModel : config.anthropicModel,
    );
    expect(down.calls).toHaveLength(1);
    expect(up.calls).toHaveLength(1);
  });

  it("a rewrite fails over too", async () => {
    const { config, model, up } = failoverOf(ANTHROPIC_FIRST, "anthropic");
    const runtime = await runtimeOf(model, ANTHROPIC_FIRST);
    const request = runtime.buildRequest({
      version: snapshot(),
      scope: "profile",
      history: [],
      message: "Hi",
    });
    const result = await runRewrite(
      { config, model },
      {
        request,
        view: viewOf(snapshot(), "profile"),
        conversationId: null,
        messages: request.messages,
      },
    );
    expect(result).toMatchObject({ ok: true, text: "Served." });
    expect(up.calls).toHaveLength(1);
  });
});
