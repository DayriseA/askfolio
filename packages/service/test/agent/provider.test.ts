// The LLM client (docs/05 §1.4, §2.1-§2.3, §9.1): one
// explicit OpenAI-compatible provider instance, the provider options of each call, the
// provider-reported cost and the configured prices, and the request the default configuration
// sends for the tool loop, the rewrite and a job-offer phase. The real provider runs against a
// fake endpoint: no network call.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SEARCH_GLOB_PATTERN } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { asSchema } from "ai";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  callPricingOf,
  callRecordFromUsage,
  openRouterCostExtractor,
  openRouterUsage,
  providerCostUsd,
} from "../../src/agent/cost.js";
import { type AgentLanguageModel, createAgentModel } from "../../src/agent/provider.js";
import { buildProviderOptions, stickyKey } from "../../src/agent/provider-options.js";
import { buildScopeBlock } from "../../src/agent/scope-block.js";
import {
  jobOfferInstructions,
  loadJobOfferPrompt,
  runPhaseCall,
} from "../../src/job-offer/phases.js";
import { computeConfiguredCost, llmPricesOf } from "../../src/state/cost.js";
import { AGENT_TOOLS } from "../../src/tools/index.js";
import { runRewrite } from "../../src/validation/rewrite.js";
import { devConfig } from "../helpers.js";
import { useFixtureSnapshot, viewOf } from "../tools/helpers.js";
import {
  type CapturedRequest,
  completionStream,
  drain,
  fakeProvider,
  runtimeOf,
  testSystemPrompt,
  turnInput,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

const OPENROUTER = "https://openrouter.ai/api/v1";
const OTHER = "https://llm.example.com/v1";

async function oneTurn(env: Record<string, string>, conversationId: string | null = "c_abc") {
  const provider = fakeProvider();
  const config = devConfig(env);
  const model = createAgentModel(config, { fetch: provider.fetch });
  const runtime = await runtimeOf(model, env);
  const { result } = await drain(
    runtime.runTurn({ ...turnInput(snapshot(), "profile"), conversationId }),
  );
  return { request: provider.requests[0], result };
}

describe("the provider instance", () => {
  it("calls the configured endpoint and model with the configured key, usage included", async () => {
    const { request, result } = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OTHER,
      ASKFOLIO_LLM_MODEL: "vendor/some-model",
      ASKFOLIO_LLM_API_KEY: "test-key-for-the-fake-endpoint-000",
    });
    expect(request?.url).toBe(`${OTHER}/chat/completions`);
    expect(request?.headers.get("authorization")).toBe("Bearer test-key-for-the-fake-endpoint-000");
    expect(request?.body).toMatchObject({
      model: "vendor/some-model",
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 8192,
      tool_choice: "auto",
    });
    expect(result).toMatchObject({ finish: "ok", text: "Hi." });
  });

  it("is a model object, never a bare model id string (rule 14, AGENTS.md)", () => {
    const model = createAgentModel(devConfig(), { fetch: fakeProvider().fetch });
    expect(typeof model).toBe("object");
    expect(model).toMatchObject({ provider: "askfolio.chat", modelId: devConfig().llmModel });
    expectTypeOf<string>().not.toMatchTypeOf<AgentLanguageModel>();
  });

  it("passes no bare model string to an AI SDK function anywhere in the service", async () => {
    const root = new URL("../../src/", import.meta.url);
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.name.endsWith(".ts")) files.push(path);
      }
    };
    await walk(root.pathname);
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = await readFile(file, "utf8");
      // A string literal or template as `model:`, or the AI Gateway, would route through Vercel.
      expect(source, file).not.toMatch(/\bmodel\s*:\s*["'`]/);
      expect(source, file).not.toMatch(/\bgateway\b|createGateway|@ai-sdk\/gateway/);
      if (/\b(streamText|generateText)\s*\(/.test(source)) {
        expect(source, file).toMatch(/\bmodel\b/);
      }
    }
  });
});

