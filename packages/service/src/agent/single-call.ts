// A single call to the main model (docs/05-agent-runtime.md §5.5, docs/09-job-offer-analysis.md
// §4.3): the chat rewrite and the job-offer phases A and C. One `generateText` call with the
// caller's `instructions` and messages, the three tools declared (the same module constants as
// the agent, so that the cached prefix of the request stays identical to the agent's),
// `toolChoice: "none"` and `stopWhen: isStepCount(1)`. A tool call the model emits anyway executes
// nothing: the failover model leaves it out of the answer (docs/05 §4), whose text and usage
// stand; and were one to pass, the tools receive a context whose byte budget is already exhausted,
// and nothing they return reaches the model (one step) or a turn trace.
//
// Every call returns its ledger record (docs/05 §9.1). A call that throws because every listed
// provider is exhausted (docs/05 §2.6) reports it through `onProviderExhausted`, and any call that
// throws gets a record estimated from the request's characters, pessimistically, since the
// provider may have processed the input. What counts as a failure beyond a throw is the caller's
// to decide.
import type { ServiceConfig } from "@askfolio/shared";
import { errorClassOf } from "@askfolio/state";
import {
  type FinishReason,
  generateText,
  isStepCount,
  type LanguageModelUsage,
  type ModelMessage,
} from "ai";
import {
  AGENT_TOOLS,
  agentToolsContext,
  createToolContext,
  type ScopeView,
  type ToolBudgets,
  TurnTrace,
  toolBudgetsFromConfig,
} from "../tools/index.js";
import {
  type CallPricingConfig,
  callPricingOf,
  callRecordFromUsage,
  failedCallRecord,
  type ModelCallRecord,
} from "./cost.js";
import { type Instructions, instructionsText } from "./prompts.js";
import type { AgentLanguageModel } from "./provider.js";
import { isProviderExhausted } from "./provider-exhaustion.js";
import { buildProviderOptions, type ProviderOptionsConfig } from "./provider-options.js";

/** The configuration of a model call: its pricing, provider options, tool budgets and limits. */
export type ModelCallConfig = CallPricingConfig &
  ProviderOptionsConfig &
  ToolBudgets &
  Pick<ServiceConfig, "llmTimeoutMs" | "llmMaxRetries" | "maxOutputTokens">;

export type SingleCallDeps = {
  readonly config: ModelCallConfig;
  readonly model: AgentLanguageModel;
  /** Every listed provider exhausted: sets the budget flag. */
  readonly onProviderExhausted?: () => void;
};

export type SingleCallInput = {
  readonly view: ScopeView;
  readonly instructions: Instructions;
  readonly messages: readonly ModelMessage[];
  readonly maxOutputTokens: number;
  /** The AI SDK `timeout` of the call. */
  readonly timeout: { readonly stepMs?: number; readonly totalMs: number };
  /** Source of the OpenRouter `session_id`; `null` sends none. */
  readonly conversationId: string | null;
  readonly abortSignal?: AbortSignal;
};

export type SingleCallResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly finishReason: FinishReason;
      readonly usage: LanguageModelUsage;
      readonly call: ModelCallRecord;
    }
  | { readonly ok: false; readonly errorClass: string; readonly call: ModelCallRecord };

/** Runs one single call; never throws. */
export async function runSingleCall(
  deps: SingleCallDeps,
  input: SingleCallInput,
): Promise<SingleCallResult> {
  const { config, model } = deps;
  const pricing = callPricingOf(config);
  // A stray tool call gets `budget_exhausted`: nothing executes, nothing touches a turn trace.
  const trace = new TurnTrace();
  trace.markBudgetExhausted();
  const context = createToolContext({
    view: input.view,
    budgets: toolBudgetsFromConfig(config),
    trace,
    ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
  });
  try {
    const result = await generateText({
      model,
      instructions: [...input.instructions],
      messages: [...input.messages],
      tools: AGENT_TOOLS,
      toolsContext: agentToolsContext(context),
      toolChoice: "none",
      stopWhen: isStepCount(1),
      maxOutputTokens: input.maxOutputTokens,
      maxRetries: config.llmMaxRetries,
      timeout: input.timeout,
      providerOptions: buildProviderOptions(config, input.conversationId),
      ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
    });
    const call = callRecordFromUsage({
      step: 1,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      pricing,
    });
    return {
      ok: true,
      text: result.text,
      finishReason: result.finishReason,
      usage: result.usage,
      call,
    };
  } catch (error) {
    if (isProviderExhausted(error)) deps.onProviderExhausted?.();
    const requestChars =
      instructionsText(input.instructions).length + JSON.stringify(input.messages).length;
    const call = failedCallRecord({ step: 1, requestChars, pricing });
    return { ok: false, errorClass: errorClassOf(error), call };
  }
}
