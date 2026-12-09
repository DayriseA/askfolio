// The Anthropic provider (D34; docs/05 §1.4, §2.1, §9.1; task 68 acceptance criteria 1, 5, 7): the
// request the real `@ai-sdk/anthropic` instance sends to a fake endpoint (two breakpoints, the
// automatic caching, adaptive thinking with its text omitted, the configured effort or none, no
// sampling parameter, the three tools), the cost of a call by Anthropic's rule, and the default
// configuration's request to the OpenAI-compatible provider, unchanged. No network call.
import { SEARCH_GLOB_PATTERN } from "@askfolio/shared";
import { asSchema } from "ai";
import { describe, expect, it } from "vitest";
import { callPricingOf, callRecordFromUsage } from "../../src/agent/cost.js";
import { createAgentModel } from "../../src/agent/provider.js";
import { buildScopeBlock } from "../../src/agent/scope-block.js";
import {
  jobOfferInstructions,
  loadJobOfferPrompt,
  runPhaseCall,
} from "../../src/job-offer/phases.js";
import { computeConfiguredCost } from "../../src/state/cost.js";
import { AGENT_TOOLS } from "../../src/tools/index.js";
import { runRewrite } from "../../src/validation/rewrite.js";
import { devConfig } from "../helpers.js";
import { viewOf } from "../tools/helpers.js";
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
    // The three tools, each with the input schema the shared definitions produce (task 61);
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
  // Through the production entry points, the default configuration and a fake `fetch`: one system
  // message whose content is the one string the service sent before D34, and no field of D34.
  const D34_FIELDS = ["anthropic", "cache_control", "cacheControl", "thinking", "output_config"];

  /** One non-streamed chat completion, the answer of a `generateText` call. */
  function completion(text: string): Response {
    return new Response(
      JSON.stringify({
        id: "gen-1",
        object: "chat.completion",
        created: 1,
        model: "fixture/model",
        choices: [
          { index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  async function expectDefaultBody(request: CapturedRequest | undefined, system: string) {
    expect(request?.url).toBe(`${devConfig().llmBaseUrl}/chat/completions`);
    const messages = request?.body.messages as { role: string; content: unknown }[];
    expect(messages.filter((message) => message.role === "system")).toEqual([
      { role: "system", content: system },
    ]);
    expect(messages[0]).toEqual({ role: "system", content: system });
    for (const field of D34_FIELDS) expect(request?.rawBody).not.toContain(field);
    // The three tools as the shared definitions produce them (task 61), the glob pattern included.
    const expectedTools = await Promise.all(
      Object.entries(AGENT_TOOLS).map(async ([name, tool]) => ({
        type: "function",
        function: {
          name,
          description: tool.description,
          parameters: await asSchema(tool.inputSchema as Parameters<typeof asSchema>[0]).jsonSchema,
        },
      })),
    );
    expect(
      request?.body.tools.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(["list_files", "search_files", "read_file"]);
    expect(request?.body.tools).toEqual(expectedTools);
    expect(request?.body.tools[1].function.parameters.properties.glob.pattern).toBe(
      SEARCH_GLOB_PATTERN.source,
    );
  }

  it("the tool loop: segment 1, a blank line, the scope block, and the three tools", async () => {
    const provider = fakeProvider(() => completionStream("Hi."));
    const model = createAgentModel(devConfig(), { fetch: provider.fetch });
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "project:demo-public")));
    expect(result).toMatchObject({ finish: "ok", text: "Hi." });
    const segment1 = (await testSystemPrompt()).text;
    await expectDefaultBody(
      provider.requests[0],
      `${segment1}\n\n${buildScopeBlock(snapshot(), "project:demo-public")}`,
    );
  });

  it("the rewrite: the turn's instructions as one string", async () => {
    const provider = fakeProvider(() => completion("Rewritten."));
    const config = devConfig();
    const model = createAgentModel(config, { fetch: provider.fetch });
    const runtime = await runtimeOf(model);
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
    expect(result).toMatchObject({ ok: true, text: "Rewritten." });
    const segment1 = (await testSystemPrompt()).text;
    await expectDefaultBody(
      provider.requests[0],
      `${segment1}\n\n${buildScopeBlock(snapshot(), "profile")}`,
    );
  });

  it("a job-offer phase call: segment 1, the scope block of all, the job-offer prompt", async () => {
    const provider = fakeProvider(() => completion("{}"));
    const config = devConfig();
    const model = createAgentModel(config, { fetch: provider.fetch });
    const systemPrompt = await testSystemPrompt();
    const jobOfferPrompt = await loadJobOfferPrompt();
    const result = await runPhaseCall(
      { config, model },
      {
        view: viewOf(snapshot(), "all"),
        instructions: jobOfferInstructions(systemPrompt, jobOfferPrompt, snapshot()),
        messages: [{ role: "user", content: "The offer." }],
        maxOutputTokens: 4000,
        totalMs: 10_000,
      },
    );
    expect(result).toMatchObject({ ok: true, text: "{}" });
    await expectDefaultBody(
      provider.requests[0],
      `${systemPrompt.text}\n\n${buildScopeBlock(snapshot(), "all")}\n\n${jobOfferPrompt.text}`,
    );
  });
});
