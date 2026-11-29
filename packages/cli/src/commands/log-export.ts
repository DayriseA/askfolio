// `askfolio log export [--format json|csv]` (docs/07-maintainer-cli.md §2.8): reads the question
// log from the Convex deployment at `ASKFOLIO_STATE_URL` with `ASKFOLIO_STATE_SECRET`, page by
// page through `question_log.exportPage` (src/log-export/pager.ts), and writes it to stdout as
// one JSON array or as CSV, each page written before the next one is requested. No workspace, no
// LLM key, no write call. Nothing reaches stdout before the first page has arrived, so a refused
// secret or an unreachable deployment leaves stdout empty; a failure after the first page leaves
// what was written, and the exit code and the message say the output is incomplete; a reader
// that closes the pipe (`EPIPE`) ends the export quietly. Row content is untrusted visitor input:
// it is written to stdout as data and never logged.
import { type CliConfig, LOG_EXPORT_CALL_TIMEOUT_MS, type QuestionLogRow } from "@askfolio/shared";
import {
  createHttpCaller,
  isStateFunctionError,
  isStateUnavailableError,
  QUESTION_LOG_COLUMNS,
  type StateCaller,
  type StateUnavailableReason,
} from "@askfolio/state";
import type { CliContext } from "../environment.js";
import { CliError, usageError } from "../errors.js";
import { CSV_HEADER, csvRecord } from "../log-export/csv.js";
import { questionLogPages, UnexpectedPageError } from "../log-export/pager.js";
import { type Output, ownStreamErrors, type TextSink } from "../output.js";

export const LOG_EXPORT_FORMATS = ["json", "csv"] as const;
export type LogExportFormat = (typeof LOG_EXPORT_FORMATS)[number];

/** Services a test injects in place of the HTTP caller or the network. */
export type LogExportServices = {
  /** The caller of the Convex functions; `createHttpCaller` at `ASKFOLIO_STATE_URL` otherwise. */
  readonly stateCaller?: StateCaller;
  /** The `fetch` of the HTTP caller; the global `fetch` otherwise. */
  readonly stateFetch?: typeof globalThis.fetch;
};

export type LogExportOptions = { readonly format: string | undefined };

/** The value of `--format`: `json` (default) or `csv`; a usage error otherwise. */
export function logExportFormat(value: string | undefined): LogExportFormat {
  if (value === undefined) return "json";
  if ((LOG_EXPORT_FORMATS as readonly string[]).includes(value)) return value as LogExportFormat;
  throw usageError(`--format must be json or csv, got ${JSON.stringify(value)}`);
}

/** Text chunks of one format: before the first page, for each page, after the last one. */
type FormatWriter = {
  start(): string;
  page(rows: readonly QuestionLogRow[]): string;
  end(): string;
};

function csvWriter(): FormatWriter {
  return { start: () => CSV_HEADER, page: (rows) => rows.map(csvRecord).join(""), end: () => "" };
}

/** A JSON array, one row object per line, keys in `QUESTION_LOG_COLUMNS` order. */
function jsonWriter(): FormatWriter {
  let written = 0;
  return {
    start: () => "[",
    page: (rows) =>
      rows
        .map((row) => {
          const separator = written === 0 ? "\n  " : ",\n  ";
          written += 1;
          // Every column; an optional one a row does not have is `null`.
          const ordered = Object.fromEntries(QUESTION_LOG_COLUMNS.map((c) => [c, row[c] ?? null]));
          return `${separator}${JSON.stringify(ordered)}`;
        })
        .join(""),
    end: () => (written === 0 ? "]\n" : "\n]\n"),
  };
}

type EventSink = TextSink & {
  on(event: string, listener: (error?: unknown) => void): unknown;
  once(event: string, listener: (error?: unknown) => void): unknown;
  off(event: string, listener: (error?: unknown) => void): unknown;
};

function isEventSink(sink: TextSink): sink is EventSink {
  const events = sink as Partial<EventSink>;
  return (
    typeof events.on === "function" &&
    typeof events.once === "function" &&
    typeof events.off === "function"
  );
}

/**
 * Writes the export to stdout. When stdout is a stream that asks the writer to wait (`write`
 * returned `false`), the next chunk waits for `drain`, so a slow reader never makes the export
 * buffer the whole log. A closed stream or a stream error stops the export, and nothing more is
 * written: `EPIPE` (the reader closed the pipe, as `head` does) or a `close` without an error ends
 * it quietly, any other error fails it.
 */
class StdoutWriter {
  readonly #sink: TextSink;
  #error: unknown = null;
  #closed = false;

