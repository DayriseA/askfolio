// PDF text extraction in a fresh child process (docs/09-job-offer-analysis.md §2, docs/06 §4.6,
// T3, T12; AGENTS.md rule 9). One child per document, never reused:
//
//   child_process.fork(extractor, [], {
//     execArgv: ["--max-old-space-size=<ASKFOLIO_PDF_MAX_MEMORY_MB>", "--permission",
//                "--allow-fs-read=<extractor dir>", "--allow-fs-read=<pdf.js build dir>",
//                "--disallow-code-generation-from-strings"],
//     serialization: "advanced", env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"] })
//
// - The empty `env` keeps every secret (LLM, judge, Turnstile, session, state store) out of the
//   child; its standard streams are not connected, so nothing it prints reaches a log.
// - The permission model (Node 26: `--permission`, checked against `node --help`) limits the
//   child to reading its own module directory and the pdf.js build: no write anywhere, no child
//   process, no worker thread, no addon, no network (`--allow-net` is not given). The child holds
//   no network code anyway; the bytes travel over IPC and nothing is written to disk.
// - The bytes go over IPC with `maxPages` and `maxChars`; the child answers one `ExtractReply`.
// - `SIGKILL` after `ASKFOLIO_PDF_TIMEOUT_MS`. The heap flag does not bound array buffers (a
//   decompression bomb inflates into them), so on Linux the parent also reads the child's resident
//   set from `/proc/<pid>/status` every `PDF_WORKER_RSS_CHECK_INTERVAL_MS` and kills it past the
//   heap ceiling plus `PDF_WORKER_RSS_OVERHEAD_MB`.
// - A `false` reply, a timeout, a crash, an out-of-memory exit or a reply of another shape is a
//   failure; the route answers `422 document_unreadable` for every one of them.
import { type ChildProcess, type ForkOptions, fork as forkChild } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PDF_WORKER_RSS_CHECK_INTERVAL_MS, PDF_WORKER_RSS_OVERHEAD_MB } from "@askfolio/shared";

/** What the parent sends the child, once. */
export type ExtractRequest = {
  readonly bytes: Uint8Array;
  readonly maxPages: number;
  readonly maxChars: number;
  /** File URL of `pdfjs-dist/legacy/build/pdf.mjs`. */
  readonly pdfjsUrl: string;
  /** File URL of `pdfjs-dist/legacy/build/pdf.worker.mjs`. */
  readonly workerUrl: string;
};

/** What the child answers, once (docs/09 §2). */
export type ExtractReply =
  | {
      readonly ok: true;
      readonly text: string;
      readonly pages: number;
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly reason: "encrypted" | "too_many_pages" | "parse_error" };

/** Why an extraction failed: the child's reason, or what the parent saw. */
export type ExtractFailure =
  | Extract<ExtractReply, { ok: false }>["reason"]
  | "timeout"
  | "memory"
  | "crash"
  | "invalid_reply"
  | "aborted";

export type ExtractOutcome =
  | Extract<ExtractReply, { ok: true }>
  | { readonly ok: false; readonly reason: ExtractFailure };

export type ForkFunction = (
  modulePath: string,
  args: readonly string[],
  options: ForkOptions,
) => ChildProcess;

/** Reads the resident set of a process in bytes; `null` when the platform cannot tell. */
export type RssReader = (pid: number) => Promise<number | null>;

export type PdfWorkerOptions = {
  readonly maxPages: number;
  readonly maxChars: number;
  readonly timeoutMs: number;
  /** `ASKFOLIO_PDF_MAX_MEMORY_MB`: the child's heap ceiling. */
  readonly maxMemoryMb: number;
  /** Resident-set ceiling; heap ceiling + `PDF_WORKER_RSS_OVERHEAD_MB` by default. */
  readonly rssLimitBytes?: number;
  /** The child's module; `extractor.ts` (sources) or `extractor.js` (build) by default (tests). */
  readonly extractor?: string;
  /** `child_process.fork` (tests spy on it). */
  readonly fork?: ForkFunction;
  /** The resident-set reader; `/proc/<pid>/status` by default. */
  readonly readRss?: RssReader;
  /** Aborts the extraction (the client went away): the child is killed. */
  readonly signal?: AbortSignal;
};

const MIB = 1024 * 1024;

/** The child's module next to this one: TypeScript under the test runner, JavaScript once built. */
export const EXTRACTOR_PATH = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "./extractor.ts" : "./extractor.js", import.meta.url),
);

type PdfJsFiles = { readonly pdfjs: string; readonly worker: string; readonly dir: string };
let pdfjsFiles: PdfJsFiles | undefined;

