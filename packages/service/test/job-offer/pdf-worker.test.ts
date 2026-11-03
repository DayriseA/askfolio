// The PDF worker (docs/09 §2, docs/06 §4.6, §13 "PDF worker", T3, T12; acceptance criteria 1 and
// 2 of task 21): one fresh child per document, forked with an empty environment, the heap flag and
// the permission model; text extraction of the fixtures; encrypted, over-long, malformed and
// hostile documents refused; a child that hangs, spins, fills memory or crashes is killed or
// reported, and the main process is unaffected. Nothing is written to disk by the parent or the
// child (fs spies in this process, a watch on the temporary directory, and the child's sandbox).
import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { PDF_WORKER_RSS_OVERHEAD_MB } from "@askfolio/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkReply,
  type ExtractOutcome,
  extractPdfText,
  type ForkFunction,
  type PdfWorkerOptions,
  pdfJsFiles,
  procRss,
  workerForkArguments,
} from "../../src/job-offer/pdf-worker.js";
import { PDF_MARKER, pdfFixture, watchDiskWrites, workerFixture } from "./helpers.js";

const MIB = 1024 * 1024;
const DEFAULTS = { maxPages: 20, maxChars: 30_000, timeoutMs: 10_000, maxMemoryMb: 128 } as const;

/**
 * The test timeout of at most `count` real extractions in a row (task 28d). Each child starts Node
 * and compiles about 3.5 MB of pdf.js: about 0.25 s alone, up to 2.5 s each when whole suites run
 * in parallel under CPU load, past Vitest's 5 s default for a test of two or three children. Every
 * extraction ends by its own `SIGKILL` at `timeoutMs`, so this timeout never fires before the code
 * under test decides: a fork slower than `timeoutMs` fails on its `timeout` outcome instead.
 */
function forks(count: number, timeoutMs: number = DEFAULTS.timeoutMs): { timeout: number } {
  return { timeout: count * timeoutMs + 5_000 };
}

type Forked = {
  readonly modulePath: string;
  readonly args: readonly string[];
  readonly child: ChildProcess;
};

/** `fork`, recording every call and its child; `probe` receives the raw messages of the child. */
function recordingFork(probe?: (message: unknown) => void): {
  fork: ForkFunction;
  forks: Forked[];
  options: Parameters<ForkFunction>[2][];
} {
  const forks: Forked[] = [];
  const options: Parameters<ForkFunction>[2][] = [];
  return {
    forks,
    options,
    fork: (modulePath, args, forkOptions) => {
      options.push(forkOptions);
      const child = fork(modulePath, [...args], forkOptions);
      if (probe !== undefined) child.on("message", probe);
      forks.push({ modulePath, args, child });
      return child;
    },
  };
}

async function extract(name: string, options: Partial<PdfWorkerOptions> = {}) {
  return extractPdfText(await pdfFixture(name), { ...DEFAULTS, ...options });
}

const disk = watchDiskWrites();

beforeAll(() => disk.start());

afterAll(() => {
  // Rule 9: no PDF byte, no extracted text ever reached the disk.
  expect(disk.stop()).toEqual({ writes: [], created: [] });
  expect(existsSync(workerFixture("probe-output.txt"))).toBe(false);
});

