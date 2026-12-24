// The Anthropic provider (D3; docs/05 §1.4, §2.1, §9.1): the
// request the real `@ai-sdk/anthropic` instance sends to a fake endpoint (two breakpoints, the
// automatic caching, adaptive thinking with its text omitted, the thinking-binding control and beta
// headers the provider adds, the configured effort or none, no sampling parameter, the three tools),
// on a first call, inside the tool loop and in the single calls, how a tool call cut by the output
// cap comes back, and the cost of a call by Anthropic's rule. No network call.
import { SEARCH_GLOB_PATTERN } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { asSchema } from "ai";
import { describe, expect, it } from "vitest";
import { callPricingOf, callRecordFromUsage, failedCallRecord } from "../../src/agent/cost.js";
import { createAgentModel } from "../../src/agent/provider.js";
import {
  jobOfferInstructions,
  loadJobOfferPrompt,
  runPhaseCall,
} from "../../src/job-offer/phases.js";
import { computeConfiguredCost } from "../../src/state/cost.js";
import { AGENT_TOOLS } from "../../src/tools/index.js";
import { rewriteMessages, runRewrite } from "../../src/validation/rewrite.js";
import { devConfig } from "../helpers.js";
import { useFixtureSnapshot, viewOf } from "../tools/helpers.js";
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

/** What `@ai-sdk/anthropic` 4.0.127 sends as `thinking` to Claude Sonnet 5.6 (docs/05 §2.5). */
const SONNET_5_6_THINKING = {
  type: "adaptive",
  display: "omitted",
  block_binding: { prefix_mismatch_behavior: "drop_block" },
};
const SONNET_5_6_BETAS = "thinking-binding-controls-2026-08-01,structured-outputs-2025-11-13";

function eventStream(events: readonly (readonly [string, unknown])[]): string {
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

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
          model: "claude-sonnet-5-6",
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
  return eventStream(events);
}

/**
 * One streamed step that thinks (signed, its text omitted) and calls `read_file`. With `cut`, the
 * output cap stopped the call inside its input, and no `content_block_stop` closes it.
 */
function toolStepStream(options: { cut?: boolean } = {}): string {
  const block = (index: number, content_block: object, delta: object, stop = true) => [
    ["content_block_start", { type: "content_block_start", index, content_block }] as const,
    ["content_block_delta", { type: "content_block_delta", index, delta }] as const,
    ...(stop ? [["content_block_stop", { type: "content_block_stop", index }] as const] : []),
  ];
  const cut = options.cut === true;
  return eventStream([
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_tool",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-6",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
    ],
    ...block(
      0,
      { type: "thinking", thinking: "", signature: "" },
      { type: "signature_delta", signature: "sig-fixture" },
    ),
    ...block(
      1,
      { type: "tool_use", id: "toolu_fixture", name: "read_file", input: {} },
      {
        type: "input_json_delta",
        partial_json: cut ? '{"path":"prof' : '{"path":"profile/PROFILE.md"}',
      },
      !cut,
    ),
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: cut ? "max_tokens" : "tool_use", stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ]);
}