describe("provider options (docs/05 §1.4, §2.2)", () => {
  it("sends the default privacy routing and the sticky session id to OpenRouter", async () => {
    const { request } = await oneTurn({ ASKFOLIO_LLM_BASE_URL: OPENROUTER }, "c_sticky");
    expect(request?.body.provider).toEqual({
      data_collection: "deny",
      zdr: true,
      require_parameters: true,
    });
    const expected = createHash("sha256").update("c_sticky").digest("hex").slice(0, 32);
    expect(request?.body.session_id).toBe(expected);
    expect(stickyKey("c_sticky")).toBe(expected);
    expect(request?.body.cache_control).toBeUndefined();
  });

  it("adds cache_control for an anthropic/ model, and removes it with ASKFOLIO_LLM_CACHE_CONTROL=off", async () => {
    const auto = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OPENROUTER,
      ASKFOLIO_LLM_MODEL: "anthropic/claude-fixture",
    });
    expect(auto.request?.body.cache_control).toEqual({ type: "ephemeral" });
    const off = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OPENROUTER,
      ASKFOLIO_LLM_MODEL: "anthropic/claude-fixture",
      ASKFOLIO_LLM_CACHE_CONTROL: "off",
    });
    expect(off.request?.body).not.toHaveProperty("cache_control");
  });

  it("keeps the integrator's own cache_control", () => {
    const options = buildProviderOptions(
      devConfig({
        ASKFOLIO_LLM_BASE_URL: OPENROUTER,
        ASKFOLIO_LLM_MODEL: "anthropic/claude-fixture",
        ASKFOLIO_LLM_PROVIDER_OPTIONS: '{"cache_control":{"type":"ephemeral","ttl":"1h"}}',
      }),
      "c_x",
    );
    expect(options.askfolio.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });

  it("sends {} plus the integrator's fields to another host, without session_id", async () => {
    const plain = await oneTurn({ ASKFOLIO_LLM_BASE_URL: OTHER });
    for (const field of ["provider", "session_id", "cache_control"]) {
      expect(plain.request?.body).not.toHaveProperty(field);
    }
    const integrator = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OTHER,
      ASKFOLIO_LLM_PROVIDER_OPTIONS: '{"models":["a/b","c/d"],"route":"fallback"}',
    });
    expect(integrator.request?.body).toMatchObject({ models: ["a/b", "c/d"], route: "fallback" });
    expect(integrator.request?.body).not.toHaveProperty("session_id");
    expect(buildProviderOptions(devConfig({ ASKFOLIO_LLM_BASE_URL: OTHER }), "c_x")).toEqual({
      askfolio: {},
    });
  });

  it("sends the integrator's routing instead of the OpenRouter default", async () => {
    const { request } = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OPENROUTER,
      ASKFOLIO_LLM_PROVIDER_OPTIONS:
        '{"provider":{"order":["deepinfra"],"data_collection":"deny"}}',
    });
    expect(request?.body.provider).toEqual({ order: ["deepinfra"], data_collection: "deny" });
    expect(request?.body.session_id).toBe(stickyKey("c_abc"));
  });

  it("sends no session_id for a turn without a conversation id", async () => {
    const { request } = await oneTurn({ ASKFOLIO_LLM_BASE_URL: OPENROUTER }, null);
    expect(request?.body).not.toHaveProperty("session_id");
  });
});