describe("fork arguments", forks(2), () => {
  it("forks the extractor with env {}, the heap flag and the permission model, nothing to write with", () => {
    const { args, options } = workerForkArguments(workerFixture("hang.mjs"), 96);
    expect(args).toEqual([]);
    expect(options.env).toEqual({});
    expect(options.serialization).toBe("advanced");
    expect(options.stdio).toEqual(["ignore", "ignore", "ignore", "ipc"]);
    const execArgv = options.execArgv ?? [];
    expect(execArgv).toContain("--max-old-space-size=96");
    expect(execArgv).toContain("--permission");
    expect(execArgv).toContain("--disallow-code-generation-from-strings");
    expect(execArgv).toContain(`--allow-fs-read=${pdfJsFiles().dir}`);
    expect(execArgv.filter((flag) => flag.startsWith("--allow-"))).toHaveLength(2);
    for (const forbidden of [
      "--allow-fs-write",
      "--allow-child-process",
      "--allow-worker",
      "--allow-net",
      "--allow-addons",
      "--allow-wasi",
    ]) {
      expect(execArgv.some((flag) => flag.startsWith(forbidden))).toBe(false);
    }
  });

  it("uses a new child for every document, with exactly those arguments", async () => {
    const recorded = recordingFork();
    const bytes = await pdfFixture("offer.pdf");
    const first = await extractPdfText(bytes, { ...DEFAULTS, fork: recorded.fork });
    const second = await extractPdfText(bytes, { ...DEFAULTS, fork: recorded.fork });
    expect(first.ok && second.ok).toBe(true);
    expect(recorded.forks).toHaveLength(2);
    const [a, b] = recorded.forks as [Forked, Forked];
    expect(a.child.pid).not.toBe(b.child.pid);
    expect(a.args).toEqual([]);
    for (const options of recorded.options) {
      expect(options.env).toEqual({});
      expect(options.execArgv).toContain(`--max-old-space-size=${DEFAULTS.maxMemoryMb}`);
      expect(options.execArgv).toContain("--permission");
    }
    // Each child exited after its one reply.
    expect(a.child.exitCode).toBe(0);
    expect(b.child.exitCode).toBe(0);
  });

  it("gives the child no secret, no write, no process, no worker and no network", async () => {
    vi.stubEnv("ASKFOLIO_LLM_API_KEY", "secret-llm-key-0123456789");
    let probe: Record<string, unknown> | undefined;
    const recorded = recordingFork((message) => {
      probe = (message as { probe?: Record<string, unknown> }).probe;
    });
    const outcome = await extractPdfText(new Uint8Array(4096), {
      ...DEFAULTS,
      extractor: workerFixture("probe.mjs"),
      fork: recorded.fork,
    });
    expect(outcome).toEqual({ ok: false, reason: "parse_error" });
    expect(probe).toBeDefined();
    // Node removes its IPC variables at startup: the environment is empty.
    expect(probe?.env).toEqual([]);
    expect(probe?.bytes).toBe(4096);
    expect(probe?.write).toBe("ERR_ACCESS_DENIED");
    expect(probe?.writeOwnDir).toBe("ERR_ACCESS_DENIED");
    expect(probe?.spawn).toBe("ERR_ACCESS_DENIED");
    expect(probe?.net).toBe("ERR_ACCESS_DENIED");
    expect(probe?.netPermission).toBe(false);
    expect(probe?.fsWrite).toBe(false);
    expect(probe?.childProcess).toBe(false);
    expect(probe?.worker).toBe(false);
  });
});

describe("text extraction", forks(3), () => {
  it("extracts the text of a two-page offer, one line per text line", async () => {
    const outcome = await extract("offer.pdf");
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pages).toBe(2);
    expect(outcome.truncated).toBe(false);
    expect(outcome.text).toContain(`Reference ${PDF_MARKER}\n`);
    expect(outcome.text.startsWith("Senior Backend Engineer (TypeScript)\n")).toBe(true);
    expect(outcome.text).toContain("Nice to have:");
  });

  it("stops past maxChars and marks the text truncated", async () => {
    const outcome = await extract("offer.pdf", { maxChars: 100 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.truncated).toBe(true);
    expect([...outcome.text].length).toBe(100);
  });

  it("refuses encrypted documents, with or without a user password", async () => {
    expect(await extract("encrypted-user-password.pdf")).toEqual({
      ok: false,
      reason: "encrypted",
    });
    expect(await extract("encrypted-owner-only.pdf")).toEqual({ ok: false, reason: "encrypted" });
  });

  it("refuses 21 pages under a 20-page limit, and reads them under 21", async () => {
    expect(await extract("pages-21.pdf")).toEqual({ ok: false, reason: "too_many_pages" });
    const outcome = await extract("pages-21.pdf", { maxPages: 21 });
    expect(outcome.ok && outcome.pages === 21).toBe(true);
  });

  it("reports a malformed or truncated file and deep nesting as parse errors", async () => {
    expect(await extract("truncated.pdf")).toEqual({ ok: false, reason: "parse_error" });
    expect(await extract("deep-nesting.pdf")).toEqual({ ok: false, reason: "parse_error" });
    const garbage = new TextEncoder().encode("%PDF-1.7\nthis is not a PDF body\n%%EOF\n");
    expect(await extractPdfText(garbage, DEFAULTS)).toEqual({ ok: false, reason: "parse_error" });
  });

  it("never decodes images: a declared 10 GB image costs nothing, the text comes out", async () => {
    const outcome = await extract("huge-image.pdf");
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.text).toContain(PDF_MARKER);
  });

  it("returns an empty text for an image-only page (the route answers 422)", async () => {
    const outcome = await extract("scanned.pdf");
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.text.trim()).toBe("");
  });
});

