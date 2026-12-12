// Fixtures of the agent runtime tests: a scripted `MockLanguageModelV4` (the only model the
// automated tests use, AGENTS.md), the runtime built over it, and helpers to run a turn to its end.
// Snapshots come from the tool fixtures (`../tools/helpers.ts`), under os.tmpdir().
import type { Scope, ServiceConfig } from "@askfolio/shared";
import { FIXTURE_PROJECTS } from "@askfolio/shared/node";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll } from "vitest";
import type { RuntimeEvent, TurnResult } from "../../src/agent/events.js";
import { type AgentRuntimeDeps, type AgentTurn, createAgentRuntime } from "../../src/agent/loop.js";
import { loadSystemPrompt, type SystemPrompt } from "../../src/agent/prompts.js";
import { type AgentLanguageModel, createAgentModel } from "../../src/agent/provider.js";
import type { SnapshotVersion } from "../../src/snapshot/version.js";
import { devConfig } from "../helpers.js";
import { toolSnapshot, viewOf } from "../tools/helpers.js";

export const AGENT_FIXTURE_PROJECTS = [
  FIXTURE_PROJECTS.demoPublic,
  FIXTURE_PROJECTS.demoPrivate,
  FIXTURE_PROJECTS.demoSummary,
];

type MockStreamOptions = Parameters<MockLanguageModelV4["doStream"]>[0];

/** The options of one model call, as the mock received them. */
export type RecordedCall = MockStreamOptions;

export type StepScript =
  | {
      readonly text: string;
      readonly finishReason?: "stop" | "length";
      readonly usage?: Usage;
      readonly costUsd?: number;
      /** Milliseconds between chunks. */
      readonly delayMs?: number;
    }
  | {
      readonly toolCalls: readonly { readonly toolName: string; readonly input: unknown }[];
      readonly text?: string;
      readonly usage?: Usage;
      /** The provider returns no usage at all (the ledger then estimates the call). */
      readonly noUsage?: true;
    }
  | { readonly error: unknown; readonly text?: string }
  | { readonly throws: unknown };

export type Usage = {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
};

const DEFAULT_USAGE: Usage = { input: 100, output: 20 };

/** A finish part's usage when the provider reported none. */
const NO_USAGE = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

function usageOf(usage: Usage = DEFAULT_USAGE) {
  return {
    inputTokens: {
      total: usage.input,
      noCache: usage.input - (usage.cacheRead ?? 0) - (usage.cacheWrite ?? 0),
      cacheRead: usage.cacheRead ?? 0,
      cacheWrite: usage.cacheWrite ?? 0,
    },
    outputTokens: { total: usage.output, text: usage.output, reasoning: 0 },
  };
}

function textChunks(id: string, text: string) {
  if (text === "") return [];
  const words = text.match(/\S+\s*|\s+/g) ?? [text];
  return [
    { type: "text-start", id },
    ...words.map((delta) => ({ type: "text-delta", id, delta })),
    { type: "text-end", id },
  ];
}

// biome-ignore lint/suspicious/noExplicitAny: the mock's stream part union is wide; tests build it loosely.
function chunksOf(step: StepScript, index: number): any[] {
  const start = { type: "stream-start", warnings: [] };
  if ("error" in step) {
    return [
      start,
      ...textChunks(`t${index}`, step.text ?? ""),
      { type: "error", error: step.error },
    ];
  }
  if ("toolCalls" in step) {
    return [
      start,
      ...textChunks(`t${index}`, step.text ?? ""),
      ...step.toolCalls.map((call, i) => ({
        type: "tool-call",
        toolCallId: `call-${index}-${i}`,
        toolName: call.toolName,
        input: JSON.stringify(call.input),
      })),
      {
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: step.noUsage === true ? NO_USAGE : usageOf(step.usage),
      },
    ];
  }
  if ("throws" in step) return [];
  return [
    start,
    ...textChunks(`t${index}`, step.text),
    {
      type: "finish",
      finishReason: { unified: step.finishReason ?? "stop", raw: step.finishReason ?? "stop" },
      usage: usageOf(step.usage),
      ...(step.costUsd === undefined
        ? {}
        : { providerMetadata: { askfolio: { costUsd: step.costUsd } } }),
    },
  ];
}

/**
 * A mock model that plays `steps` in order, one per model call; past the end it repeats the last
 * one. `calls` records the options of every call.
 */
export function scriptedModel(
  steps: readonly StepScript[] | ((call: number, options: RecordedCall) => StepScript),
): { readonly model: MockLanguageModelV4; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const stepAt = (n: number, options: RecordedCall): StepScript =>
    typeof steps === "function"
      ? steps(n, options)
      : (steps[Math.min(n, steps.length - 1)] as StepScript);
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      const n = calls.length;
      calls.push(options);
      const step = stepAt(n, options);
      if ("throws" in step) throw step.throws;
      const delayMs = "delayMs" in step ? step.delayMs : undefined;
      return {
        stream: simulateReadableStream({
          chunks: chunksOf(step, n),
          ...(delayMs === undefined ? {} : { chunkDelayInMs: delayMs }),
        }),
      };
    },
  });
  return { model, calls };
}

let systemPrompt: SystemPrompt | undefined;

export async function testSystemPrompt(): Promise<SystemPrompt> {
  systemPrompt ??= await loadSystemPrompt();
  return systemPrompt;
}

/** A `fetch` that no test reaches: the providers it would serve are mock models. */
const unusedFetch: typeof globalThis.fetch = async () => {
  throw new Error("a mock provider made an HTTP request");
};