describe("reasoning effort (docs/05 §2.2, docs/10 §2.2, D9)", () => {
  it("sends no reasoning field when ASKFOLIO_LLM_REASONING_EFFORT is unset", async () => {
    const { request } = await oneTurn({ ASKFOLIO_LLM_BASE_URL: OPENROUTER });
    for (const field of ["reasoning_effort", "reasoningEffort", "reasoning"]) {
      expect(request?.body).not.toHaveProperty(field);
    }
    expect(devConfig().llmReasoningEffort).toBeNull();
  });

  it("sends reasoning_effort in the request body when it is set", async () => {
    const { request } = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OPENROUTER,
      ASKFOLIO_LLM_REASONING_EFFORT: "high",
    });
    expect(request?.body.reasoning_effort).toBe("high");
    expect(request?.body).not.toHaveProperty("reasoningEffort");
    // The integrator's routing is still sent.
    expect(request?.body.provider).toMatchObject({ zdr: true });
  });

  it("lets the integrator's reasoning_effort win, and delivers it to the provider", async () => {
    const env = {
      ASKFOLIO_LLM_BASE_URL: OTHER,
      ASKFOLIO_LLM_PROVIDER_OPTIONS: '{"reasoning_effort":"low","route":"x"}',
    };
    const alone = await oneTurn(env);
    expect(alone.request?.body).toMatchObject({ reasoning_effort: "low", route: "x" });
    const both = await oneTurn({ ...env, ASKFOLIO_LLM_REASONING_EFFORT: "high" });
    expect(both.request?.body).toMatchObject({ reasoning_effort: "low", route: "x" });
  });

  it("lets the integrator's reasoningEffort or reasoning object win over the variable", async () => {
    const camel = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OTHER,
      ASKFOLIO_LLM_PROVIDER_OPTIONS: '{"reasoningEffort":"minimal"}',
      ASKFOLIO_LLM_REASONING_EFFORT: "high",
    });
    expect(camel.request?.body.reasoning_effort).toBe("minimal");
    const object = await oneTurn({
      ASKFOLIO_LLM_BASE_URL: OPENROUTER,
      ASKFOLIO_LLM_PROVIDER_OPTIONS: '{"reasoning":{"effort":"low"}}',
      ASKFOLIO_LLM_REASONING_EFFORT: "high",
    });
    expect(object.request?.body.reasoning).toEqual({ effort: "low" });
    expect(object.request?.body).not.toHaveProperty("reasoning_effort");
  });

  it("is part of the provider options of every model call", () => {
    const options = buildProviderOptions(
      devConfig({ ASKFOLIO_LLM_BASE_URL: OTHER, ASKFOLIO_LLM_REASONING_EFFORT: "medium" }),
      null,
    );
    expect(options).toEqual({ askfolio: { reasoningEffort: "medium" } });
  });
});

