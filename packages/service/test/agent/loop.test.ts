// The tool loop (docs/05 §2.4, §4, §9.1; task 18 acceptance criteria 3, 4, 9; S22; S79 (g)), run
// against `MockLanguageModelV4` only: the step limit and the byte budget force an answer, the
// trace counts steps, the text the runtime adds is emitted as deltas, aborts and failures end the
// turn with the usage seen so far.
import { APICallError, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEvent } from "../../src/agent/events.js";
import { EMPTY_ANSWER_SENTENCES, FORCE_ANSWER_NOTE } from "../../src/agent/prompts.js";
import { BudgetMirror } from "../../src/state/budget-mirror.js";
import { computeConfiguredCost, llmPricesOf } from "../../src/state/cost.js";
import { devConfig, T0 } from "../helpers.js";
import { DEFAULT_BUDGETS } from "../tools/helpers.js";
import {
  drain,
  KEY_LIMIT_403_BODY,
  MODERATION_403_BODY,
  providerRefusal,
  type RecordedCall,
  runtimeOf,
  scriptedModel,
  textOf,
  turnInput,
  useAgentSnapshot,
} from "./helpers.js";

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, streamText: vi.fn(actual.streamText) };
});

const snapshot = useAgentSnapshot();

afterEach(() => {
  vi.mocked(streamText).mockClear();
});

type PromptMessage = RecordedCall["prompt"][number];

function lastMessage(call: RecordedCall | undefined): PromptMessage | undefined {
  return call?.prompt.at(-1);
}

