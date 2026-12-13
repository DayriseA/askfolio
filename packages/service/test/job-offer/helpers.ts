// Fixtures of the job-offer tests: the PDF fixtures of `test/fixtures/pdf/` (written by
// `scripts/dev/make-pdf-fixtures.mjs`), the stub extractors of `test/fixtures/workers/`, an app
// whose model is the scripted mock (phase B streams through `doStream`, phases A and C answer
// through `doGenerate`) and whose judge is the in-memory fake (no network, AGENTS.md), a store
// that records every argument it receives, and an in-process client of `POST /v1/job-offer`.
import fs, { mkdtempSync, readdirSync, rmSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type JobOfferReportDraft,
  LIMIT_DEFAULTS,
  type ServiceConfig,
  type SseEvent,
  type StateStore,
} from "@askfolio/shared";
import { MemoryStateStore } from "@askfolio/state";
import type { MockLanguageModelV4 } from "ai/test";
import { vi } from "vitest";
import { loadJobOfferPrompt } from "../../src/job-offer/phases.js";
import type { JobOfferEngine } from "../../src/job-offer/run.js";
import { createLogger } from "../../src/logger.js";
import type { JobOfferRouteOptions } from "../../src/routes/job-offer.js";
import type { SnapshotVersion } from "../../src/snapshot/version.js";
import type { ServiceState } from "../../src/state/wiring.js";
import type { JudgeClient } from "../../src/validation/index.js";
import type { RecordedCall, StepScript } from "../agent/helpers.js";
import { chatEngineOf, decodeStream, sessionOf } from "../chat/helpers.js";
import {
  ALLOWED_ORIGIN,
  devConfig,
  type FakeClock,
  fakeClock,
  LogCapture,
  TEST_IP,
  TEST_SESSION_SECRET,
  testApp,
  testJobOfferEngine,
  testServiceState,
} from "../helpers.js";
import {
  fakeJudge,
  type GenerateOptions,
  type JudgeAnswer,
  type RewriteScript,
  turnAndRewriteModel,
} from "../validation/helpers.js";

/** The marker of `offer.pdf` (see `scripts/dev/make-pdf-fixtures.mjs`). */
export const PDF_MARKER = "ZEBRAQUILL7731";
/** A marker inside every pasted offer of these tests. */
export const TEXT_MARKER = "OKAPIVELLUM4402";
/** A marker inside the model's answers: it must never reach a log line or a repair message. */
export const ANSWER_MARKER = "PANGOLINSHALE8810";

export const PDF_FIXTURES = fileURLToPath(new URL("../fixtures/pdf/", import.meta.url));
export const WORKER_FIXTURES = fileURLToPath(new URL("../fixtures/workers/", import.meta.url));

export async function pdfFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(PDF_FIXTURES, name)));
}

/**
 * The Vitest options of a test (or describe) of at most `count` real extractions in a row. Each
 * child starts Node and compiles about 3.5 MB of pdf.js: about 0.25 s alone, up to 2.5 s or more
 * each when whole suites run in parallel under CPU load, past Vitest's 5 s default for a test of
 * two or three children. Every extraction ends by its own `SIGKILL` at `timeoutMs`
 * (`ASKFOLIO_PDF_TIMEOUT_MS`), so this timeout never fires before the code under test decides: a
 * fork slower than `timeoutMs` fails on its `timeout` outcome instead. The 5 s on top cover the
 * rest of the test (scripted models, the in-memory store).
 */
export function forks(
  count: number,
  timeoutMs: number = LIMIT_DEFAULTS.ASKFOLIO_PDF_TIMEOUT_MS,
): { timeout: number } {
  return { timeout: count * timeoutMs + 5_000 };
}

/** A stub extractor of `test/fixtures/workers/`. */
export function workerFixture(name: string): string {
  return join(WORKER_FIXTURES, name);
}

/** A pasted offer of at least 200 code points, with `TEXT_MARKER`. */
export const OFFER_TEXT = [
  "Senior Backend Engineer (TypeScript) - Paris or remote",
  `Reference ${TEXT_MARKER}. We build a payments platform for small businesses.`,
  "Requirements: five or more years of Node.js and TypeScript in production;",
  "PostgreSQL schema design; HTTP API design. Nice to have: Rust, Kubernetes.",
].join("\n");

export const PUBLIC_FILE = "projects/demo-public/files/src/greet.ts";
export const PRIVATE_FILE = "projects/demo-private/files/src/invoice.ts";

