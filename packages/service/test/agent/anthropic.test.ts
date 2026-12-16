// The Anthropic provider (D3; docs/05 §1.4, §2.1, §9.1): the
// request the real `@ai-sdk/anthropic` instance sends to a fake endpoint (two breakpoints, the
// automatic caching, adaptive thinking with its text omitted, the configured effort or none, no
// sampling parameter, the three tools) and the cost of a call by Anthropic's rule. No network call.
import { SEARCH_GLOB_PATTERN } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { asSchema } from "ai";
import { describe, expect, it } from "vitest";
import { callPricingOf, callRecordFromUsage, failedCallRecord } from "../../src/agent/cost.js";
import { createAgentModel } from "../../src/agent/provider.js";
import { computeConfiguredCost } from "../../src/state/cost.js";
import { AGENT_TOOLS } from "../../src/tools/index.js";
import { devConfig } from "../helpers.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  type CapturedRequest,
  drain,
  fakeProvider,
  runtimeOf,
  testSystemPrompt,
  turnInput,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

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
          model: "claude-sonnet-5-5",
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

describe("the request Anthropic receives", () => {
  it("carries the two breakpoints, the automatic caching, adaptive thinking with omitted display, the default effort and no sampling parameter", async () => {
    const { request, result } = await anthropicTurn({});
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.headers.get("x-api-key")).toBe("test-anthropic-key-0123456789");
    expect(request.headers.get("authorization")).toBeNull();
    const body = request.body;
    expect(body.model).toBe("claude-sonnet-5-5");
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
    expect(body.output_config).toEqual({ effort: "high" });
    for (const field of ["temperature", "top_p", "top_k"]) expect(body).not.toHaveProperty(field);
    expect(body.tool_choice).toEqual({ type: "auto" });
    // The three tools, each with the input schema the shared definitions produce;
    // `eager_input_streaming` is what `@ai-sdk/anthropic` 4.0.85 adds to every tool it streams.
    const expectedTools = await Promise.all(
      Object.entries(AGENT_TOOLS).map(async ([name, tool]) => ({
        name,
        description: tool.description,
        eager_input_streaming: true,
        input_schema: await asSchema(tool.inputSchema as Parameters<typeof asSchema>[0]).jsonSchema,
      })),
    );
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_files",
      "search_files",
      "read_file",
    ]);
    expect(body.tools).toEqual(expectedTools);
    expect(body.tools[1].input_schema.properties.glob.pattern).toBe(SEARCH_GLOB_PATTERN.source);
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
      ASKFOLIO_ANTHROPIC_EFFORT: "medium",
      ASKFOLIO_ANTHROPIC_BASE_URL: "https://anthropic.example/v1",
      ASKFOLIO_ANTHROPIC_MODEL: "claude-fixture",
    });
    expect(request.url).toBe("https://anthropic.example/v1/messages");
    expect(request.body.model).toBe("claude-fixture");
    expect(request.body.output_config).toEqual({ effort: "medium" });
  });

  it("records the call by Anthropic's rule, under the model that served", async () => {
    const { result, config } = await anthropicTurn({});
    expect(result.calls).toEqual([
      expect.objectContaining({
        model: "claude-sonnet-5-5",
        inputTokens: 10,
        outputTokens: 5,
        costSource: "configured",
        costUsd:
          (10 * config.anthropicPriceInputPerMtok + 5 * config.anthropicPriceOutputPerMtok) / 1e6,
      }),
    ]);
  });
});

describe("the cost of an Anthropic call", () => {
  const pricing = callPricingOf(
    devConfig({
      ...ANTHROPIC_ONLY,
      ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
      ASKFOLIO_LLM_API_KEY: "k",
      ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT: "0.15",
      ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "5",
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

  it("is computed from the usage at Sonnet 5.5's list prices up to the threshold", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: usage(100_000, 60_000, 30_000, 2000),
      providerMetadata: served,
      pricing,
    });
    // 10 000 uncached × 2.00 + 60 000 × 0.10 + 30 000 × 2.50 + 2 000 × 10.00, per million.
    expect(record.costUsd).toBeCloseTo((20_000 + 6000 + 75_000 + 20_000) / 1e6, 12);
    expect(record).toMatchObject({
      model: "claude-sonnet-5-5",
      costSource: "configured",
      budgetWeight: 0.15,
    });
  });

  it("is dearer by the configured factor when the prompt, cache reads and writes included, exceeds 100 000 tokens", () => {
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
    expect(pricing.unknown).toMatchObject({ budgetWeight: 1, longPromptFactor: 5 });
    expect(pricing.unknown.prices.outputPerMtok).toBe(10);
  });
});

