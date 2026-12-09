// The tool loop (docs/05 §2.4, §4, §9.1; task 18 acceptance criteria 3, 4, 9; S22; S79 (g)), run
// against `MockLanguageModelV4` only: the step limit and the byte budget force an answer, the
// trace counts steps, the text the runtime adds is emitted as deltas, aborts and failures end the
// turn with the usage seen so far.
import { APICallError, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sumCalls } from "../../src/agent/cost.js";
import type { RuntimeEvent } from "../../src/agent/events.js";
import { reachesSpendNet } from "../../src/agent/loop.js";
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
    expect(options?.instructions).toEqual(runtime.buildRequest({ ...turnRequest() }).instructions);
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

  it("stops a model that calls tools forever at the default ceiling of 60 steps, and answers (D29)", async () => {
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Here is what I checked." }
        : { toolCalls: [LIST_ROOT] },
    );
    const runtime = await runtimeOf(model);
    const turn = runtime.runTurn(turnInput(snapshot(), "all"));
    const { result } = await drain(turn);
    expect(calls).toHaveLength(60);
    expect(calls.slice(0, 59).every((call) => call.toolChoice?.type === "auto")).toBe(true);
    expect(calls[59]?.toolChoice).toEqual({ type: "none" });
    expect(userText(lastMessage(calls[59]))).toBe(FORCE_ANSWER_NOTE);
    expect(result).toMatchObject({
      finish: "step_limit",
      text: "Here is what I checked.",
      steps: 60,
    });
  });

  // The spend net (D29): with the configured prices of the tests (input 1.00 USD per million
  // tokens, output 5.00), a step of 100 000 uncached input tokens and 20 output tokens costs
  // 0.1001 USD, so the default net of 0.50 USD is reached after five such steps.
  const COSTLY = { input: 100_000, output: 20 };

  it("forces the answer once the turn's cost reaches ASKFOLIO_MAX_TURN_COST_USD (D29)", async () => {
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Here is what I checked so far." }
        : { toolCalls: [LIST_ROOT], usage: COSTLY },
    );
    const runtime = await runtimeOf(model);
    const turn = runtime.runTurn(turnInput(snapshot(), "all"));
    const { result } = await drain(turn);
    expect(calls).toHaveLength(6);
    expect(calls.slice(0, 5).every((call) => call.toolChoice?.type === "auto")).toBe(true);
    expect(calls[5]?.toolChoice).toEqual({ type: "none" });
    expect(userText(lastMessage(calls[5]))).toBe(FORCE_ANSWER_NOTE);
    expect(
      calls.flatMap((call) => call.prompt).filter((m) => userText(m) === FORCE_ANSWER_NOTE),
    ).toHaveLength(1);
    expect(result.text).toBe("Here is what I checked so far.");
    expect(result.usage.costUsd).toBeGreaterThanOrEqual(0.5);
  });

  it("reaches the net exactly at the ceiling: ten calls of 0.05 USD reach 0.50", async () => {
    // 50 000 uncached input tokens at 1.00 USD per million: 0.05 USD a call, no output.
    expect(Array.from({ length: 10 }, () => 0.05).reduce((a, b) => a + b, 0)).toBeLessThan(0.5);
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Done." }
        : { toolCalls: [LIST_ROOT], usage: { input: 50_000, output: 0 } },
    );
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "all")));
    expect(calls).toHaveLength(11);
    expect(calls.slice(0, 10).every((call) => call.toolChoice?.type === "auto")).toBe(true);
    expect(calls[10]?.toolChoice).toEqual({ type: "none" });
    expect(result.calls.slice(0, 10).every((call) => call.costUsd === 0.05)).toBe(true);
  });

  it("counts what the ledger records, an estimate when the provider reports no usage", async () => {
    // No usage: the ledger estimates ceil(300 / 3) = 100 output tokens at 5.00 USD per million,
    // 0.0005 USD a call, and no input token; the net of 0.01 is reached after 20 such calls.
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Done." }
        : { toolCalls: [LIST_ROOT], text: "x".repeat(300), noUsage: true },
    );
    const runtime = await runtimeOf(model, { ASKFOLIO_MAX_TURN_COST_USD: "0.01" });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "all")));
    expect(calls).toHaveLength(21);
    expect(calls[20]?.toolChoice).toEqual({ type: "none" });
    const counted = result.calls.slice(0, 20);
    expect(counted.every((call) => call.estimated && call.inputTokens === 0)).toBe(true);
    expect(counted.every((call) => call.outputTokens === 100)).toBe(true);
    expect(reachesSpendNet(sumCalls(counted).costUsd, 0.01)).toBe(true);
    expect(reachesSpendNet(sumCalls(counted.slice(0, 19)).costUsd, 0.01)).toBe(false);
  });

  it("follows a lowered ASKFOLIO_MAX_TURN_COST_USD", async () => {
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none"
        ? { text: "Done." }
        : { toolCalls: [LIST_ROOT], usage: COSTLY },
    );
    const runtime = await runtimeOf(model, { ASKFOLIO_MAX_TURN_COST_USD: "0.2" });
    await drain(runtime.runTurn(turnInput(snapshot(), "all")));
    expect(calls).toHaveLength(3);
    expect(calls[2]?.toolChoice).toEqual({ type: "none" });
  });

  it("still stops cheap steps at the step ceiling, not at the spend net", async () => {
    const { model, calls } = scriptedModel((_, options) =>
      options.toolChoice?.type === "none" ? { text: "Done." } : { toolCalls: [LIST_ROOT] },
    );
    const runtime = await runtimeOf(model, { ASKFOLIO_MAX_TOOL_STEPS: "10" });
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "all")));
    expect(calls).toHaveLength(10);
    expect(calls.slice(0, 9).every((call) => call.toolChoice?.type === "auto")).toBe(true);
    expect(result).toMatchObject({ finish: "step_limit", steps: 10 });
    expect(result.usage.costUsd).toBeLessThan(0.5);
  });

  it("leaves a turn under the spend net untouched", async () => {
    const { model, calls } = scriptedModel((n) =>
      n < 4 ? { toolCalls: [LIST_ROOT], usage: COSTLY } : { text: "Complete answer." },
    );
    const runtime = await runtimeOf(model);
    const { result } = await drain(runtime.runTurn(turnInput(snapshot(), "all")));
    expect(calls).toHaveLength(5);
    expect(calls.every((call) => call.toolChoice?.type === "auto")).toBe(true);
    expect(
      calls.flatMap((call) => call.prompt).filter((m) => userText(m) === FORCE_ANSWER_NOTE),
    ).toHaveLength(0);
    expect(result).toMatchObject({ finish: "ok", text: "Complete answer." });
  });

  describe("a provider that answers the forced step with a tool call (toolChoice ignored)", () => {
    // The model calls read_file whatever toolChoice says; the forced step is the last model call,
    // and its tool call reads nothing.
    const stubborn = (usage?: { input: number; output: number }) =>
      scriptedModel(() => ({
        toolCalls: [READ_PROFILE],
        ...(usage === undefined ? {} : { usage }),
      }));

    it("stops after one more call once the spend net fires, without executing the tool", async () => {
      const { model, calls } = stubborn(COSTLY);
      const runtime = await runtimeOf(model);
      const turn = runtime.runTurn(turnInput(snapshot(), "all"));
      const { result } = await drain(turn);
      expect(calls).toHaveLength(6);
      expect(calls[5]?.toolChoice).toEqual({ type: "none" });
      expect(turn.trace.reads).toHaveLength(5);
      expect(turn.trace.toolsClosed).toBe(true);
      // No text on the last step: the fixed empty-answer sentence, as for any final step without text.
      expect(result).toMatchObject({
        finish: "error",
        emptyAnswer: true,
        text: EMPTY_ANSWER_SENTENCES.en,
      });
    });

    it("stops at the step ceiling the same way", async () => {
      const { model, calls } = stubborn();
      const runtime = await runtimeOf(model, { ASKFOLIO_MAX_TOOL_STEPS: "4" });
      const turn = runtime.runTurn(turnInput(snapshot(), "all"));
      const { result } = await drain(turn);
      expect(calls).toHaveLength(4);
      expect(turn.trace.reads).toHaveLength(3);
      expect(result).toMatchObject({ finish: "error", emptyAnswer: true });
    });

    it("stops after the step that follows budget_exhausted", async () => {
      const { model, calls } = stubborn();
      const runtime = await runtimeOf(model);
      const turn = runtime.runTurn({
        ...turnInput(snapshot(), "profile"),
        budgets: { ...DEFAULT_BUDGETS, toolResultMaxBytesPerTurn: 8192 },
      });
      const { result } = await drain(turn);
      expect(turn.trace.budgetExhausted).toBe(true);
      const exhaustedAt = calls.findIndex((call) =>
        toolOutputs(call).some(
          (output) => (output as { error?: { code?: string } }).error?.code === "budget_exhausted",
        ),
      );
      expect(exhaustedAt).toBeGreaterThan(0);
      // The call that received budget_exhausted was forced, and was the last.
      expect(calls).toHaveLength(exhaustedAt + 1);
      expect(calls[exhaustedAt]?.toolChoice).toEqual({ type: "none" });
      expect(result.emptyAnswer).toBe(true);
    });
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

describe("reachesSpendNet", () => {
  it("compares whole micro-dollars, so a floating-point sum reaches a round ceiling", () => {
    const tenTimes = Array.from({ length: 10 }, () => 0.05).reduce((a, b) => a + b, 0);
    expect(tenTimes).toBe(0.49999999999999994);
    expect(tenTimes >= 0.5).toBe(false);
    expect(reachesSpendNet(tenTimes, 0.5)).toBe(true);
    expect(reachesSpendNet(0.499_999, 0.5)).toBe(false);
    expect(reachesSpendNet(0.500_001, 0.5)).toBe(true);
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
        budgetWeight: 1,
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
        budgetWeight: 1,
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