describe("usage and cost (docs/05 §2.3, §9.1)", () => {
  async function costOf(usage: Record<string, unknown> | null) {
    const provider = fakeProvider(() => completionStream("Hi.", usage));
    const config = devConfig();
    const runtime = await runtimeOf(createAgentModel(config, { fetch: provider.fetch }));
    return (await drain(runtime.runTurn(turnInput(snapshot(), "profile")))).result.calls;
  }

  it("takes usage.cost of the last chunk: costSource provider", async () => {
    const calls = await costOf({
      prompt_tokens: 1000,
      completion_tokens: 40,
      prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 100 },
      cost: 0.0042,
    });
    expect(calls).toEqual([
      expect.objectContaining({
        inputTokens: 1000,
        cacheReadTokens: 600,
        cacheWriteTokens: 100,
        outputTokens: 40,
        costUsd: 0.0042,
        costSource: "provider",
        estimated: false,
      }),
    ]);
  });

  it("applies the configured prices without usage.cost: costSource configured", async () => {
    const usage = {
      prompt_tokens: 1000,
      completion_tokens: 40,
      prompt_tokens_details: { cached_tokens: 600 },
    };
    const calls = await costOf(usage);
    const expected = computeConfiguredCost(
      { inputTokens: 1000, cacheReadTokens: 600, cacheWriteTokens: 0, outputTokens: 40 },
      llmPricesOf(devConfig()),
    );
    expect(calls).toEqual([
      expect.objectContaining({
        costUsd: expected,
        costSource: "configured",
        cacheReadTokens: 600,
      }),
    ]);
    expect(expected).toBeCloseTo((400 * 1 + 600 * 0.1 + 40 * 5) / 1e6, 12);
  });

  it("estimates a call that reported no usage from its characters", async () => {
    const calls = await costOf(null);
    expect(calls).toEqual([
      expect.objectContaining({
        inputTokens: 0,
        outputTokens: 1,
        costSource: "configured",
        estimated: true,
      }),
    ]);
  });

  it("extracts the cost from a non-streamed body and ignores a missing or invalid one", async () => {
    expect(
      await openRouterCostExtractor.extractMetadata({ parsedBody: { usage: { cost: 0.5 } } }),
    ).toEqual({
      askfolio: { costUsd: 0.5 },
    });
    for (const parsedBody of [
      {},
      { usage: { cost: "1" } },
      { usage: null },
      null,
      { usage: { cost: Number.NaN } },
    ]) {
      expect(await openRouterCostExtractor.extractMetadata({ parsedBody })).toBeUndefined();
    }
    const stream = openRouterCostExtractor.createStreamExtractor();
    stream.processChunk({ choices: [] });
    expect(stream.buildMetadata()).toBeUndefined();
    stream.processChunk({ usage: { cost: 0.25 } });
    expect(providerCostUsd(stream.buildMetadata())).toBe(0.25);
  });

  it("maps cache writes into the usage", () => {
    expect(
      openRouterUsage({
        prompt_tokens: 50,
        completion_tokens: 7,
        prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
        completion_tokens_details: { reasoning_tokens: 2 },
      }),
    ).toMatchObject({
      inputTokens: { total: 50, noCache: 20, cacheRead: 20, cacheWrite: 10 },
      outputTokens: { total: 7, text: 5, reasoning: 2 },
    });
    expect(openRouterUsage(undefined).inputTokens.total).toBeUndefined();
  });

  it("prefers a reported cost of zero to the configured prices", () => {
    const record = callRecordFromUsage({
      step: 1,
      usage: {
        inputTokens: 10,
        inputTokenDetails: { noCacheTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokens: 1,
        outputTokenDetails: { textTokens: 1, reasoningTokens: 0 },
        totalTokens: 11,
      },
      providerMetadata: { askfolio: { costUsd: 0 } },
      pricing: callPricingOf(devConfig()),
    });
    expect(record).toMatchObject({ costUsd: 0, costSource: "provider" });
  });
});

describe("the default configuration", () => {
  // Through the production entry points, the default configuration and a fake `fetch`: one system
  // message whose content is the one string of the OpenAI-compatible provider, and no Anthropic field (D3).
  const ANTHROPIC_FIELDS = [
    "anthropic",
    "cache_control",
    "cacheControl",
    "thinking",
    "output_config",
  ];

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

  async function expectDefaultBody(
    request: CapturedRequest | undefined,
    system: string,
    streamed: boolean,
  ) {
    expect(request?.url).toBe(`${devConfig().llmBaseUrl}/chat/completions`);
    // The body's fields in the order they are written, and the headers, are the whole of what the
    // provider sends besides the values below: a version of it that adds or moves one fails here.
    expect(Object.keys(request?.body)).toEqual([
      "model",
      "max_tokens",
      "provider",
      ...(streamed ? ["session_id"] : []),
      "messages",
      "tools",
      "tool_choice",
      ...(streamed ? ["stream", "stream_options"] : []),
    ]);
    expect(request?.body.tool_choice).toBe(streamed ? "auto" : "none");
    expect([...(request?.headers.keys() ?? [])]).toEqual([
      "authorization",
      "content-type",
      "user-agent",
    ]);
    const messages = request?.body.messages as { role: string; content: unknown }[];
    expect(messages.filter((message) => message.role === "system")).toEqual([
      { role: "system", content: system },
    ]);
    expect(messages[0]).toEqual({ role: "system", content: system });
    for (const field of ANTHROPIC_FIELDS) expect(request?.rawBody).not.toContain(field);
    // The three tools as the shared definitions produce them, the glob pattern included.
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
      true,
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
      false,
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
      false,
    );
  });
});
