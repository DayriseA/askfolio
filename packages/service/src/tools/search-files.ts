// `search_files` (docs/05-agent-runtime.md §3.3, docs/06 T13 and §13): ripgrep as a subprocess.
// `spawn("rg", args)` without a shell, `cwd` the pinned version directory, exactly the flags of
// §3.3; the query follows `-e` and the roots follow `--`, so neither can be read as a flag, and
// `--pcre2`, `--engine` and `--follow` are never passed: the default engine has no backtracking
// and symbolic links are not followed. The roots are the view's allowed roots intersected with
// `path`, as relative paths, never a directory holding a `meta.json`.
//
// The service reads `--json` output line by line and keeps `match` messages. The process is
// killed with `SIGKILL` at `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` matches, after
// `ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS`, past `SEARCH_MAX_OUTPUT_BYTES` of output, or when the turn is
// aborted; the result is then partial (`truncated: true` and a `note`). A file that reached
// ripgrep's `--max-count` (`SEARCH_MAX_COUNT_PER_FILE`) also makes the result partial, with its own
// note: a file with exactly the cap is reported too (D9). Every returned path
// is resolved again through the view (defence in depth). A pattern ripgrep cannot compile is
// `invalid_pattern`; any other failure to search is `search_timeout`.
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  SEARCH_DFA_SIZE_LIMIT,
  SEARCH_MAX_COUNT_PER_FILE,
  SEARCH_MAX_FILESIZE,
  SEARCH_MAX_OUTPUT_BYTES,
  SEARCH_REGEX_SIZE_LIMIT,
  SEARCH_TEXT_MAX_CHARS,
  SEARCH_THREADS,
  type SearchFilesInput,
  type SearchFilesOutput,
  type SearchMatch,
  TOOL_ERROR_MESSAGES,
} from "@askfolio/shared";
import type { Logger } from "../logger.js";
import { cutCodePoints } from "./read-file.js";
import { isToolError, locatedFields, resolvePath, toolError } from "./resolve.js";
import { isInsideFiles, rootsWithin, type ScopeView, type ViewProject } from "./scope-view.js";
import type { ToolOutcome } from "./trace.js";

/** The ripgrep binary, found on `PATH` (in the generic image and the development container). */
export const RIPGREP_COMMAND = "rg";

export type SearchOptions = {
  readonly maxMatches: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly logger?: Pick<Logger, "warn">;
};

/** The argument array of docs/05 §3.3, for a query and its roots (relative paths). */
export function ripgrepArgs(input: SearchFilesInput, roots: readonly string[]): string[] {
  return [
    "--json",
    "--no-config",
    "--no-messages",
    "--no-ignore",
    "--hidden",
    "--line-number",
    "--max-count",
    String(SEARCH_MAX_COUNT_PER_FILE),
    "--max-filesize",
    SEARCH_MAX_FILESIZE,
    "--threads",
    String(SEARCH_THREADS),
    "--regex-size-limit",
    SEARCH_REGEX_SIZE_LIMIT,
    "--dfa-size-limit",
    SEARCH_DFA_SIZE_LIMIT,
    ...(input.regex === true ? [] : ["--fixed-strings"]),
    ...(input.caseSensitive === true ? [] : ["--ignore-case"]),
    ...(input.glob === undefined ? [] : ["--glob", input.glob]),
    "-e",
    input.query,
    "--",
    ...roots,
  ];
}

type StopReason = "matches" | "timeout" | "output" | "abort";

type RawMatch = { readonly path: string; readonly line: number; readonly text: string };

type RunResult = {
  readonly matches: RawMatch[];
  readonly stopped: StopReason | null;
  readonly exitCode: number | null;
  /** The signal that ended the process, when the service did not stop it. */
  readonly signal: NodeJS.Signals | null;
  readonly sawSummary: boolean;
  readonly spawnError: string | null;
};

/** `{ text }` or `{ bytes }` (base64, for data that is not valid UTF-8) of a `--json` message. */
function dataText(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const { text, bytes } = value as { text?: unknown; bytes?: unknown };
  if (typeof text === "string") return text;
  if (typeof bytes === "string")
    return new TextDecoder("utf-8").decode(Buffer.from(bytes, "base64"));
  return null;
}

function parseMatch(data: unknown): RawMatch | null {
  if (typeof data !== "object" || data === null) return null;
  const { path, lines, line_number: line } = data as Record<string, unknown>;
  const pathText = dataText(path);
  const lineText = dataText(lines);
  if (pathText === null || lineText === null || typeof line !== "number") return null;
  return { path: pathText, line, text: lineText };
}

