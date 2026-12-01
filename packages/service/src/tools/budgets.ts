// Per-turn tool budgets (docs/05-agent-runtime.md §3.5, docs/10 §2.4, docs/06 §13):
// - at most `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` calls per step; further calls of the step get
//   `too_many_calls`;
// - the JSON-serialised size of every tool output is added to the trace; an output that would push
//   the total above `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` is replaced with `budget_exhausted`,
//   which sets the trace flag the tool loop reads to force an answer (task 18). From then on, every
//   call of the turn gets `budget_exhausted` (S79). So does every call once the loop forces an
//   answer (`TurnTrace.closeTools`, docs/05 §4): a tool call on the forced step reads nothing.
// The two refusals are not counted against the byte budget. The per-call ceilings of the tools
// (entries per page, lines per read, matches and time per search) travel with the budgets so a
// test can lower them below the configuration ranges.
import { type ServiceConfig, TOOL_ERROR_MESSAGES, type ToolError } from "@askfolio/shared";
import { toolError } from "./resolve.js";
import type { TurnTrace } from "./trace.js";

export type ToolBudgets = Pick<
  ServiceConfig,
  | "maxToolCallsPerStep"
  | "toolResultMaxBytesPerTurn"
  | "toolReadMaxLines"
  | "toolSearchMaxMatches"
  | "toolSearchTimeoutMs"
  | "toolListMaxEntries"
>;

export function toolBudgetsFromConfig(config: ToolBudgets): ToolBudgets {
  return Object.freeze({
    maxToolCallsPerStep: config.maxToolCallsPerStep,
    toolResultMaxBytesPerTurn: config.toolResultMaxBytesPerTurn,
    toolReadMaxLines: config.toolReadMaxLines,
    toolSearchMaxMatches: config.toolSearchMaxMatches,
    toolSearchTimeoutMs: config.toolSearchTimeoutMs,
    toolListMaxEntries: config.toolListMaxEntries,
  });
}

export function tooManyCalls(): ToolError {
  return toolError("too_many_calls", TOOL_ERROR_MESSAGES.too_many_calls);
}

export function budgetExhausted(): ToolError {
  return toolError("budget_exhausted", TOOL_ERROR_MESSAGES.budget_exhausted);
}

/** Counts a call; returns the refusal it gets before running, or `null` to run it. */
export function admitCall(trace: TurnTrace, budgets: ToolBudgets): ToolError | null {
  if (trace.recordCall() > budgets.maxToolCallsPerStep) return tooManyCalls();
  if (trace.budgetExhausted || trace.toolsClosed) return budgetExhausted();
  return null;
}

/** UTF-8 bytes of the JSON serialisation of a tool output. */
export function serialisedBytes(output: unknown): number {
  return Buffer.byteLength(JSON.stringify(output) ?? "", "utf8");
}

/**
 * Charges an output against the byte budget. Returns `budget_exhausted` (and sets the flag) when
 * it does not fit, in which case the output must not be returned; `null` once it is charged.
 */
export function chargeOutput(
  trace: TurnTrace,
  budgets: ToolBudgets,
  output: unknown,
): ToolError | null {
  const bytes = serialisedBytes(output);
  if (trace.resultBytes + bytes > budgets.toolResultMaxBytesPerTurn) {
    trace.markBudgetExhausted();
    return budgetExhausted();
  }
  trace.addResultBytes(bytes);
  return null;
}
