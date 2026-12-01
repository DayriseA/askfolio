// The agent's tools (docs/02-architecture.md §7, docs/05-agent-runtime.md §3, AGENTS.md rules 2
// and 4): exactly `list_files`, `search_files` and `read_file`, read only, over the scope view.
// No other tool, no shell, no network, no write. The definitions (names, descriptions, input
// schemas) are module constants, identical for every scope and request, so providers can cache
// them with the prompt prefix (docs/05 §1.3).
//
// Each `execute` receives the per-turn `ToolContext` through the AI SDK typed tool context
// (`toolsContext`, built with `agentToolsContext`). Tools never throw to the model: every failure
// is `{ error: { code, message } }` with a `ToolErrorCode`. The input the model sends is validated
// by `execute` with the schemas of `@askfolio/shared`, so an invalid one is `invalid_input` too;
// the JSON Schema the model sees is derived from the same schemas (S79).
//
// Order of one call: `too_many_calls` past the per-step cap; `budget_exhausted` once the byte
// budget ran out; input validation; the tool; the byte budget (an output that does not fit is
// replaced, so its content and touches never reach the model); the touched projects, whose first
// touch awaits `onTouch`; the `read_file` record and the matched paths; the output.
import {
  AGENT_TOOL_NAMES,
  type AgentToolName,
  type ListFilesInput,
  ListFilesInputSchema,
  type ListFilesOutput,
  notFoundMessage,
  type ReadFileInput,
  ReadFileInputSchema,
  type ReadFileOutput,
  SEARCH_MAX_COUNT_PER_FILE,
  type SearchFilesInput,
  SearchFilesInputSchema,
  type SearchFilesOutput,
  type ToolError,
} from "@askfolio/shared";
import { jsonSchema, type Tool, type ToolExecutionOptions, tool, zodSchema } from "ai";
import { type ZodType, z } from "zod";
import type { Logger } from "../logger.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import { admitCall, chargeOutput, type ToolBudgets } from "./budgets.js";
import { listFiles } from "./list-files.js";
import { readFile } from "./read-file.js";
import { parseVirtualPath, toolError } from "./resolve.js";
import type { ScopeView } from "./scope-view.js";
import { searchFiles } from "./search-files.js";
import { type ToolOutcome, TurnTrace } from "./trace.js";

export { type ToolBudgets, toolBudgetsFromConfig } from "./budgets.js";
export { type Resolved, resolvePath } from "./resolve.js";
export {
  createScopeView,
  isViewEntry,
  type ScopeView,
  type ViewProject,
  viewPathRelation,
} from "./scope-view.js";
export { ripgrepArgs } from "./search-files.js";
export { type ReadRecord, type TouchListener, TurnTrace } from "./trace.js";

/** Everything a tool call of one turn works with. */
export type ToolContext = {
  /** The pinned snapshot version; equal to `view.version`. */
  readonly version: SnapshotVersion;
  readonly view: ScopeView;
  readonly trace: TurnTrace;
  readonly budgets: ToolBudgets;
  /** Aborts the turn (visitor disconnect, turn timeout); kills a running search. */
  readonly abortSignal?: AbortSignal;
  /** Receives `tool_search_failed` (exit code and error code only, never the query). */
  readonly logger?: Pick<Logger, "warn">;
};