  constructor(sink: TextSink) {
    this.#sink = sink;
    // Kept for the rest of the process: an error of the last chunk can arrive after the export.
    // From here the exporter owns the errors of the stream: the listener of the run leaves them
    // to it (`ownStreamErrors`), until another run of the same process takes the stream back.
    if (isEventSink(sink)) {
      ownStreamErrors(sink);
      sink.on("error", (error) => this.#record(error));
      sink.on("close", () => {
        this.#closed = true;
      });
    }
  }

  /** Whether the stream failed or closed; nothing more is written then. */
  get stopped(): boolean {
    return this.#error !== null || this.#closed;
  }

  /** Whether the reader closed the pipe: `EPIPE`, or a `close` without an error. */
  get closedByReader(): boolean {
    if (this.#error === null) return this.#closed;
    return (this.#error as { code?: unknown }).code === "EPIPE";
  }

  get error(): unknown {
    return this.#error;
  }

  async write(chunk: string): Promise<void> {
    if (chunk === "" || this.stopped || this.#sink.write(chunk) !== false) return;
    const sink = this.#sink;
    if (!isEventSink(sink)) return;
    await new Promise<void>((resolve) => {
      const done = (error?: unknown): void => {
        sink.off("drain", done);
        sink.off("close", closed);
        sink.off("error", done);
        this.#record(error);
        resolve();
      };
      const closed = (): void => {
        this.#closed = true;
        done();
      };
      sink.once("drain", done);
      sink.once("close", closed);
      sink.once("error", done);
    });
  }

  #record(error: unknown): void {
    if (error !== undefined && this.#error === null) this.#error = error;
  }
}

const UNAVAILABLE: Readonly<Record<StateUnavailableReason, string>> = {
  unauthorized:
    "refused ASKFOLIO_STATE_SECRET (state_unauthorized): use the value of ASKFOLIO_STATE_SECRET set in the deployment's environment",
  timeout: `did not answer within ${LOG_EXPORT_CALL_TIMEOUT_MS / 1000} s`,
  transport: "could not be reached (connection error or HTTP 5xx)",
  refused:
    "refused the call (no question_log.exportPage function on this deployment, or a plan limit reached)",
};

/** The exit-9 or exit-1 error of a failed page; never the arguments, the secret or row content. */
function exportError(error: unknown, origin: string, incomplete: boolean): unknown {
  const suffix = incomplete ? "; the output written to stdout is incomplete" : "";
  if (isStateUnavailableError(error)) {
    return new CliError(
      "state_unreachable",
      `the state store at ${origin} ${UNAVAILABLE[error.reason]}${suffix}`,
    );
  }
  if (error instanceof UnexpectedPageError) {
    return new CliError(
      "internal_error",
      `question_log.exportPage on ${origin} returned a page of an unexpected shape${suffix}`,
    );
  }
  if (isStateFunctionError(error)) {
    return new CliError(
      "internal_error",
      `question_log.exportPage on ${origin} failed (${error.reason})${suffix}`,
    );
  }
  return error;
}

export async function logExport(
  context: CliContext,
  config: CliConfig<"log export">,
  options: LogExportOptions,
  output: Output,
  services: LogExportServices = {},
): Promise<void> {
  const format = logExportFormat(options.format);
  const origin = new URL(config.stateUrl).origin;
  const caller =
    services.stateCaller ??
    createHttpCaller({
      url: config.stateUrl,
      timeoutMs: LOG_EXPORT_CALL_TIMEOUT_MS,
      ...(services.stateFetch === undefined ? {} : { fetch: services.stateFetch }),
    });
  const writer = format === "csv" ? csvWriter() : jsonWriter();
  const stdout = new StdoutWriter(context.stdout);
  let pages = 0;
  let rows = 0;
  try {
    for await (const page of questionLogPages(caller, config.stateSecret)) {
      if (pages === 0) await stdout.write(writer.start());
      pages += 1;
      rows += page.length;
      output.debug(`log export: page ${pages}, ${page.length} rows`);
      await stdout.write(writer.page(page));
      if (stdout.stopped) break;
    }
  } catch (error) {
    throw exportError(error, origin, pages > 0);
  }
  if (pages === 0) await stdout.write(writer.start());
  await stdout.write(writer.end());
  if (stdout.closedByReader) {
    output.debug(`log export: stdout closed by its reader after ${pages} pages, export stopped`);
    return;
  }
  if (stdout.stopped) throw stdout.error;
  output.debug(`log export: ${rows} rows in ${pages} pages from ${origin}`);
}