/**
 * A mock model as the service uses a provider's model: inside the failover model, as the first
 * listed provider (D3). Any other model (the failover model already) is returned as it is.
 */
export function asAgentModel(
  model: AgentLanguageModel,
  config: ServiceConfig = devConfig(),
  clock?: () => number,
): AgentLanguageModel {
  if (!(model instanceof MockLanguageModelV4)) return model;
  const first = config.llmProviders[0] ?? "openai-compatible";
  return createAgentModel(config, {
    fetch: unusedFetch,
    models: { [first]: model },
    ...(clock === undefined ? {} : { clock }),
  });
}

export async function runtimeOf(
  model: AgentRuntimeDeps["model"],
  overrides: Record<string, string | undefined> = {},
  deps: Partial<Pick<AgentRuntimeDeps, "onProviderExhausted" | "logger">> = {},
) {
  const config = devConfig(overrides);
  return createAgentRuntime({
    config,
    model: asAgentModel(model, config),
    systemPrompt: await testSystemPrompt(),
    ...deps,
  });
}

/** Runs a turn to its end; returns every event and the `finish` result. */
export async function drain(
  turn: AgentTurn,
): Promise<{ events: RuntimeEvent[]; result: TurnResult }> {
  const events: RuntimeEvent[] = [];
  for await (const event of turn) events.push(event);
  const last = events.at(-1);
  if (last?.type !== "finish") throw new Error("the turn did not end with a finish event");
  return { events, result: last.result };
}

export function textOf(events: readonly RuntimeEvent[]): string {
  return events.map((event) => (event.type === "text-delta" ? event.text : "")).join("");
}

export function turnInput(
  version: SnapshotVersion,
  scope: Scope,
  message = "What does the owner do?",
) {
  return { view: viewOf(version, scope), history: [], message, conversationId: "c_fixture" };
}

/** The read-only agent fixture snapshot (public, private, summary-only), written once per file. */
export function useAgentSnapshot(): () => SnapshotVersion {
  let version: SnapshotVersion | undefined;
  beforeAll(async () => {
    version = await toolSnapshot({ readOnly: true, projects: AGENT_FIXTURE_PROJECTS });
  }, 60_000);
  return () => {
    if (version === undefined) throw new Error("the fixture snapshot is not written yet");
    return version;
  };
}

// A fake OpenAI-compatible endpoint behind the real provider instance: no network call.

export type CapturedRequest = {
  readonly url: string;
  readonly headers: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: the captured body is arbitrary JSON.
  readonly body: any;
  readonly rawBody: string;
};

/** One streamed chat completion: `text`, then a final chunk with `usage` (and `usage.cost`). */
export function completionStream(
  text: string,
  usage: Record<string, unknown> | null = { prompt_tokens: 10, completion_tokens: 2 },
): string {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "fixture/model" };
  const chunks: unknown[] = [
    {
      ...base,
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      ...(usage === null ? {} : { usage }),
    },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

export function fakeProvider(
  respond: (request: CapturedRequest) => Response | string = () => completionStream("Hi."),
) {
  const requests: CapturedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const request: CapturedRequest = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: rawBody === "" ? undefined : JSON.parse(rawBody),
      rawBody,
    };
    requests.push(request);
    const answer = respond(request);
    return typeof answer === "string"
      ? new Response(answer, { status: 200, headers: { "content-type": "text/event-stream" } })
      : answer;
  };
  return { fetch, requests };
}

/**
 * The body of OpenRouter's key-limit refusal (`403 Forbidden`), as recorded from a live refusal, with
 * the key hash in the URL replaced and the dates moved to the fixture day.
 */
export const KEY_LIMIT_403_BODY = JSON.stringify({
  error: {
    message:
      "Key limit exceeded (daily limit). Manage it using https://openrouter.ai/workspaces/default/keys/<key-hash> $3.02 of $3.00 used; resets 2026-10-23T00:00:00.000Z.",
    code: 403,
    metadata: {
      limit_source: "openrouter_key_limit",
      remedy_hint:
        "Raise or remove this API key's usage limit at https://openrouter.ai/settings/keys, or use a key without a limit.",
      scope: "key_limit",
      limit_usd: 3,
      spend_usd: 3.0175,
      resets_at: "2026-10-23T00:00:00.000Z",
    },
  },
});

/** A 403 that is not exhaustion: a moderation refusal, in OpenRouter's error shape. */
export const MODERATION_403_BODY = JSON.stringify({
  error: {
    message: "openai/gpt-oss-120b requires moderation on OpenRouter. Your input was flagged.",
    code: 403,
    metadata: { reasons: ["harassment"], flagged_input: "…", provider_name: "OpenAI" },
  },
});

/**
 * An `APICallError` as `@ai-sdk/openai-compatible` builds it from an error response: the body's
 * `error.message` as the message, the raw body, not retryable below 500 (except 408, 409, 429).
 */
export function providerRefusal(statusCode: number, body: string): APICallError {
  let message = `HTTP ${statusCode}`;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === "string") message = parsed.error.message;
  } catch {
    // Not JSON: the status line stands for the message.
  }
  return new APICallError({
    message,
    url: "https://openrouter.ai/api/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody: body,
    isRetryable: false,
  });
}

/** A JSON error `Response` of the fake endpoint. */
export function errorResponse(statusCode: number, body: string): Response {
  return new Response(body, {
    status: statusCode,
    headers: { "content-type": "application/json" },
  });
}