/** One Messages API answer that is not streamed, as `generateText` reads it. */
function messageResponse(content: readonly object[], stopReason = "end_turn"): Response {
  return new Response(
    JSON.stringify({
      id: "msg_single",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-6",
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 300,
        cache_read_input_tokens: 2000,
        output_tokens: 5,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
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
    expect(body.model).toBe("claude-sonnet-5-6");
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
    expect(body.thinking).toEqual(SONNET_5_6_THINKING);
    expect(request.headers.get("anthropic-beta")).toBe(SONNET_5_6_BETAS);
    expect(request.headers.get("anthropic-version")).toBe("2023-06-01");
    // Nothing else travels in the body: a field a later provider version adds fails here.
    expect(Object.keys(body).sort()).toEqual([
      "cache_control",
      "max_tokens",
      "messages",
      "model",
      "output_config",
      "stream",
      "system",
      "thinking",
      "tool_choice",
      "tools",
    ]);
    expect(body.output_config).toEqual({ effort: "medium" });
    for (const field of ["temperature", "top_p", "top_k"]) expect(body).not.toHaveProperty(field);
    expect(body.tool_choice).toEqual({ type: "auto" });
    // The three tools, each with the input schema the shared definitions produce;
    // `eager_input_streaming` is what `@ai-sdk/anthropic` 4.0.127 adds to every tool it streams.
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

  it("asks for the thinking-binding control for Claude Sonnet 5.6 only, not for a model without it", async () => {
    for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-fixture"]) {
      const { request } = await anthropicTurn({ ASKFOLIO_ANTHROPIC_MODEL: model });
      expect(request.body.thinking).toEqual({ type: "adaptive", display: "omitted" });
      expect(request.headers.get("anthropic-beta") ?? "").not.toContain("thinking-binding");
    }
  });

  it("inside the tool loop, replays the signed thinking block unchanged, with the same settings", async () => {
    let call = 0;
    const provider = fakeProvider(() => {
      call += 1;
      return call === 1 ? toolStepStream() : messagesStream("Done.");
    });
    const model = createAgentModel(devConfig(ANTHROPIC_ONLY), { fetch: provider.fetch });
    const runtime = await runtimeOf(model, ANTHROPIC_ONLY);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result).toMatchObject({ finish: "ok", text: "Done." });
    const [first, second] = provider.requests as [CapturedRequest, CapturedRequest];
    expect(second.headers.get("anthropic-beta")).toBe(SONNET_5_6_BETAS);
    // The second call is the first one plus the step: every other field is the same.
    const { messages: firstMessages, ...firstRest } = first.body;
    const { messages, ...rest } = second.body;
    expect(rest).toEqual(firstRest);
    expect(rest.thinking).toEqual(SONNET_5_6_THINKING);
    expect(messages.slice(0, 1)).toEqual(firstMessages);
    expect(messages.slice(1)).toEqual([
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "sig-fixture" },
          {
            type: "tool_use",
            id: "toolu_fixture",
            name: "read_file",
            input: { path: "profile/PROFILE.md" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_fixture",
            content: expect.stringContaining("profile/PROFILE.md"),
          },
        ],
      },
    ]);
  });

  it("returns a tool call cut by the output cap to the model as an invalid input, and goes on", async () => {
    let call = 0;
    const provider = fakeProvider(() => {
      call += 1;
      return call === 1 ? toolStepStream({ cut: true }) : messagesStream("Done.");
    });
    const model = createAgentModel(devConfig(ANTHROPIC_ONLY), { fetch: provider.fetch });
    const runtime = await runtimeOf(model, ANTHROPIC_ONLY);
    const turn = runtime.runTurn(turnInput(snapshot(), "profile"));
    const { result } = await drain(turn);
    expect(result).toMatchObject({ finish: "ok", text: "Done." });
    // The cut call read nothing; the model is told, and answers in the next step.
    expect(turn.trace.reads).toHaveLength(0);
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1]?.body.messages.at(-1).content).toEqual([
      expect.objectContaining({
        type: "tool_result",
        tool_use_id: "toolu_fixture",
        is_error: true,
      }),
    ]);
  });

  describe("in the single calls (toolChoice none)", () => {
    /** The rewrite, phase A and phase C, the last two of a tool loop's messages replayed. */
    async function singleCalls(answer: () => Response) {
      let streaming = true;
      let call = 0;
      const provider = fakeProvider(() => {
        if (!streaming) return answer();
        call += 1;
        return call === 1 ? toolStepStream() : messagesStream("Candidate.");
      });
      const config = devConfig(ANTHROPIC_ONLY);
      const model = createAgentModel(config, { fetch: provider.fetch });
      const runtime = await runtimeOf(model, ANTHROPIC_ONLY);
      const turn = runtime.runTurn(turnInput(snapshot(), "all"));
      const { result } = await drain(turn);
      streaming = false;
      const loopRequests = provider.requests.length;
      const view = viewOf(snapshot(), "all");
      const rewrite = await runRewrite(
        { config, model },
        {
          request: turn.request,
          view,
          conversationId: null,
          messages: rewriteMessages({
            request: turn.request,
            responseMessages: result.responseMessages,
            candidate: "Candidate.",
            instruction: "[Runtime] Rewrite.",
          }),
        },
      );
      const instructions = jobOfferInstructions(
        await testSystemPrompt(),
        await loadJobOfferPrompt(),
        snapshot(),
      );
      const offer = { role: "user" as const, content: "The offer." };
      const phase = (messages: Parameters<typeof runPhaseCall>[1]["messages"]) =>
        runPhaseCall(
          { config, model },
          { view, instructions, messages, maxOutputTokens: 4000, totalMs: 10_000 },
        );
      const phaseA = await phase([offer]);
      const phaseC = await phase([
        offer,
        ...result.responseMessages,
        { role: "user", content: "[Runtime] Report." },
      ]);
      return {
        loop: provider.requests[0] as CapturedRequest,
        requests: provider.requests.slice(loopRequests),
        results: [rewrite, phaseA, phaseC],
      };
    }

    it("sends the loop's thinking settings, betas and tools, tool_choice none, and no replayed thinking", async () => {
      const { loop, requests, results } = await singleCalls(() =>
        messageResponse([{ type: "text", text: "{}" }]),
      );
      expect(requests).toHaveLength(3);
      for (const request of requests) {
        expect(request.headers.get("anthropic-beta")).toBe(SONNET_5_6_BETAS);
        const { system, messages, max_tokens, ...rest } = request.body;
        expect(rest).toEqual({
          model: "claude-sonnet-5-6",
          thinking: SONNET_5_6_THINKING,
          output_config: { effort: "medium" },
          cache_control: { type: "ephemeral" },
          tool_choice: { type: "none" },
          tools: loop.body.tools.map(
            ({ eager_input_streaming: _, ...tool }: { eager_input_streaming: boolean }) => tool,
          ),
        });
        expect(JSON.stringify(messages)).not.toContain("thinking");
      }
      for (const result of results) expect(result).toMatchObject({ ok: true, text: "{}" });
    });

    it("keeps the text and the usage of an answer that also calls a tool, whatever tool_choice said", async () => {
      const { results } = await singleCalls(() =>
        messageResponse(
          [
            { type: "text", text: "{}" },
            { type: "tool_use", id: "toolu_stray", name: "read_file", input: { path: "x" } },
          ],
          "tool_use",
        ),
      );
      for (const result of results) {
        expect(result).toMatchObject({
          ok: true,
          text: "{}",
          call: {
            inputTokens: 2310,
            cacheReadTokens: 2000,
            cacheWriteTokens: 300,
            outputTokens: 5,
            estimated: false,
          },
        });
      }
    });
  });

  it("records the call by Anthropic's rule, under the model that served", async () => {
    const { result, config } = await anthropicTurn({});
    expect(result.calls).toEqual([
      expect.objectContaining({
        model: "claude-sonnet-5-6",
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

  it("is computed from the usage at Sonnet 5.6's list prices up to the threshold", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: usage(100_000, 60_000, 30_000, 2000),
      providerMetadata: served,
      pricing,
    });
    // 10 000 uncached × 2.00 + 60 000 × 0.10 + 30 000 × 2.50 + 2 000 × 10.00, per million.
    expect(record.costUsd).toBeCloseTo((20_000 + 6000 + 75_000 + 20_000) / 1e6, 12);
    expect(record).toMatchObject({
      model: "claude-sonnet-5-6",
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
    ASKFOLIO_ANTHROPIC_MODEL: "claude-sonnet-5-6",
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
    expect(call).toMatchObject({ model: "claude-sonnet-5-6", costSource: "configured" });
  });

  it("unset with its prices set, records the same call at the configured prices, once (D3)", () => {
    const { call, listPrice } = record(SONNET, 150_000);
    expect(call.costUsd).toBeCloseTo(listPrice, 12);
    expect(call).toMatchObject({ model: "claude-sonnet-5-6", costSource: "configured" });
  });

  it("with the default model and nothing set, records it at the default prices, once", () => {
    const { call, listPrice } = record(ANTHROPIC_ONLY, 150_000);
    expect(call.model).toBe("claude-sonnet-5-6");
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