export function createToolContext(options: {
  readonly view: ScopeView;
  readonly budgets: ToolBudgets;
  readonly trace?: TurnTrace;
  readonly abortSignal?: AbortSignal;
  readonly logger?: Pick<Logger, "warn">;
}): ToolContext {
  return Object.freeze({
    version: options.view.version,
    view: options.view,
    trace: options.trace ?? new TurnTrace(),
    budgets: options.budgets,
    ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
}

const ToolContextSchema = z.custom<ToolContext>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    (value as Partial<ToolContext>).trace instanceof TurnTrace &&
    typeof (value as Partial<ToolContext>).view === "object" &&
    typeof (value as Partial<ToolContext>).budgets === "object",
  { message: "the agent tools need their ToolContext" },
);

export const TOOL_DESCRIPTIONS: Readonly<Record<AgentToolName, string>> = Object.freeze({
  list_files:
    'List the directories and files of your read-only file view. Paths are relative to its root: "" is the root, which holds profile/PROFILE.md and, depending on the scope, index.md and projects/<id>/ with each project\'s CARD.md and, when the project has files, its files under projects/<id>/files/. Directory paths end with "/"; files have a size in bytes. Results are paged: pass nextOffset as offset to continue.',
  search_files: `Search the text of the files of your view, for example in projects/<id>/files/ or profile/PROFILE.md. The query is literal unless regex is true. Returns matching lines with their path and line number, at most ${SEARCH_MAX_COUNT_PER_FILE} per file; narrow the search with path (a directory or a file of your view) or glob (for example "*.ts"). truncated means the results are partial.`,
  read_file:
    'Read a text file of your view, for example profile/PROFILE.md, projects/<id>/CARD.md or projects/<id>/files/README.md. Lines come numbered as "<n>| <text>"; offset is the first line (1-based) and limit the number of lines. Long lines are cut. When nextOffset is not null, pass it as offset to read on.',
});

/**
 * The model-facing input schema: the JSON Schema of the shared Zod schema, without validation by
 * the AI SDK, so that `execute` validates and an invalid input becomes `invalid_input` (S79).
 */
function modelInputSchema(schema: ZodType) {
  const derived = zodSchema(schema);
  return jsonSchema<unknown>(() => derived.jsonSchema, {
    validate: (value) => ({ success: true, value }),
  });
}

function invalidInput(error: z.ZodError): ToolError {
  const details = error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.length === 0 ? "input" : issue.path.join(".")}: ${issue.message}`)
    .join("; ");
  return toolError("invalid_input", `Invalid input. ${details}.`);
}

/** The fallback answer of an unexpected failure (a file that cannot be read, for example). */
function unexpectedFailure(input: unknown): ToolError {
  const path =
    typeof input === "object" && input !== null ? (input as { path?: unknown }).path : undefined;
  const segments = typeof path === "string" ? parseVirtualPath(path) : null;
  return toolError("not_found", notFoundMessage(segments === null ? "" : segments.join("/")));
}

function abortSignalOf(context: ToolContext, options: ToolExecutionOptions<ToolContext>) {
  const signals = [context.abortSignal, options.abortSignal].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  return signals.length <= 1 ? signals[0] : AbortSignal.any(signals);
}

async function runTool<I, O>(
  schema: ZodType<I>,
  input: unknown,
  options: ToolExecutionOptions<ToolContext>,
  implementation: (input: I, context: ToolContext) => Promise<ToolOutcome<O>>,
): Promise<O | ToolError> {
  const context = options.context;
  try {
    const refused = admitCall(context.trace, context.budgets);
    if (refused !== null) return refused;
    const parsed = schema.safeParse(input);
    const outcome: ToolOutcome<O> = parsed.success
      ? await implementation(parsed.data, context)
      : { output: invalidInput(parsed.error) };
    const overBudget = chargeOutput(context.trace, context.budgets, outcome.output);
    if (overBudget !== null) return overBudget;
    for (const project of outcome.touches ?? []) await context.trace.touch(project);
    if (outcome.read !== undefined) context.trace.recordRead(outcome.read);
    if (outcome.matched !== undefined) context.trace.recordMatches(outcome.matched);
    return outcome.output;
  } catch {
    return unexpectedFailure(input);
  }
}

export const listFilesTool: Tool<unknown, ListFilesOutput | ToolError, ToolContext> = tool({
  description: TOOL_DESCRIPTIONS.list_files,
  inputSchema: modelInputSchema(ListFilesInputSchema),
  contextSchema: ToolContextSchema,
  execute: (input, options) =>
    runTool(ListFilesInputSchema, input, options, (parsed: ListFilesInput, context) =>
      listFiles(context.view, parsed, context.budgets.toolListMaxEntries),
    ),
});

export const searchFilesTool: Tool<unknown, SearchFilesOutput | ToolError, ToolContext> = tool({
  description: TOOL_DESCRIPTIONS.search_files,
  inputSchema: modelInputSchema(SearchFilesInputSchema),
  contextSchema: ToolContextSchema,
  execute: (input, options) =>
    runTool(SearchFilesInputSchema, input, options, (parsed: SearchFilesInput, context) => {
      const signal = abortSignalOf(context, options);
      return searchFiles(context.view, parsed, {
        maxMatches: context.budgets.toolSearchMaxMatches,
        timeoutMs: context.budgets.toolSearchTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
        ...(context.logger === undefined ? {} : { logger: context.logger }),
      });
    }),
});

export const readFileTool: Tool<unknown, ReadFileOutput | ToolError, ToolContext> = tool({
  description: TOOL_DESCRIPTIONS.read_file,
  inputSchema: modelInputSchema(ReadFileInputSchema),
  contextSchema: ToolContextSchema,
  execute: (input, options) =>
    runTool(ReadFileInputSchema, input, options, (parsed: ReadFileInput, context) =>
      readFile(context.view, parsed, context.budgets.toolReadMaxLines),
    ),
});

/** The agent's tool set: the three tools and nothing else (rule 2). */
export const AGENT_TOOLS = Object.freeze({
  list_files: listFilesTool,
  search_files: searchFilesTool,
  read_file: readFileTool,
}) satisfies Readonly<Record<AgentToolName, unknown>>;

/** The `toolsContext` of a `streamText` or `generateText` call: one context for every tool. */
export function agentToolsContext(context: ToolContext): Record<AgentToolName, ToolContext> {
  return Object.fromEntries(AGENT_TOOL_NAMES.map((name) => [name, context])) as Record<
    AgentToolName,
    ToolContext
  >;
}