/** The phase A answer of these tests. */
export function phaseA(language = "en"): string {
  return JSON.stringify({
    language,
    summary: "A backend role on a payments platform.",
    requirements: [
      { requirement: "Five years of Node.js and TypeScript", importance: "must" },
      { requirement: "Rust", importance: "nice" },
      { requirement: "Lives in Paris", importance: "nice" },
    ],
  });
}

/** A phase C draft of these tests; `files` of public evidence point at `PUBLIC_FILE`. */
export function draft(overrides: Partial<JobOfferReportDraft> = {}): JobOfferReportDraft {
  return {
    language: "en",
    summary: "A backend role on a payments platform.",
    requirements: [
      {
        requirement: "Five years of Node.js and TypeScript",
        importance: "must",
        match: "strong",
        evidence: [
          {
            projectId: "demo-public",
            description: "The public demo project is written in TypeScript.",
            files: [PUBLIC_FILE],
          },
        ],
      },
      { requirement: "Rust", importance: "nice", match: "none", evidence: [] },
      { requirement: "Lives in Paris", importance: "nice", match: "unknown", evidence: [] },
    ],
    gaps: ["No evidence of Rust."],
    questionsForCandidate: ["Have you used Rust in production?"],
    ...overrides,
  };
}

export function phaseC(overrides: Partial<JobOfferReportDraft> = {}): string {
  return JSON.stringify(draft(overrides));
}

/** A phase C answer cut at the cap: the start of a valid report, not parseable. */
export function truncated(): { text: string; finishReason: "length" } {
  const full = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
  return { text: full.slice(0, Math.floor(full.length * 0.6)), finishReason: "length" };
}

/** A phase C answer whose first requirement holds a pair of double quotes that are not escaped. */
export function unescapedQuote(): string {
  return phaseC({ summary: `A backend role (${ANSWER_MARKER}).` }).replace(
    '"requirement":"Five years',
    `"requirement":"Five "${ANSWER_MARKER}" years`,
  );
}

/** Phase B: one read of `path`, then the notes. */
export function evidenceSteps(path: string = PUBLIC_FILE): StepScript[] {
  return [
    { toolCalls: [{ toolName: "read_file", input: { path } }] },
    { text: "Notes: TypeScript found in the demo project." },
  ];
}

// Disk writes during a test file (rule 9): the `node:fs` functions that create or write a file are
// spied on the CommonJS objects and synced to their ESM named exports; and the process's temporary
// directory (`os.tmpdir()`, through `TMPDIR`) is pointed at a fresh directory that is watched and
// must stay empty, so other processes writing to the shared `/tmp` do not interfere. The PDF child
// cannot write at all: its permission model denies it (`pdf-worker.test.ts`).

const WRITE_FUNCTIONS = [
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "createWriteStream",
  "mkdtemp",
  "mkdtempSync",
  "mkdir",
  "mkdirSync",
  "copyFile",
  "copyFileSync",
  "rename",
  "renameSync",
  "open",
  "openSync",
] as const;
const PROMISE_WRITE_FUNCTIONS = [
  "writeFile",
  "appendFile",
  "mkdtemp",
  "mkdir",
  "copyFile",
  "rename",
  "open",
] as const;

function isWrite(name: string, args: readonly unknown[]): boolean {
  if (name !== "open" && name !== "openSync") return true;
  const flags = args[1];
  const { O_WRONLY, O_RDWR, O_CREAT, O_APPEND, O_TRUNC } = fs.constants;
  const writing = O_WRONLY | O_RDWR | O_CREAT | O_APPEND | O_TRUNC;
  // Read-only opens (`r`, or `O_RDONLY | O_NOFOLLOW` as `read_file` does) are not writes.
  return typeof flags === "string"
    ? /[wa+x]/.test(flags)
    : typeof flags === "number" && (flags & writing) !== 0;
}