function userText(message: PromptMessage | undefined): string | undefined {
  if (message?.role !== "user") return undefined;
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function toolOutputs(call: RecordedCall | undefined): unknown[] {
  return (call?.prompt ?? []).flatMap((message) =>
    message.role === "tool"
      ? message.content.flatMap((part) =>
          part.type === "tool-result" && part.output.type === "json" ? [part.output.value] : [],
        )
      : [],
  );
}

const READ_PROFILE = { toolName: "read_file", input: { path: "profile/PROFILE.md" } };
const LIST_ROOT = { toolName: "list_files", input: {} };

describe("the streamText call", () => {
  it("uses the documented options: three tools, auto choice, step and token caps, timeouts", async () => {
    const { model, calls } = scriptedModel([{ text: "Hello." }]);
    const runtime = await runtimeOf(model, {
      ASKFOLIO_MAX_TOOL_STEPS: "5",
      ASKFOLIO_MAX_OUTPUT_TOKENS: "700",
      ASKFOLIO_LLM_MAX_RETRIES: "3",
      ASKFOLIO_LLM_TIMEOUT_MS: "40000",
      ASKFOLIO_TURN_TIMEOUT_MS: "90000",
    });
    await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    const options = vi.mocked(streamText).mock.calls[0]?.[0];
    expect(options).toMatchObject({
      toolChoice: "auto",
      maxOutputTokens: 700,
      toolCallConcurrency: 1,
      maxRetries: 3,
      timeout: { stepMs: 40_000, firstChunkMs: 20_000, chunkMs: 15_000, totalMs: 90_000 },
      providerOptions: { askfolio: expect.any(Object) },
    });
    expect(typeof options?.model).toBe("object");
    expect(Object.keys(options?.tools ?? {})).toEqual(["list_files", "search_files", "read_file"]);
    expect(options?.instructions).toBe(runtime.buildRequest({ ...turnRequest() }).instructions);
    // Rule 2: the model is offered the three tools and nothing else.
    expect(calls[0]?.tools?.map((tool) => tool.name)).toEqual([
      "list_files",
      "search_files",
      "read_file",
    ]);
    expect(calls[0]?.toolChoice).toEqual({ type: "auto" });
    expect(calls[0]?.maxOutputTokens).toBe(700);
  });
});

function turnRequest() {
  return {
    version: snapshot(),
    scope: "profile" as const,
    history: [],
    message: "What does the owner do?",
  };
}

describe("steps and the turn trace", () => {
  it("starts every step in the trace: a two-step run counts more than one step (S79 (g))", async () => {
    const { model, calls } = scriptedModel([{ toolCalls: [READ_PROFILE] }, { text: "Done." }]);
    const runtime = await runtimeOf(model);
    const turn = runtime.runTurn(turnInput(snapshot(), "profile"));
    const { result } = await drain(turn);
    expect(calls).toHaveLength(2);
    expect(turn.trace.steps).toBeGreaterThan(1);
    expect(turn.trace.steps).toBe(2);
    expect(turn.trace.toolCalls).toBe(1);
    expect(turn.trace.reads.map((read) => read.path)).toEqual(["profile/PROFILE.md"]);
    expect(result).toMatchObject({ finish: "ok", text: "Done.", steps: 2, toolCalls: 1 });
  });

  it("stops a model that calls tools forever at ASKFOLIO_MAX_TOOL_STEPS with a forced text answer", async () => {
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Here is what I found." }
        : { toolCalls: [LIST_ROOT] },
    );
    const runtime = await runtimeOf(model, { ASKFOLIO_MAX_TOOL_STEPS: "4" });
    const turn = runtime.runTurn(turnInput(snapshot(), "all"));
    const { result } = await drain(turn);
    expect(calls).toHaveLength(4);
    expect(calls.slice(0, 3).map((call) => call.toolChoice)).toEqual([
      { type: "auto" },
      { type: "auto" },
      { type: "auto" },
    ]);
    const last = calls[3];
    expect(last?.toolChoice).toEqual({ type: "none" });
    expect(userText(lastMessage(last))).toBe(FORCE_ANSWER_NOTE);
    // The note is a user-role message added once, never inside a tool result.
    expect(
      calls.flatMap((call) => call.prompt).filter((m) => userText(m) === FORCE_ANSWER_NOTE),
    ).toHaveLength(1);
    expect(result).toMatchObject({ finish: "step_limit", text: "Here is what I found.", steps: 4 });
    expect(turn.trace.steps).toBe(4);
  });

  it("forces the step after budget_exhausted to answer", async () => {
    const { model, calls } = scriptedModel((n, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Answer with what I have." }
        : n === 0
          ? { toolCalls: [LIST_ROOT, READ_PROFILE] }
          : { toolCalls: [LIST_ROOT] },
    );
    const runtime = await runtimeOf(model);
    const listBytes = 400;
    const turn = runtime.runTurn({
      ...turnInput(snapshot(), "profile"),
      budgets: { ...DEFAULT_BUDGETS, toolResultMaxBytesPerTurn: listBytes },
    });
    const { result } = await drain(turn);
    expect(turn.trace.budgetExhausted).toBe(true);
    expect(toolOutputs(calls[1])).toContainEqual({
      error: { code: "budget_exhausted", message: expect.any(String) },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.toolChoice).toEqual({ type: "none" });
    expect(userText(lastMessage(calls[1]))).toBe(FORCE_ANSWER_NOTE);
    expect(result).toMatchObject({ finish: "ok", text: "Answer with what I have.", steps: 2 });
  });
});

describe("events", () => {
  it("reports tool calls with the virtual path inside the view, never one outside it", async () => {
    const { model } = scriptedModel([
      {
        toolCalls: [
          { toolName: "read_file", input: { path: "/projects/demo-public/files/README.md" } },
          { toolName: "read_file", input: { path: "projects/demo-private/files/src/invoice.ts" } },
          { toolName: "list_files", input: { path: "../../etc" } },
          { toolName: "list_files", input: {} },
        ],
      },
      { text: "Done." },
    ]);
    const runtime = await runtimeOf(model);
    const { events } = await drain(runtime.runTurn(turnInput(snapshot(), "project:demo-public")));
    expect(events.filter((event) => event.type === "tool-call")).toEqual([
      {
        type: "tool-call",
        toolCallId: "call-0-0",
        tool: "read_file",
        path: "projects/demo-public/files/README.md",
      },
      { type: "tool-call", toolCallId: "call-0-1", tool: "read_file", path: null },
      { type: "tool-call", toolCallId: "call-0-2", tool: "list_files", path: null },
      { type: "tool-call", toolCallId: "call-0-3", tool: "list_files", path: null },
    ]);
  });

  it("emits tool-touch and awaits onTouch before the tool result reaches the model", async () => {
    const { model, calls } = scriptedModel([
      {
        text: "Let me look.",
        toolCalls: [
          { toolName: "read_file", input: { path: "projects/demo-private/files/src/invoice.ts" } },
        ],
      },
      { text: "It sums lines." },
    ]);
    const runtime = await runtimeOf(model);
    const touches: { id: string; modelCalls: number }[] = [];
    const { events } = await drain(
      runtime.runTurn({
        ...turnInput(snapshot(), "all"),
        onTouch: async (id) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          touches.push({ id, modelCalls: calls.length });
        },
      }),
    );
    expect(touches).toEqual([{ id: "demo-private", modelCalls: 1 }]);
    const types = events.map((event) => event.type);
    const touch = types.indexOf("tool-touch");
    expect(events[touch]).toEqual({
      type: "tool-touch",
      projectId: "demo-private",
      tier: "private",
    });
    expect(touch).toBeGreaterThan(types.indexOf("tool-call"));
    // Every delta of the step after the touch comes after it.
    const laterDeltas = events.slice(touch).filter((event) => event.type === "text-delta");
    expect(laterDeltas.map((event) => (event as { text: string }).text).join("")).toBe(
      "\n\nIt sums lines.",
    );
  });

  it("joins the text of successive steps with a blank line, emitted as a delta", async () => {
    const { model } = scriptedModel([
      { text: "Let me check.", toolCalls: [READ_PROFILE] },
      { text: "The owner builds services." },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result.text).toBe("Let me check.\n\nThe owner builds services.");
    expect(textOf(events)).toBe(result.text);
  });

  it("records usage and cost per call: provider cost when reported, configured prices otherwise", async () => {
    const { model } = scriptedModel([
      {
        toolCalls: [READ_PROFILE],
        usage: { input: 1000, output: 50, cacheRead: 400, cacheWrite: 100 },
      },
      { text: "Done.", usage: { input: 1200, output: 30 }, costUsd: 0.0123 },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    const steps = events.filter((event) => event.type === "step-finish");
    const prices = llmPricesOf(devConfig());
    const configured = computeConfiguredCost(
      { inputTokens: 1000, cacheReadTokens: 400, cacheWriteTokens: 100, outputTokens: 50 },
      prices,
    );
    expect(
      steps.map((event) => (event as Extract<RuntimeEvent, { type: "step-finish" }>).call),
    ).toEqual([
      {
        step: 1,
        model: devConfig().llmModel,
        inputTokens: 1000,
        cacheReadTokens: 400,
        cacheWriteTokens: 100,
        outputTokens: 50,
        costUsd: configured,
        costSource: "configured",
        estimated: false,
      },
      {
        step: 2,
        model: devConfig().llmModel,
        inputTokens: 1200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 30,
        costUsd: 0.0123,
        costSource: "provider",
        estimated: false,
      },
    ]);
    expect(result.usage).toEqual({
      inputTokens: 2200,
      cacheReadTokens: 400,
      cacheWriteTokens: 100,
      outputTokens: 80,
      costUsd: configured + 0.0123,
    });
  });
});

describe("text the runtime adds (S22)", () => {
  it("delivers a length-capped answer with a trailing ' …' emitted as a delta", async () => {
    const { model } = scriptedModel([
      { text: "A long answer that was cut", finishReason: "length" },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result).toMatchObject({ finish: "length", text: "A long answer that was cut …" });
    expect(events.filter((event) => event.type === "text-delta").at(-1)).toEqual({
      type: "text-delta",
      text: " …",
    });
    expect(textOf(events)).toBe(result.text);
  });

  it("replaces an empty answer with the fixed English sentence, finish error", async () => {
    const { model } = scriptedModel([{ text: "" }]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(
      runtime.runTurn(turnInput(snapshot(), "profile", "What languages does the owner use?")),
    );
    expect(result).toMatchObject({
      finish: "error",
      emptyAnswer: true,
      text: EMPTY_ANSWER_SENTENCES.en,
    });
    expect(result.error).toBeUndefined();
    expect(textOf(events)).toBe(result.text);
  });

  it("uses the French sentence when the visitor wrote in French", async () => {
    const { model } = scriptedModel([{ text: "   " }]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(
      runtime.runTurn(
        turnInput(snapshot(), "profile", "Quelle est son expérience avec TypeScript ?"),
      ),
    );
    expect(result.text).toBe(`   ${EMPTY_ANSWER_SENTENCES.fr}`);
    expect(result).toMatchObject({ finish: "error", emptyAnswer: true });
    expect(textOf(events)).toBe(result.text);
  });

  it("appends the sentence after text of an earlier step when the final step has none", async () => {
    const { model } = scriptedModel([
      { text: "Let me check.", toolCalls: [READ_PROFILE] },
      { text: "" },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result.text).toBe(`Let me check.\n\n${EMPTY_ANSWER_SENTENCES.en}`);
    expect(textOf(events)).toBe(result.text);
  });
});

describe("abort, failures and retries", () => {
  it("ends with client_abort and the usage seen so far when the signal aborts", async () => {
    const { model, calls } = scriptedModel([
      { toolCalls: [READ_PROFILE], usage: { input: 500, output: 10 } },
      { text: "one two three four five six seven eight nine ten", delayMs: 20 },
    ]);
    const runtime = await runtimeOf(model);
    const controller = new AbortController();
    const turn = runtime.runTurn({
      ...turnInput(snapshot(), "profile"),
      abortSignal: controller.signal,
    });
    const events: RuntimeEvent[] = [];
    for await (const event of turn) {
      events.push(event);
      if (
        event.type === "text-delta" &&
        events.filter((e) => e.type === "text-delta").length === 2
      ) {
        controller.abort();
      }
    }
    const last = events.at(-1);
    expect(last?.type).toBe("finish");
    const result = (last as Extract<RuntimeEvent, { type: "finish" }>).result;
    expect(result.finish).toBe("client_abort");
    expect(calls[1]?.abortSignal?.aborted).toBe(true);
    expect(result.calls).toHaveLength(2);
    expect(result.calls[0]).toMatchObject({
      step: 1,
      inputTokens: 500,
      outputTokens: 10,
      estimated: false,
    });
    const streamed = textOf(events);
    expect(streamed).toBe("one two ");
    expect(result.calls[1]).toMatchObject({
      step: 2,
      inputTokens: 0,
      outputTokens: Math.ceil(streamed.length / 3),
      costSource: "configured",
      estimated: true,
    });
    expect(result.usage.inputTokens).toBe(500);
    expect(result.text).toBe(streamed);
  });

  it("ends with error (timeout) when a step times out without a client abort", async () => {
    const actual = await vi.importActual<typeof import("ai")>("ai");
    vi.mocked(streamText).mockImplementationOnce((options) =>
      actual.streamText({ ...options, timeout: { firstChunkMs: 30 } } as Parameters<
        typeof actual.streamText
      >[0]),
    );
    const { model } = scriptedModel([{ text: "too late", delayMs: 200 }]);
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result.finish).toBe("error");
    expect(result.error?.kind).toBe("timeout");
  });

  it("sets the provider-402 budget flag on HTTP 402 and does not retry", async () => {
    const clock = () => T0;
    const mirror = new BudgetMirror({ clock, budgetUsd: 2 });
    const { model, calls } = scriptedModel([
      {
        throws: new APICallError({
          message: "key limit reached",
          url: "https://openrouter.ai/api/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 402,
          isRetryable: false,
        }),
      },
    ]);
    const exhausted = vi.fn(() => mirror.setProviderExhausted());
    const runtime = await runtimeOf(model, {}, { onProviderExhausted: exhausted });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(1);
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(mirror.current()).toBe("exhausted");
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider_exhausted" } });
  });

  it("treats a key-limit 403 as a 402: the flag is set, no retry (task 27c)", async () => {
    const mirror = new BudgetMirror({ clock: () => T0, budgetUsd: 2 });
    const { model, calls } = scriptedModel([
      { throws: providerRefusal(403, KEY_LIMIT_403_BODY) },
      { text: "never" },
    ]);
    const exhausted = vi.fn(() => mirror.setProviderExhausted());
    const runtime = await runtimeOf(model, {}, { onProviderExhausted: exhausted });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(1);
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(mirror.current()).toBe("exhausted");
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider_exhausted" } });
  });

  it("keeps a generic 403 a provider error: no flag (task 27c)", async () => {
    const mirror = new BudgetMirror({ clock: () => T0, budgetUsd: 2 });
    const { model, calls } = scriptedModel([
      { throws: providerRefusal(403, MODERATION_403_BODY) },
      { text: "never" },
    ]);
    const exhausted = vi.fn(() => mirror.setProviderExhausted());
    const runtime = await runtimeOf(model, {}, { onProviderExhausted: exhausted });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(1);
    expect(exhausted).not.toHaveBeenCalled();
    expect(mirror.current()).toBe("ok");
    expect(result).toMatchObject({ finish: "error", error: { kind: "provider" } });
  });

  it("retries a step whose stream fails before any output", async () => {
    const { model, calls } = scriptedModel([
      { error: new Error("socket hang up") },
      { text: "Recovered." },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ finish: "ok", text: "Recovered." });
    expect(textOf(events)).toBe("Recovered.");
  });

  it("never retries once text deltas were emitted", async () => {
    const { model, calls } = scriptedModel([
      { text: "Partial answer", error: new Error("stream reset") },
      { text: "Second attempt." },
    ]);
    const runtime = await runtimeOf(model);
    const { events, result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      finish: "error",
      error: { kind: "provider" },
      text: "Partial answer",
    });
    expect(textOf(events)).toBe("Partial answer");
    expect(result.calls).toEqual([
      expect.objectContaining({ step: 1, estimated: true, outputTokens: Math.ceil(14 / 3) }),
    ]);
  });

  it("does not retry when ASKFOLIO_LLM_MAX_RETRIES is 0", async () => {
    const { model, calls } = scriptedModel([{ error: new Error("boom") }, { text: "never" }]);
    const runtime = await runtimeOf(model, { ASKFOLIO_LLM_MAX_RETRIES: "0" });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(calls).toHaveLength(1);
    expect(result.finish).toBe("error");
  });

  it("aborts the model call when the consumer stops iterating", async () => {
    const { model, calls } = scriptedModel([{ text: "a b c d e f g h i j k l", delayMs: 20 }]);
    const runtime = await runtimeOf(model);
    for await (const event of runtime.runTurn(turnInput(snapshot(), "profile"))) {
      if (event.type === "text-delta") break;
    }
    expect(calls[0]?.abortSignal?.aborted).toBe(true);
  });

  it("is iterated once", async () => {
    const { model } = scriptedModel([{ text: "x" }]);
    const turn = (await runtimeOf(model)).runTurn(turnInput(snapshot(), "profile"));
    await drain(turn);
    expect(() => turn[Symbol.asyncIterator]()).toThrow(/once/);
  });
});

describe("response messages (task 19)", () => {
  it("returns the assistant tool calls, the tool results and the final text, in order", async () => {
    const { model } = scriptedModel([{ toolCalls: [READ_PROFILE] }, { text: "Done." }]);
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result.responseMessages.map((message) => message.role)).toEqual([
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(result.responseMessages[0]?.content).toMatchObject([
      { type: "tool-call", toolName: "read_file" },
    ]);
    expect(JSON.stringify(result.responseMessages[1]?.content)).toContain("profile/PROFILE.md");
    expect(result.responseMessages[2]?.content).toMatchObject([{ type: "text", text: "Done." }]);
    expect(Object.isFrozen(result.responseMessages)).toBe(true);
  });

  it("are empty when the turn failed", async () => {
    const { model } = scriptedModel([{ text: "Partial answer", error: new Error("stream reset") }]);
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "profile")));
    expect(result.finish).toBe("error");
    expect(result.responseMessages).toEqual([]);
  });
});