describe("the long-prompt factor of an Anthropic model (D3)", () => {
  const served = { askfolioServedBy: { provider: "anthropic" } };
  const SONNET = {
    ...ANTHROPIC_ONLY,
    ASKFOLIO_ANTHROPIC_MODEL: "claude-sonnet-5-5",
    ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK: "2",
    ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK: "0.1",
    ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK: "2.5",
    ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: "10",
  };
  // A prompt of `input` tokens: 30 000 uncached, 20 000 written to the cache, the rest read from it.
  const tokens = (input: number) => ({
    inputTokens: input,
    cacheReadTokens: input - 50_000,
    cacheWriteTokens: 20_000,
    outputTokens: 3000,
  });
  const usage = (input: number) => {
    const t = tokens(input);
    return {
      inputTokens: t.inputTokens,
      inputTokenDetails: {
        noCacheTokens: t.inputTokens - t.cacheReadTokens - t.cacheWriteTokens,
        cacheReadTokens: t.cacheReadTokens,
        cacheWriteTokens: t.cacheWriteTokens,
      },
      outputTokens: t.outputTokens,
      outputTokenDetails: { textTokens: t.outputTokens, reasoningTokens: 0 },
      totalTokens: t.inputTokens + t.outputTokens,
    };
  };
  const record = (env: Record<string, string | undefined>, input: number) => {
    const pricing = callPricingOf(devConfig(env));
    const call = callRecordFromUsage({
      step: 1,
      usage: usage(input),
      providerMetadata: served,
      pricing,
    });
    const listPrice = computeConfiguredCost(
      tokens(input),
      pricing.byProvider.anthropic?.prices as never,
    );
    return { call, listPrice };
  };

  it("at 1, records a call of 150 000 prompt tokens at the configured prices, once", () => {
    const { call, listPrice } = record(
      { ...SONNET, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "1" },
      150_000,
    );
    // 30 000 uncached × 2 + 100 000 × 0.10 + 20 000 × 2.50 + 3 000 × 10, per million.
    expect(listPrice).toBeCloseTo((60_000 + 10_000 + 50_000 + 30_000) / 1e6, 12);
    expect(call.costUsd).toBeCloseTo(listPrice, 12);
    expect(call).toMatchObject({ model: "claude-sonnet-5-5", costSource: "configured" });
  });

  it("unset with its prices set, records the same call at the configured prices, once (D3)", () => {
    const { call, listPrice } = record(SONNET, 150_000);
    expect(call.costUsd).toBeCloseTo(listPrice, 12);
    expect(call).toMatchObject({ model: "claude-sonnet-5-5", costSource: "configured" });
  });

  it("with the default model and nothing set, records it at the default prices, once", () => {
    const { call, listPrice } = record(ANTHROPIC_ONLY, 150_000);
    expect(call.model).toBe("claude-sonnet-5-5");
    expect(call.costUsd).toBeCloseTo(listPrice, 12);
  });

  it("follows a factor set between the two", () => {
    const { call, listPrice } = record(
      { ...SONNET, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "2.5" },
      150_000,
    );
    expect(call.costUsd).toBeCloseTo(listPrice * 2.5, 12);
  });

  it("changes nothing at or under the threshold", () => {
    for (const factor of ["1", "5", "10"]) {
      for (const input of [80_000, 100_000]) {
        const { call, listPrice } = record(
          { ...SONNET, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: factor },
          input,
        );
        expect(listPrice).toBeGreaterThan(0);
        expect(call.costUsd).toBeCloseTo(listPrice, 12);
      }
    }
  });

  it("prices a call whose provider is unknown with the configured factor when Anthropic is listed", () => {
    // In either order: the factor is Anthropic's, wherever Anthropic is listed; unset, 1.
    for (const [model, order, factor, expected] of [
      [ANTHROPIC_ONLY, "anthropic,openai-compatible", undefined, 1],
      [SONNET, "anthropic,openai-compatible", undefined, 1],
      [SONNET, "anthropic,openai-compatible", "1", 1],
      [SONNET, "anthropic,openai-compatible", "3", 3],
      [SONNET, "openai-compatible,anthropic", "3", 3],
    ] as const) {
      const both = { ...model, ASKFOLIO_LLM_PROVIDERS: order, ASKFOLIO_LLM_API_KEY: "k" };
      const env =
        factor === undefined
          ? both
          : { ...both, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: factor };
      const pricing = callPricingOf(devConfig(env));
      expect(pricing.unknown.longPromptFactor).toBe(expected);
      const failed = failedCallRecord({ step: 1, requestChars: 3 * 150_000, pricing });
      expect(failed.inputTokens).toBe(150_000);
      expect(failed.costUsd).toBeCloseTo(
        computeConfiguredCost(
          { inputTokens: 150_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
          pricing.unknown.prices,
        ) * expected,
        12,
      );
    }
  });

  it("never applies to the OpenAI-compatible provider, whatever the factor", () => {
    const pricing = callPricingOf(
      devConfig({
        ...SONNET,
        ASKFOLIO_LLM_PROVIDERS: "openai-compatible",
        ASKFOLIO_LLM_API_KEY: "k",
        ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "10",
      }),
    );
    expect(pricing.unknown.longPromptFactor).toBe(1);
    expect(pricing.byProvider["openai-compatible"]?.longPromptFactor).toBe(1);
  });
});