describe("hostile documents and failing children", forks(2), () => {
  it("kills a decompression bomb past the memory ceiling, without hurting this process", async () => {
    const before = process.memoryUsage().rss;
    let peak = 0;
    const readRss = async (pid: number) => {
      const rss = await procRss(pid);
      if (rss !== null) peak = Math.max(peak, rss);
      return rss;
    };
    // A long timeout: only the memory watchdog can stop it.
    const outcome = await extract("flate-bomb.pdf", { timeoutMs: 120_000, readRss });
    expect(outcome).toEqual({ ok: false, reason: "memory" });
    // Killed at the first reading past heap ceiling + margin (192 MiB with the defaults); the
    // worker budget of docs/06 §7 allows one tick of growth beyond it.
    const ceiling = (DEFAULTS.maxMemoryMb + PDF_WORKER_RSS_OVERHEAD_MB) * MIB;
    expect(peak).toBeGreaterThan(ceiling);
    expect(peak).toBeLessThan(ceiling + 48 * MIB);
    console.info(`flate bomb: child resident set at kill ${Math.round(peak / MIB)} MiB`);
    expect(process.memoryUsage().rss - before).toBeLessThan(64 * MIB);
  }, 130_000);

  it("kills a child that never answers at the timeout (SIGKILL)", async () => {
    const recorded = recordingFork();
    const started = performance.now();
    const outcome = await extractPdfText(new Uint8Array(16), {
      ...DEFAULTS,
      timeoutMs: 400,
      extractor: workerFixture("hang.mjs"),
      fork: recorded.fork,
    });
    expect(outcome).toEqual({ ok: false, reason: "timeout" });
    expect(performance.now() - started).toBeGreaterThanOrEqual(395);
    expect(recorded.forks[0]?.child.signalCode).toBe("SIGKILL");
  });

  it("kills a child that spins in a synchronous loop at the timeout", async () => {
    const recorded = recordingFork();
    const outcome = await extractPdfText(new Uint8Array(16), {
      ...DEFAULTS,
      timeoutMs: 400,
      extractor: workerFixture("busy.mjs"),
      fork: recorded.fork,
    });
    expect(outcome).toEqual({ ok: false, reason: "timeout" });
    expect(recorded.forks[0]?.child.signalCode).toBe("SIGKILL");
  });

  it("kills a child whose resident memory passes the ceiling (array buffers)", async () => {
    const recorded = recordingFork();
    const outcome = await extractPdfText(new Uint8Array(16), {
      ...DEFAULTS,
      timeoutMs: 60_000,
      rssLimitBytes: 160 * 1024 * 1024,
      extractor: workerFixture("allocate.mjs"),
      fork: recorded.fork,
    });
    expect(outcome).toEqual({ ok: false, reason: "memory" });
    expect(recorded.forks[0]?.child.signalCode).toBe("SIGKILL");
  }, 70_000);

  it("reports a child that runs out of heap as a crash", forks(1, 240_000), async () => {
    // V8 aborts within a fraction of a second, but SIGABRT dumps core and the kernel reaps the
    // child only once the dump was taken: in the WSL 2 development container `core_pattern` pipes
    // it to the Windows host (`|/wsl-capture-crash`): 4 s idle, 29 s with three suites in parallel
    // and 106 s with twelve runs of this file under load (task 28d). The long timeout keeps that
    // wait inside the child's own timer.
    const outcome = await extractPdfText(new Uint8Array(16), {
      ...DEFAULTS,
      maxMemoryMb: 32,
      timeoutMs: 240_000,
      // Only the heap ceiling can stop it.
      rssLimitBytes: 1024 * MIB,
      extractor: workerFixture("heap.mjs"),
    });
    expect(outcome).toEqual({ ok: false, reason: "crash" });
  });

  it("reports a child that exits without answering, or answers another shape", async () => {
    expect(
      await extractPdfText(new Uint8Array(16), {
        ...DEFAULTS,
        extractor: workerFixture("exit.mjs"),
      }),
    ).toEqual({ ok: false, reason: "crash" });
    expect(
      await extractPdfText(new Uint8Array(16), {
        ...DEFAULTS,
        extractor: workerFixture("bad-reply.mjs"),
      }),
    ).toEqual({ ok: false, reason: "invalid_reply" });
  });

  it("kills the child when the caller aborts", async () => {
    const controller = new AbortController();
    const running = extractPdfText(new Uint8Array(16), {
      ...DEFAULTS,
      extractor: workerFixture("hang.mjs"),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    expect(await running).toEqual({ ok: false, reason: "aborted" });
  });
});

describe("reply check", () => {
  const options = { ...DEFAULTS, maxPages: 3, maxChars: 10 };
  it("accepts exactly the documented reply shapes", () => {
    const ok: ExtractOutcome = { ok: true, text: "abc", pages: 2, truncated: false };
    expect(checkReply(ok, options)).toEqual(ok);
    expect(checkReply({ ok: false, reason: "encrypted" }, options)).toEqual({
      ok: false,
      reason: "encrypted",
    });
    for (const bad of [
      null,
      "text",
      { ok: false, reason: "timeout" },
      { ok: true, text: "abc", pages: 4, truncated: false },
      { ok: true, text: "abc", pages: 0, truncated: false },
      { ok: true, text: "x".repeat(21), pages: 1, truncated: true },
      { ok: true, text: 3, pages: 1, truncated: false },
      { ok: true, text: "abc", pages: 1 },
    ]) {
      expect(checkReply(bad, options)).toEqual({ ok: false, reason: "invalid_reply" });
    }
  });
});