export function watchDiskWrites(): {
  start(): void;
  stop(): { writes: string[]; created: string[] };
} {
  const writes: string[] = [];
  const created: string[] = [];
  let watcher: fs.FSWatcher | undefined;
  let dir: string | undefined;
  let previousTmpdir: string | undefined;
  const spies: { mockRestore(): void }[] = [];
  return {
    start() {
      dir = mkdtempSync(join(tmpdir(), "askfolio-disk-watch-"));
      previousTmpdir = process.env.TMPDIR;
      process.env.TMPDIR = dir;
      watcher = watch(dir, { recursive: true }, (_event, file) => {
        if (file !== null) created.push(file);
      });
      for (const name of WRITE_FUNCTIONS) {
        const original = fs[name] as (...args: unknown[]) => unknown;
        spies.push(
          vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
            if (isWrite(name, args)) writes.push(`${name} ${String(args[0])}`);
            return original.apply(fs, args);
          }) as never),
        );
      }
      for (const name of PROMISE_WRITE_FUNCTIONS) {
        const original = fs.promises[name] as (...args: unknown[]) => unknown;
        spies.push(
          vi.spyOn(fs.promises, name).mockImplementation(((...args: unknown[]) => {
            if (isWrite(name, args)) writes.push(`promises.${name} ${String(args[0])}`);
            return original.apply(fs.promises, args);
          }) as never),
        );
      }
      syncBuiltinESMExports();
    },
    stop() {
      watcher?.close();
      for (const spy of spies.splice(0)) spy.mockRestore();
      syncBuiltinESMExports();
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
      const left = dir === undefined ? [] : readdirSync(dir, { recursive: true }).map(String);
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      return { writes: [...writes], created: [...created, ...left] };
    },
  };
}