/** The real paths of the pdf.js Node build (resolved once). */
export function pdfJsFiles(): PdfJsFiles {
  if (pdfjsFiles === undefined) {
    const require = createRequire(import.meta.url);
    const pdfjs = realpathSync(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"));
    const worker = realpathSync(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"));
    pdfjsFiles = Object.freeze({ pdfjs, worker, dir: dirname(pdfjs) });
  }
  return pdfjsFiles;
}

/** The fork arguments of one extraction child (docs/09 §2). */
export function workerForkArguments(
  extractor: string,
  maxMemoryMb: number,
): { readonly args: readonly string[]; readonly options: ForkOptions } {
  const files = pdfJsFiles();
  return {
    args: [],
    options: {
      execArgv: [
        `--max-old-space-size=${maxMemoryMb}`,
        "--permission",
        `--allow-fs-read=${dirname(realpathSync(extractor))}`,
        `--allow-fs-read=${files.dir}`,
        "--disallow-code-generation-from-strings",
      ],
      serialization: "advanced",
      env: {},
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  };
}

const VM_RSS = /^VmRSS:\s+(\d+) kB$/m;

/** `/proc/<pid>/status` `VmRSS`, in bytes; `null` off Linux or once the process is gone. */
export const procRss: RssReader = async (pid) => {
  if (process.platform !== "linux") return null;
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    const match = VM_RSS.exec(status);
    return match === null ? null : Number(match[1]) * 1024;
  } catch {
    return null;
  }
};

const REPLY_REASONS: ReadonlySet<string> = new Set(["encrypted", "too_many_pages", "parse_error"]);

/** The child's reply, checked: the child parsed hostile input, so its answer is not trusted. */
export function checkReply(message: unknown, options: PdfWorkerOptions): ExtractOutcome {
  if (typeof message !== "object" || message === null)
    return { ok: false, reason: "invalid_reply" };
  const reply = message as Record<string, unknown>;
  if (reply.ok === false) {
    return typeof reply.reason === "string" && REPLY_REASONS.has(reply.reason)
      ? { ok: false, reason: reply.reason as ExtractFailure }
      : { ok: false, reason: "invalid_reply" };
  }
  const { text, pages, truncated } = reply;
  if (
    reply.ok !== true ||
    typeof text !== "string" ||
    // At most `maxChars` code points, hence at most twice as many code units.
    text.length > options.maxChars * 2 ||
    typeof pages !== "number" ||
    !Number.isInteger(pages) ||
    pages < 1 ||
    pages > options.maxPages ||
    typeof truncated !== "boolean"
  ) {
    return { ok: false, reason: "invalid_reply" };
  }
  return { ok: true, text, pages, truncated };
}

/**
 * Extracts the text of one PDF in a new child process; never throws. The caller drops `bytes`
 * once it returns.
 */
export function extractPdfText(
  bytes: Uint8Array,
  options: PdfWorkerOptions,
): Promise<ExtractOutcome> {
  const extractor = options.extractor ?? EXTRACTOR_PATH;
  const fork = options.fork ?? forkChild;
  const readRss = options.readRss ?? procRss;
  const rssLimit =
    options.rssLimitBytes ?? (options.maxMemoryMb + PDF_WORKER_RSS_OVERHEAD_MB) * MIB;

  return new Promise<ExtractOutcome>((resolve) => {
    if (options.signal?.aborted === true) {
      resolve({ ok: false, reason: "aborted" });
      return;
    }
    let child: ChildProcess;
    try {
      const { args, options: forkOptions } = workerForkArguments(extractor, options.maxMemoryMb);
      child = fork(extractor, args, forkOptions);
    } catch {
      resolve({ ok: false, reason: "crash" });
      return;
    }

    let settled = false;
    let reply: ExtractOutcome | null = null;
    let killReason: ExtractFailure | null = null;
    let checking = false;

    const kill = (reason: ExtractFailure): void => {
      if (killReason !== null || child.exitCode !== null) return;
      killReason = reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => kill("timeout"), options.timeoutMs);
    const watchdog = setInterval(() => {
      const pid = child.pid;
      if (checking || pid === undefined) return;
      checking = true;
      readRss(pid)
        .then((rss) => {
          if (rss !== null && rss > rssLimit) kill("memory");
        })
        .finally(() => {
          checking = false;
        });
    }, PDF_WORKER_RSS_CHECK_INTERVAL_MS);
    const onAbort = (): void => kill("aborted");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (outcome: ExtractOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    child.once("message", (message: unknown) => {
      reply = checkReply(message, options);
    });
    child.once("error", () => {
      // A spawn failure, or a failed `send`: the child cannot extract anything.
      kill("crash");
      if (child.exitCode !== null || child.pid === undefined)
        finish({ ok: false, reason: "crash" });
    });
    child.once("exit", () => {
      if (killReason !== null) finish({ ok: false, reason: killReason });
      else finish(reply ?? { ok: false, reason: "crash" });
    });

    const request: ExtractRequest = {
      bytes,
      maxPages: options.maxPages,
      maxChars: options.maxChars,
      pdfjsUrl: pathToFileURL(pdfJsFiles().pdfjs).href,
      workerUrl: pathToFileURL(pdfJsFiles().worker).href,
    };
    try {
      child.send(request, (error) => {
        if (error !== null) kill("crash");
      });
    } catch {
      kill("crash");
    }
  });
}
