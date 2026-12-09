// The Anthropic provider (D34; docs/05 §1.4, §2.1, §9.1; task 68 acceptance criteria 1, 5, 7): the
// request the real `@ai-sdk/anthropic` instance sends to a fake endpoint (two breakpoints, the
// automatic caching, adaptive thinking with its text omitted, the configured effort or none, no
// sampling parameter, the three tools), the cost of a call by Anthropic's rule, and the default
// configuration's request to the OpenAI-compatible provider, unchanged. No network call.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { callPricingOf, callRecordFromUsage } from "../../src/agent/cost.js";
import type { LanguageModelV4CallOptions } from "../../src/agent/failover.js";
import { instructionsText } from "../../src/agent/prompts.js";
import { createAgentModel, prepareOpenAICompatible } from "../../src/agent/provider.js";
import { buildProviderOptions } from "../../src/agent/provider-options.js";
import { computeConfiguredCost } from "../../src/state/cost.js";
import { devConfig } from "../helpers.js";
import {
  type CapturedRequest,
  completionStream,
  drain,
  fakeProvider,
  runtimeOf,
  testSystemPrompt,
  turnInput,
  useAgentSnapshot,
} from "./helpers.js";

const snapshot = useAgentSnapshot();

const ANTHROPIC_ONLY = {
  ASKFOLIO_LLM_PROVIDERS: "anthropic",
  ASKFOLIO_ANTHROPIC_API_KEY: "test-anthropic-key-0123456789",
  ASKFOLIO_LLM_API_KEY: undefined,
};

/** One streamed Messages API answer: `text`, then the stop reason and the usage. */
function messagesStream(text: string, usage = { input_tokens: 10, output_tokens: 5 }): string {
  const events: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_fixture",
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { ...usage, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ],
    [
      "content_block_delta",
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: usage.output_tokens },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

async function anthropicTurn(env: Record<string, string | undefined>) {
  const provider = fakeProvider(() => messagesStream("Hi."));
  const config = devConfig({ ...ANTHROPIC_ONLY, ...env });
  const model = createAgentModel(config, { fetch: provider.fetch });
  const runtime = await runtimeOf(model, { ...ANTHROPIC_ONLY, ...env });
  const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "project:demo-public")));
  return { request: provider.requests[0] as CapturedRequest, result, config };
}

describe("the request Anthropic receives (criterion 7)", () => {
  it("carries the two breakpoints, the automatic caching, adaptive thinking with omitted display and no sampling parameter", async () => {
    const { request, result } = await anthropicTurn({});
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.headers.get("x-api-key")).toBe("test-anthropic-key-0123456789");
    expect(request.headers.get("authorization")).toBeNull();
    const body = request.body;
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.max_tokens).toBe(8192);
    expect(body.stream).toBe(true);
    const segment1 = (await testSystemPrompt()).text;
    expect(body.system).toHaveLength(2);
    expect(body.system[0]).toEqual({
      type: "text",
      text: segment1,
      cache_control: { type: "ephemeral" },
    });
    expect(body.system[1].text.startsWith('<scope kind="project" id="demo-public">')).toBe(true);
    expect(body.system[1].cache_control).toEqual({ type: "ephemeral" });
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.thinking).toEqual({ type: "adaptive", display: "omitted" });
    expect(body).not.toHaveProperty("output_config");
    for (const field of ["temperature", "top_p", "top_k"]) expect(body).not.toHaveProperty(field);
    expect(body.tool_choice).toEqual({ type: "auto" });
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_files",
      "search_files",
      "read_file",
    ]);
    // The messages: the visitor's message only, no session id or OpenRouter field anywhere.
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "What does the owner do?" }] },
    ]);
    expect(request.rawBody).not.toContain("session_id");
    expect(request.rawBody).not.toContain("data_collection");
    expect(result).toMatchObject({ finish: "ok", text: "Hi." });
  });

  it("sends the configured effort, and the configured base URL and model", async () => {
    const { request } = await anthropicTurn({
      ASKFOLIO_ANTHROPIC_EFFORT: "high",
      ASKFOLIO_ANTHROPIC_BASE_URL: "https://anthropic.example/v1",
      ASKFOLIO_ANTHROPIC_MODEL: "claude-fixture",
    });
    expect(request.url).toBe("https://anthropic.example/v1/messages");
    expect(request.body.model).toBe("claude-fixture");
    expect(request.body.output_config).toEqual({ effort: "high" });
  });

  it("records the call by Anthropic's rule, under the model that served", async () => {
    const { result, config } = await anthropicTurn({});
    expect(result.calls).toEqual([
      expect.objectContaining({
        model: "claude-haiku-5-5",
        inputTokens: 10,
        outputTokens: 5,
        costSource: "configured",
        costUsd:
          (10 * config.anthropicPriceInputPerMtok + 5 * config.anthropicPriceOutputPerMtok) / 1e6,
      }),
    ]);
  });
});