/** Wraps a store: every argument of every call is recorded as JSON (rule 9 capture). */
export function spyingStore(inner: StateStore): { store: StateStore; calls: string[] } {
  const calls: string[] = [];
  const store = new Proxy(inner, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(`${String(property)} ${JSON.stringify(args)}`);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { store, calls };
}

export type JobOfferHarnessOptions = {
  /** Phase B's streamed steps. */
  readonly steps?: readonly StepScript[];
  /** Phase A, then phase C (and its repeats), in order. */
  readonly generations: readonly RewriteScript[];
  readonly judge?:
    | readonly JudgeAnswer[]
    | ((text: string, n: number) => JudgeAnswer)
    | JudgeClient;
  readonly env?: Record<string, string | undefined>;
  readonly clock?: FakeClock;
  readonly jobOffer?: Partial<JobOfferEngine>;
  readonly options?: JobOfferRouteOptions;
  /** The model instead of the scripted one. */
  readonly model?: MockLanguageModelV4;
  /** The validation layer logs to the harness's capture too (it logs nothing by default). */
  readonly logValidation?: boolean;
};

export type JobOfferHarness = {
  readonly app: ReturnType<typeof testApp>["app"];
  readonly config: ServiceConfig;
  readonly clock: FakeClock;
  readonly log: LogCapture;
  readonly serviceState: ServiceState;
  readonly memory: MemoryStateStore;
  /** Every argument the state store received, as JSON. */
  readonly storeCalls: string[];
  readonly generateCalls: GenerateOptions[];
  /** The streamed calls of the scripted model: phase B's tool loop. */
  readonly streamCalls: RecordedCall[];
  readonly judge: ReturnType<typeof fakeJudge> | null;
  tables(): ReturnType<MemoryStateStore["inspect"]>;
};

let jobOfferPrompt: Awaited<ReturnType<typeof loadJobOfferPrompt>> | undefined;

export async function jobOfferHarness(
  snapshot: SnapshotVersion,
  options: JobOfferHarnessOptions,
): Promise<JobOfferHarness> {
  const clock = options.clock ?? fakeClock();
  const log = new LogCapture();
  const config = devConfig({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET, ...options.env });
  const scripted = turnAndRewriteModel(options.steps ?? evidenceSteps(), options.generations);
  const model = options.model ?? scripted.model;
  const own = options.judge;
  const fake =
    own !== undefined && !Array.isArray(own) && typeof own === "object"
      ? null
      : fakeJudge(
          (own as readonly JudgeAnswer[] | ((text: string, n: number) => JudgeAnswer)) ?? [0.1],
        );
  const judge = fake?.client ?? (own as JudgeClient);
  const memory = new MemoryStateStore({ clock });
  const { store, calls } = spyingStore(memory);
  const serviceState = testServiceState(config, { clock, store, log });
  const engine = await chatEngineOf(
    config,
    model,
    judge,
    clock,
    () => serviceState.budget.setProviderExhausted(),
    options.logValidation === true ? createLogger("debug", log) : undefined,
  );
  jobOfferPrompt ??= await loadJobOfferPrompt();
  const { app } = testApp({
    config,
    snapshot,
    serviceState,
    log,
    chat: engine,
    jobOffer: testJobOfferEngine(config, {
      prompt: jobOfferPrompt,
      // As the service wires it (phases A and C): provider exhaustion sets the budget flag.
      onProviderExhausted: () => serviceState.budget.setProviderExhausted(),
      ...options.jobOffer,
    }),
    ...(options.options === undefined ? {} : { jobOfferOptions: options.options }),
  });
  return {
    app,
    config,
    clock,
    log,
    serviceState,
    memory,
    storeCalls: calls,
    generateCalls: scripted.generateCalls,
    streamCalls: scripted.streamCalls,
    judge: fake,
    tables: () => memory.inspect(),
  };
}

export type JobOfferResponse = {
  readonly status: number;
  readonly headers: Headers;
  readonly raw: string;
  readonly events: SseEvent[];
  readonly error?: { code: string; message: string };
};

function headersOf(extra: Record<string, string>): Record<string, string> {
  return { Origin: ALLOWED_ORIGIN, "Fly-Client-IP": TEST_IP, ...extra };
}

async function read(response: Response): Promise<JobOfferResponse> {
  const raw = await response.text();
  if (!(response.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
    const parsed = JSON.parse(raw) as { error: { code: string; message: string } };
    return {
      status: response.status,
      headers: response.headers,
      raw,
      events: [],
      error: parsed.error,
    };
  }
  return { status: response.status, headers: response.headers, raw, events: decodeStream(raw) };
}

/** Posts a pasted offer and reads the whole answer. */
export async function postText(
  harness: Pick<JobOfferHarness, "app">,
  text: string = OFFER_TEXT,
  session: Record<string, string> = sessionOf().headers,
): Promise<JobOfferResponse> {
  const response = await harness.app.request("/v1/job-offer", {
    method: "POST",
    headers: headersOf({ "Content-Type": "application/json", ...session }),
    body: JSON.stringify({ text }),
  });
  return read(response);
}

export const BOUNDARY = "----askfolioTestBoundary7MA4YWxk";

export type Part = {
  readonly name: string;
  readonly filename?: string;
  readonly type?: string;
  readonly data: Uint8Array | string;
};

/** A multipart body of `parts`. */
export function multipartBody(parts: readonly Part[]): Uint8Array {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition = `form-data; name="${part.name}"${part.filename === undefined ? "" : `; filename="${part.filename}"`}`;
    const head = `--${BOUNDARY}\r\nContent-Disposition: ${disposition}\r\n${part.type === undefined ? "" : `Content-Type: ${part.type}\r\n`}\r\n`;
    chunks.push(Buffer.from(head, "latin1"));
    chunks.push(typeof part.data === "string" ? Buffer.from(part.data) : Buffer.from(part.data));
    chunks.push(Buffer.from("\r\n", "latin1"));
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`, "latin1"));
  return new Uint8Array(Buffer.concat(chunks));
}

export const MULTIPART_TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

/** Posts a multipart body (by default one PDF part) and reads the whole answer. */
export async function postPdf(
  harness: Pick<JobOfferHarness, "app">,
  pdf: Uint8Array | readonly Part[],
  session: Record<string, string> = sessionOf().headers,
): Promise<JobOfferResponse> {
  const body =
    pdf instanceof Uint8Array
      ? multipartBody([{ name: "file", filename: "offer.pdf", type: "application/pdf", data: pdf }])
      : multipartBody(pdf);
  const response = await harness.app.request("/v1/job-offer", {
    method: "POST",
    headers: headersOf({ "Content-Type": MULTIPART_TYPE, ...session }),
    body,
  });
  return read(response);
}

export { sessionOf };

/** The events of a report that succeeds after one tool call, as `shapeOf` lists them. */
export const RESULT_SHAPE = [
  "progress:exploring",
  "progress:exploring",
  "progress:writing",
  "result",
  "sources",
  "done",
];

/** The start of the runtime's repair note after an answer that is not valid JSON. */
export const REPAIR = /^\[Runtime\] Your previous answer is not a valid JSON object/;

/** The user-role texts of a recorded `doGenerate` call. */
export function userTexts(prompt: unknown): string[] {
  const texts: string[] = [];
  for (const message of prompt as { role: string; content: unknown }[]) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of message.content as { type: string; text?: string }[]) {
      if (part.type === "text" && part.text !== undefined) texts.push(part.text);
    }
  }
  return texts;
}