function runRipgrep(args: string[], cwd: string, options: SearchOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const matches: RawMatch[] = [];
    let stopped: StopReason | null = null;
    let sawSummary = false;
    let spawnError: string | null = null;
    let outputBytes = 0;
    let pending = "";
    const decoder = new StringDecoder("utf8");

    const child = spawn(RIPGREP_COMMAND, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      // No environment: no secret reaches the child, and `--no-config` already ignores
      // `RIPGREP_CONFIG_PATH`. Without `PATH`, `rg` is found on the default search path.
      env: {},
      windowsHide: true,
    });
    const stop = (reason: StopReason) => {
      if (stopped !== null) return;
      stopped = reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const onAbort = () => stop("abort");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const handleLine = (line: string) => {
      if (stopped !== null || line === "") return;
      let message: { type?: unknown; data?: unknown };
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        return;
      }
      if (message.type === "summary") sawSummary = true;
      if (message.type !== "match") return;
      const match = parseMatch(message.data);
      if (match === null) return;
      matches.push(match);
      if (matches.length >= options.maxMatches) stop("matches");
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped !== null) return;
      outputBytes += chunk.length;
      if (outputBytes > SEARCH_MAX_OUTPUT_BYTES) {
        stop("output");
        return;
      }
      pending += decoder.write(chunk);
      let newline = pending.indexOf("\n");
      while (newline !== -1 && stopped === null) {
        handleLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
    });
    // Diagnostics are drained so the process never blocks on a full pipe, and never kept.
    child.stderr.resume();
    child.on("error", (error: NodeJS.ErrnoException) => {
      spawnError = typeof error.code === "string" ? error.code : error.name;
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (stopped === null) handleLine(pending + decoder.end());
      resolve({ matches, stopped, exitCode: code, signal, sawSummary, spawnError });
    });
    if (options.signal?.aborted === true) stop("abort");
  });
}

function matchText(text: string): string {
  const line = text.replace(/\r?\n$/, "");
  const cut = cutCodePoints(line, SEARCH_TEXT_MAX_CHARS);
  return cut.cut ? `${cut.text}…` : cut.text;
}

/** The note of a search none of whose stops fired, but where a file reached the per-file cap. */
export const FILE_CAP_NOTE = `At most ${SEARCH_MAX_COUNT_PER_FILE} matches per file are returned, and a file reached that number: it may hold more. Narrow the query, or read the file.`;

function noteFor(reason: StopReason, options: SearchOptions): string {
  switch (reason) {
    case "matches":
      return `Search stopped after ${options.maxMatches} matches; results are partial. Narrow the query, path or glob.`;
    case "timeout":
      return `Search stopped after ${options.timeoutMs} ms; results are partial.`;
    case "output":
      return "Search stopped: the matched lines are too large; results are partial. Narrow the query, path or glob.";
    case "abort":
      return "Search cancelled; results are partial.";
  }
}

export async function searchFiles(
  view: ScopeView,
  input: SearchFilesInput,
  options: SearchOptions,
): Promise<ToolOutcome<SearchFilesOutput>> {
  const resolved = await resolvePath(view, input.path ?? "");
  if (isToolError(resolved)) return { output: resolved };
  const roots = resolved.synthetic
    ? rootsWithin(view, resolved.segments).map((root) => root.join("/"))
    : [resolved.virtual];
  if (roots.length === 0) return { output: { matches: [], truncated: false } };

  const run = await runRipgrep(ripgrepArgs(input, roots), view.version.dir, options);
  // Killed by a signal the service did not send (out of memory, a crash): the results are not
  // trustworthy, whatever was read.
  if (run.stopped === null && run.signal !== null) {
    options.logger?.warn(
      { event: "tool_search_failed", signal: run.signal },
      "search_files: ripgrep was killed",
    );
    return { output: toolError("search_timeout", TOOL_ERROR_MESSAGES.search_failed) };
  }
  if (run.stopped === null && run.matches.length === 0) {
    if (run.spawnError !== null || (run.exitCode === 2 && !run.sawSummary)) {
      if (run.spawnError === null && input.regex === true) {
        return { output: toolError("invalid_pattern", TOOL_ERROR_MESSAGES.invalid_pattern) };
      }
      options.logger?.warn(
        { event: "tool_search_failed", exitCode: run.exitCode, errorCode: run.spawnError },
        "search_files: ripgrep failed",
      );
      return { output: toolError("search_timeout", TOOL_ERROR_MESSAGES.search_failed) };
    }
  }

  // Defence in depth: every path ripgrep printed is resolved again and must stay under a root.
  const matches: SearchMatch[] = [];
  const touches = new Map<string, ViewProject>();
  for (const raw of run.matches) {
    const checked = await resolvePath(view, raw.path);
    if (isToolError(checked) || checked.type !== "file" || checked.synthetic) continue;
    if (!roots.some((root) => checked.virtual === root || checked.virtual.startsWith(`${root}/`))) {
      continue;
    }
    matches.push({
      path: checked.virtual,
      ...locatedFields(checked.project),
      line: raw.line,
      text: matchText(raw.text),
    });
    if (checked.project !== undefined && isInsideFiles(checked.segments)) {
      touches.set(checked.project.id, checked.project);
    }
  }
  // A file that reached `--max-count` may hold more matches than were returned (D9): reported as
  // partial. Conservative: a file with exactly the cap is reported too, since ripgrep does not say
  // whether it stopped.
  const perFile = new Map<string, number>();
  for (const match of matches) perFile.set(match.path, (perFile.get(match.path) ?? 0) + 1);
  const fileCapped = [...perFile.values()].some((count) => count >= SEARCH_MAX_COUNT_PER_FILE);
  const note =
    run.stopped !== null ? noteFor(run.stopped, options) : fileCapped ? FILE_CAP_NOTE : undefined;
  return {
    output: {
      matches,
      truncated: run.stopped !== null || fileCapped,
      ...(note === undefined ? {} : { note }),
    },
    touches: [...touches.values()],
    matched: matches.map((match) => match.path),
  };
}
