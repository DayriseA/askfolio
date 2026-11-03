// The card call (task 10 criteria 7 and 8): the provider is an explicit `createOpenAICompatible`
// instance built from configuration, checked on the request it sends through a stubbed `fetch`
// (no network); no AI SDK call receives a bare model id; 429 and 5xx are retried 3 times with the
// documented backoff; JSON object mode is used once the endpoint refuses the schema.
import { readdir, readFile } from "node:fs/promises";
import {
  CARD_MAX_OUTPUT_TOKENS,
  CARD_RETRY_DELAYS_MS,
  CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS,
  parseCliConfig,
  RedactedString,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { generateCard } from "../../src/cards/index.js";
import {
  CardLlm,
  type CardLlmConfig,
  cardLlmConfigOf,
  createCardModel,
  type FetchFunction,
} from "../../src/cards/llm.js";
import { CliError } from "../../src/errors.js";
import {
  FIXTURE_FACTS,
  FIXTURE_FILES,
  fixtureConfig,
  fixtureProject,
  httpError,
  mockModel,
  recordingSleep,
  validCard,
  validSummaryOnlyCard,
  writeFiles,
} from "./fixture.js";

const CONFIG: CardLlmConfig = {
  llmBaseUrl: "https://llm.example.test/api/v1",
  llmApiKey: new RedactedString("test-key-not-a-secret"),
  llmProviderOptions: { provider: { data_collection: "deny" } },
  cardModel: "vendor/card-model-1",
};

type Recorded = { url: string; body: Record<string, unknown>; headers: Headers };

function chatCompletion(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 0,
      model: "vendor/card-model-1",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** A `fetch` answering `responses` in order and recording each request. */
function stubFetch(responses: (() => Response)[]): { fetch: FetchFunction; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const queue = [...responses];
  const fetch: FetchFunction = async (input, init) => {
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    const next = queue.shift();
    if (next === undefined) throw new Error("stub fetch: no response left");
    return next();
  };
  return { fetch, requests };
}

async function generateWith(
  model: ReturnType<typeof createCardModel>,
  tier: "public" | "summary-only" = "public",
  providerOptions: Record<string, unknown> = CONFIG.llmProviderOptions,
) {
  const config = fixtureConfig(tier);
  return generateCard({
    config,
    project: fixtureProject(config),
    facts: FIXTURE_FACTS,
    paths: Object.keys(FIXTURE_FILES),
    filesDir: await writeFiles(FIXTURE_FILES),
    model,
    cardModel: CONFIG.cardModel,
    providerOptions,
  });
}

describe("createCardModel", () => {
  it("builds an askfolio provider instance from configuration", () => {
    const model = createCardModel(CONFIG);
    expect(typeof model).toBe("object");
    expect(model.provider).toBe("askfolio.chat");
    expect(model.modelId).toBe("vendor/card-model-1");
  });

  it("uses ASKFOLIO_CARD_MODEL, else ASKFOLIO_LLM_MODEL", () => {
    const env = { ASKFOLIO_LLM_API_KEY: "k".repeat(20), ASKFOLIO_LLM_MODEL: "vendor/chat" };
    const plain = parseCliConfig(env, "build");
    const card = parseCliConfig({ ...env, ASKFOLIO_CARD_MODEL: "vendor/strong" }, "build");
    if (!plain.ok || !card.ok) throw new Error("configuration should parse");
    const plainConfig = cardLlmConfigOf(plain.config);
    const cardConfig = cardLlmConfigOf(card.config);
    if (plainConfig === null || cardConfig === null) throw new Error("the key is set");
    expect(createCardModel(plainConfig).modelId).toBe("vendor/chat");
    expect(createCardModel(cardConfig).modelId).toBe("vendor/strong");
  });

  it("a build without ASKFOLIO_LLM_API_KEY has no card call configuration", () => {
    const parsed = parseCliConfig({ ASKFOLIO_LLM_MODEL: "vendor/chat" }, "build");
    if (!parsed.ok) throw new Error("configuration should parse");
    expect(cardLlmConfigOf(parsed.config)).toBeNull();
  });

  it("sends the documented chat completions request", async () => {
    const { fetch, requests } = stubFetch([() => chatCompletion(JSON.stringify(validCard()))]);
    const result = await generateWith(createCardModel(CONFIG, { fetch }));
    expect(result.attempts).toBe(1);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url).toBe("https://llm.example.test/api/v1/chat/completions");
    expect(request?.headers.get("authorization")).toBe("Bearer test-key-not-a-secret");
    const body = request?.body ?? {};
    expect(body.model).toBe("vendor/card-model-1");
    expect(body.temperature).toBe(0);
    expect(CARD_MAX_OUTPUT_TOKENS).toBe(8000);
    expect(body.max_tokens).toBe(CARD_MAX_OUTPUT_TOKENS);
    expect(body.provider).toEqual({ data_collection: "deny" });
    expect(body).not.toHaveProperty("strictJsonSchema");
    expect(body.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { name: "card", strict: false },
    });
    const messages = body.messages as { role: string; content: unknown }[];
    expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(messages[1]?.content).toBe(result.inputs.text);
  });

  it("asks for CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS (16,000) for summary-only", async () => {
    const { fetch, requests } = stubFetch([
      () => chatCompletion(JSON.stringify(validSummaryOnlyCard())),
    ]);
    await generateWith(createCardModel(CONFIG, { fetch }), "summary-only");
    expect(CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS).toBe(16_000);
    expect(requests[0]?.body.max_tokens).toBe(CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS);
  });

  it("falls back once to JSON object mode when the endpoint refuses response_format", async () => {
    const refusal = () =>
      new Response(
        JSON.stringify({ error: { message: "response_format json_schema is not supported" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    const invalid = JSON.stringify({
      ...validCard(),
      links: [{ label: "x", url: "https://nope.example.dev" }],
    });
    const { fetch, requests } = stubFetch([
      refusal,
      () => chatCompletion(invalid),
      () => chatCompletion(JSON.stringify(validCard())),
    ]);
    const result = await generateWith(createCardModel(CONFIG, { fetch }));
    expect(result.mode).toBe("json-object");
    expect(result.attempts).toBe(2);
    expect(
      requests.map((request) => (request.body.response_format as { type: string }).type),
    ).toEqual(["json_schema", "json_object", "json_object"]);
  });

  it("maps another 4xx to llm_unavailable without retrying", async () => {
    const unauthorized = () =>
      new Response(JSON.stringify({ error: { message: "invalid key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    const { fetch, requests } = stubFetch([unauthorized]);
    const error = await generateWith(createCardModel(CONFIG, { fetch })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("llm_unavailable");
    expect((error as CliError).exitCode).toBe(6);
    expect((error as CliError).message).toContain("HTTP 401");
    expect((error as CliError).message).not.toContain("test-key-not-a-secret");
    expect(requests).toHaveLength(1);
  });

  it("fails a message refused for its length with llm_unavailable and the provider's message", async () => {
    const tooLong = () =>
      new Response(
        JSON.stringify({
          error: {
            message:
              "This endpoint's maximum context length is 65536 tokens. However, you requested about 104000 tokens.",
            code: 400,
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    const { fetch, requests } = stubFetch([tooLong]);
    const error = await generateWith(createCardModel(CONFIG, { fetch })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("llm_unavailable");
    expect((error as CliError).exitCode).toBe(6);
    expect((error as CliError).message).toContain("HTTP 400");
    expect((error as CliError).message).toContain("maximum context length is 65536 tokens");
    expect(requests).toHaveLength(1);
  });

  it("maps an unreachable endpoint to llm_unavailable", async () => {
    const fetch: FetchFunction = async () => {
      throw new TypeError("fetch failed");
    };
    const error = await generateWith(createCardModel(CONFIG, { fetch })).catch((e: unknown) => e);
    expect((error as CliError).code).toBe("llm_unavailable");
  });
});

describe("retries (criterion 8)", () => {
  const request = {
    projectId: "demo",
    tier: "public" as const,
    instructions: "x",
    messages: [{ role: "user" as const, content: "{}" }],
  };

  it("retries 429 twice then succeeds: 3 calls, waits of 1 s and 4 s", async () => {
    const model = mockModel([httpError(429), httpError(429), "{}"]);
    const { sleep, waits } = recordingSleep();
    const llm = new CardLlm({ model, providerOptions: {}, sleep });
    expect(await llm.complete(request)).toBe("{}");
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(llm.calls).toBe(3);
    expect(waits).toEqual([1000, 4000]);
  });

  it("maps 5xx four times to llm_unavailable after waits of 1 s, 4 s and 16 s", async () => {
    const model = mockModel([httpError(500), httpError(502), httpError(503), httpError(504)]);
    const { sleep, waits } = recordingSleep();
    const llm = new CardLlm({ model, providerOptions: {}, sleep });
    const error = await llm.complete(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("llm_unavailable");
    expect((error as CliError).exitCode).toBe(6);
    expect(model.doGenerateCalls).toHaveLength(4);
    expect(waits).toEqual([...CARD_RETRY_DELAYS_MS]);
  });

  it("returns the text of an answer that is not JSON, for the validation to report", async () => {
    const llm = new CardLlm({ model: mockModel(["not json"]), providerOptions: {} });
    expect(await llm.complete(request)).toBe("not json");
  });
});

describe("no bare model string (criterion 7)", () => {
  it("passes a provider model object to every AI SDK call in src/", async () => {
    const dir = new URL("../../src/", import.meta.url);
    const files = (await readdir(dir, { recursive: true })).filter((file) => file.endsWith(".ts"));
    const sources = await Promise.all(
      files.map(async (file) => [file, await readFile(new URL(file, dir), "utf8")] as const),
    );
    const aiImports = sources.filter(([, text]) => /from "ai"/.test(text));
    expect(aiImports.map(([file]) => file.replaceAll("\\", "/")).sort()).toEqual([
      "cards/index.ts",
      "cards/llm.ts",
      // The eval grader (task 26) builds its model with `createCardModel`.
      "eval/grader.ts",
    ]);
    for (const [file, text] of sources) {
      expect(text, file).not.toMatch(/\bmodel:\s*["'`]/);
      expect(text, file).not.toMatch(/\b(?:gateway|createGateway)\b/);
    }
    const llm = sources.find(([file]) => file.replaceAll("\\", "/") === "cards/llm.ts")?.[1] ?? "";
    expect(llm).toContain("createOpenAICompatible({");
    expect(llm).toContain("model: this.#options.model,");
    const grader =
      sources.find(([file]) => file.replaceAll("\\", "/") === "eval/grader.ts")?.[1] ?? "";
    expect(grader).toContain("model: options.model,");
  });
});