describe("the cost of an Anthropic call (criterion 5)", () => {
  const pricing = callPricingOf(
    devConfig({
      ...ANTHROPIC_ONLY,
      ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
      ASKFOLIO_LLM_API_KEY: "k",
      ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT: "0.15",
    }),
  );
  const served = { askfolioServedBy: { provider: "anthropic" } };
  const usage = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
    inputTokens: input,
    inputTokenDetails: {
      noCacheTokens: input - cacheRead - cacheWrite,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    },
    outputTokens: output,
    outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
    totalTokens: input + output,
  });

  it("is computed from the usage at Haiku 5.5's list prices up to the threshold", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: usage(100_000, 60_000, 30_000, 2000),
      providerMetadata: served,
      pricing,
    });
    // 10 000 uncached × 0.10 + 60 000 × 0.01 + 30 000 × 0.125 + 2 000 × 0.50, per million.
    expect(record.costUsd).toBeCloseTo((1000 + 600 + 3750 + 1000) / 1e6, 12);
    expect(record).toMatchObject({
      model: "claude-haiku-5-5",
      costSource: "configured",
      budgetWeight: 0.15,
    });
  });

  it("is five times dearer when the prompt, cache reads and writes included, exceeds 100 000 tokens", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: usage(100_001, 60_000, 30_000, 2000),
      providerMetadata: served,
      pricing,
    });
    const base = computeConfiguredCost(
      {
        inputTokens: 100_001,
        cacheReadTokens: 60_000,
        cacheWriteTokens: 30_000,
        outputTokens: 2000,
      },
      pricing.byProvider.anthropic?.prices as never,
    );
    expect(record.costUsd).toBeCloseTo(base * 5, 12);
  });

  it("ignores a cost under the OpenAI-compatible provider's key: Anthropic reports none", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: usage(1000, 0, 0, 10),
      providerMetadata: { ...served, askfolio: { costUsd: 0 } },
      pricing,
    });
    expect(record.costSource).toBe("configured");
    expect(record.costUsd).toBeGreaterThan(0);
  });

  it("prices a call whose provider is unknown against the visitor: the dearest prices, weight 1", () => {
    expect(pricing.unknown).toMatchObject({ budgetWeight: 1, longPrompt: true });
    expect(pricing.unknown.prices.outputPerMtok).toBe(5);
  });
});

describe("the default configuration (criterion 1)", () => {
  it("sends the OpenAI-compatible provider the request it sent before D34, byte for byte", async () => {
    const config = devConfig({ ASKFOLIO_LLM_BASE_URL: "https://openrouter.ai/api/v1" });
    const runtime = await runtimeOf(new MockLanguageModelV4(), {
      ASKFOLIO_LLM_BASE_URL: "https://openrouter.ai/api/v1",
    });
    const request = runtime.buildRequest({
      version: snapshot(),
      scope: "all",
      history: [],
      message: "Hi",
    });
    const providerOptions = buildProviderOptions(config, "c_fixture");
    expect(Object.keys(providerOptions)).toEqual(["askfolio"]);

    // What the AI SDK hands a model for the same call: before D34 the instructions were one string.
    const recorded = async (instructions: string | typeof request.instructions) => {
      let options: LanguageModelV4CallOptions | undefined;
      const recorder = new MockLanguageModelV4({
        doStream: async (given) => {
          options = given;
          throw new Error("recorded");
        },
      });
      const stream = streamText({
        model: recorder,
        instructions: typeof instructions === "string" ? instructions : [...instructions],
        messages: [...request.messages],
        maxOutputTokens: config.maxOutputTokens,
        providerOptions,
        maxRetries: 0,
        onError: () => undefined,
      });
      for await (const _ of stream.fullStream) {
        // drained
      }
      return options as LanguageModelV4CallOptions;
    };
    const before = await recorded(instructionsText(request.instructions));
    const now = prepareOpenAICompatible(await recorded(request.instructions));

    const bodyOf = async (options: LanguageModelV4CallOptions) => {
      const provider = fakeProvider(() => completionStream("Hi."));
      const model = createOpenAICompatible({
        name: "askfolio",
        baseURL: config.llmBaseUrl,
        apiKey: "k",
        includeUsage: true,
        fetch: provider.fetch,
      })(config.llmModel);
      const { stream } = await model.doStream({ ...options, abortSignal: undefined });
      await stream.pipeTo(new WritableStream());
      return provider.requests[0]?.rawBody;
    };
    const expected = await bodyOf(before);
    expect(expected).toContain('"role":"system"');
    expect(await bodyOf(now)).toBe(expected);
  });
});
