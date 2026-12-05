// Test helpers: configuration, log capture, fixture snapshots under os.tmpdir() (POSIX file
// semantics), a started service on a free port, raw HTTP clients over `node:http`/`node:net`, and
// the state wiring of tests: a fake UTC clock, a `MemoryStateStore` and a stubbed Siteverify.

import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type EnvInput,
  parseServiceConfig,
  RedactedString,
  type ServiceConfig,
  type StateStore,
} from "@askfolio/shared";
import {
  type FixtureSnapshotOptions,
  fixtureProjects,
  writeFixtureSnapshot,
} from "@askfolio/shared/node";
import { MemoryStateStore } from "@askfolio/state";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach } from "vitest";
import { createAgentRuntime } from "../src/agent/loop.js";
import { createApp } from "../src/app.js";
import type { ChatEngine } from "../src/chat/turn.js";
import type { BudgetStateProvider, StateStatusProvider } from "../src/health.js";
import { PdfQueue } from "../src/job-offer/pdf-queue.js";
import { extractPdfText } from "../src/job-offer/pdf-worker.js";
import type { JobOfferEngine } from "../src/job-offer/run.js";
import { createLogger } from "../src/logger.js";
import type { ChatRouteOptions } from "../src/routes/chat.js";
import type { JobOfferRouteOptions } from "../src/routes/job-offer.js";
import { type RunningService, startService } from "../src/service.js";
import type { SnapshotVersion } from "../src/snapshot/version.js";
import type { ProbeScheduler } from "../src/state/recovery.js";
import type { SelectedStore } from "../src/state/select.js";
import { issueSessionToken, newSessionId } from "../src/state/token.js";
import type { TurnstileVerifier } from "../src/state/turnstile.js";
import { createServiceState, type ServiceState } from "../src/state/wiring.js";
import { createValidationLayer } from "../src/validation/index.js";

export const ALLOWED_ORIGIN = "http://localhost:5173";

/** A development environment: the smallest one the service starts with. */
export function devEnv(overrides: Record<string, string | undefined> = {}): EnvInput {
  return {
    ASKFOLIO_ENV: "development",
    ASKFOLIO_LLM_API_KEY: "test-llm-api-key-0123456789",
    ASKFOLIO_SNAPSHOT_DIR: join(tmpdir(), "askfolio-no-such-snapshot"),
    ...overrides,
  };
}

/**
 * The budgets of `devConfig`: the daily budget the route and state tests were written for (2.00,
 * the default before D31), and the visitor's ceiling at the same value, the documented way to have
 * no ceiling per visitor (docs/10 §2.2), since every test request comes from one address. The tests
 * of the ceiling (D31) set their own; `devEnv` keeps the real defaults.
 */
export const TEST_BUDGETS: Readonly<Record<string, string>> = Object.freeze({
  ASKFOLIO_DAILY_BUDGET_USD: "2",
  ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "2",
});

export function devConfig(overrides: Record<string, string | undefined> = {}): ServiceConfig {
  const result = parseServiceConfig(devEnv({ ...TEST_BUDGETS, ...overrides }));
  if (!result.ok) throw new Error(`test configuration invalid: ${JSON.stringify(result.errors)}`);
  return result.config;
}

/** Collects the JSON log lines written by the service. */
export class LogCapture {
  readonly lines: string[] = [];
  write(line: string): void {
    for (const part of line.split("\n")) if (part !== "") this.lines.push(part);
  }
  records(): Record<string, unknown>[] {
    return this.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }
  events(event: string): Record<string, unknown>[] {
    return this.records().filter((record) => record.event === event);
  }
  text(): string {
    return this.lines.join("\n");
  }
}

export class TextCapture {
  text = "";
  write(chunk: string): void {
    this.text += chunk;
  }
}

// State wiring of tests.

/** 2026-10-22T10:15:30Z: 2670 seconds before the end of its UTC hour. */
export const T0 = Date.UTC(2026, 9, 22, 10, 15, 30);

/** A client address of the documentation range, sent in `Fly-Client-IP`. */
export const TEST_IP = "203.0.113.7";

/** `ASKFOLIO_SESSION_SECRET` of `testApp`'s default configuration. */
export const TEST_SESSION_SECRET = "test-session-secret-0123456789-abcdefgh";

/** An `Authorization` header with a valid token of a new session, issued at `now`. */
export function bearer(
  secret: string = TEST_SESSION_SECRET,
  now: number = T0,
): Record<string, string> {
  const { token } = issueSessionToken(new RedactedString(secret), newSessionId(), now, 7200);
  return { Authorization: `Bearer ${token}` };
}

/** A clock the test moves by hand. */
export type FakeClock = (() => number) & { set(at: number): void; advance(ms: number): void };

export function fakeClock(start: number = T0): FakeClock {
  let now = start;
  const clock = (() => now) as FakeClock;
  clock.set = (at) => {
    now = at;
  };
  clock.advance = (ms) => {
    now += ms;
  };
  return clock;
}

/** `store` as the selected store of a test, without a retention timer. */
export function selectedStore(
  store: StateStore,
  kind: "memory" | "convex" = "memory",
): SelectedStore {
  return { store, kind, stop: () => undefined };
}

export type SiteverifyAnswer = { status?: number; body: unknown } | "network-error" | "hang";

/** A stubbed Siteverify: answers in order (the last one repeats); records every request body. */
export function siteverifyStub(...answers: SiteverifyAnswer[]) {
  const calls: URLSearchParams[] = [];
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    calls.push(new URLSearchParams(String(init?.body ?? "")));
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)] ?? "network-error";
    if (answer === "network-error") throw new TypeError("fetch failed");
    if (answer === "hang") {
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** Siteverify's answer for a valid token from `hostname`. */
export function siteverifySuccess(hostname = "localhost", action = "askfolio_session") {
  return { body: { success: true, hostname, action, challenge_ts: "2026-10-22T10:15:00Z" } };
}

export function testServiceState(
  config: ServiceConfig,
  options: {
    clock?: () => number;
    store?: StateStore;
    /** The kind the store is selected as: `convex` makes degraded mode apply. */
    kind?: "memory" | "convex";
    turnstileFetch?: typeof globalThis.fetch;
    turnstile?: TurnstileVerifier;
    log?: LogCapture;
    probeScheduler?: ProbeScheduler;
  } = {},
): ServiceState {
  const clock = options.clock ?? fakeClock();
  return createServiceState(config, createLogger("debug", options.log ?? new LogCapture()), {
    clock,
    store: selectedStore(options.store ?? new MemoryStateStore({ clock }), options.kind),
    ...(options.probeScheduler === undefined ? {} : { probeScheduler: options.probeScheduler }),
    ...(options.turnstileFetch === undefined ? {} : { turnstileFetch: options.turnstileFetch }),
    ...(options.turnstile === undefined ? {} : { turnstile: options.turnstile }),
  });
}

/** The system prompt of tests that do not exercise the prompt itself. */
export const TEST_SYSTEM_PROMPT = Object.freeze({ version: "system-v7", text: "Test prompt." });

/** The job-offer prompt (segment 3) of tests that do not exercise the prompt itself. */
export const TEST_JOB_OFFER_PROMPT = Object.freeze({
  version: "job-offer-v3",
  text: "Test job-offer prompt.",
});

/** A job-offer engine over the real PDF worker, with a queue of the configuration. */
export function testJobOfferEngine(
  config: ServiceConfig,
  overrides: Partial<JobOfferEngine> = {},
): JobOfferEngine {
  return {
    prompt: TEST_JOB_OFFER_PROMPT,
    queue: new PdfQueue({ concurrency: config.pdfConcurrency, maxWaitMs: config.pdfTimeoutMs }),
    extract: extractPdfText,
    ...overrides,
  };
}

/** A chat engine whose model fails every call, without a judge (no network). */
export function failingChatEngine(config: ServiceConfig): ChatEngine {
  const model = new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("the test model is not scripted");
    },
    doGenerate: async () => {
      throw new Error("the test model is not scripted");
    },
  });
  return {
    agent: createAgentRuntime({ config, model, systemPrompt: TEST_SYSTEM_PROMPT }),
    validation: createValidationLayer({ config, model, judge: null }),
    judge: null,
    rubricVersion: "rubric-v4",
  };
}

/** An app over the given snapshot, without a server. */
export function testApp(
  options: {
    config?: ServiceConfig;
    snapshot?: SnapshotVersion | null;
    draining?: () => boolean;
    budget?: BudgetStateProvider;
    state?: StateStatusProvider;
    log?: LogCapture;
    serviceState?: ServiceState;
    clock?: () => number;
    store?: StateStore;
    turnstileFetch?: typeof globalThis.fetch;
    /** The chat engine; by default one whose model fails every call (no network). */
    chat?: ChatEngine;
    chatOptions?: ChatRouteOptions;
    /** The job-offer engine; by default the real PDF worker and the test prompt. */
    jobOffer?: JobOfferEngine;
    jobOfferOptions?: JobOfferRouteOptions;
  } = {},
) {
  const log = options.log ?? new LogCapture();
  const config = options.config ?? devConfig({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET });
  const serviceState =
    options.serviceState ??
    testServiceState(config, {
      log,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.store === undefined ? {} : { store: options.store }),
      ...(options.turnstileFetch === undefined ? {} : { turnstileFetch: options.turnstileFetch }),
    });
  const app = createApp({
    config,
    logger: createLogger("debug", log),
    snapshot: options.snapshot ?? null,
    version: "0.0.0-test",
    isDraining: options.draining ?? (() => false),
    serviceState,
    chat: options.chat ?? failingChatEngine(config),
    ...(options.chatOptions === undefined ? {} : { chatOptions: options.chatOptions }),
    jobOffer: options.jobOffer ?? testJobOfferEngine(config),
    ...(options.jobOfferOptions === undefined ? {} : { jobOfferOptions: options.jobOfferOptions }),
    budget: options.budget,
    state: options.state,
  });
  return { app, log, config, serviceState };
}

// Temporary directories, removed after each test (read-only trees are made writable first).

const temporary: string[] = [];

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (!entry.isSymbolicLink()) await chmod(path, 0o644);
  }
}

afterEach(async () => {
  for (const dir of temporary.splice(0)) {
    await makeWritable(dir).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

export async function tempDir(prefix = "askfolio-service-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

/** Files 0444, directories 0555, as in the owner image (docs/02 §5.3). */
export async function makeReadOnly(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeReadOnly(path);
    else await chmod(path, 0o444);
  }
  await chmod(dir, 0o555);
}

/** A valid fixture snapshot in a new temporary directory; returns its directory and version. */
export async function fixtureSnapshot(
  options: Partial<FixtureSnapshotOptions> & { withPrivate?: boolean; readOnly?: boolean } = {},
): Promise<{ dir: string; version: string }> {
  const parent = await tempDir();
  const dir = join(parent, "snapshot");
  const { withPrivate, readOnly, ...rest } = options;
  const { version } = await writeFixtureSnapshot(dir, {
    projects: fixtureProjects({ withPrivate: withPrivate ?? false }),
    ...rest,
  });
  if (readOnly === true) await makeReadOnly(dir);
  return { dir, version };
}

// Running services, shut down after each test.

const running: RunningService[] = [];

afterEach(async () => {
  for (const service of running.splice(0)) {
    service.server.closeAllConnections();
    await service.shutdown("test end");
  }
});

export type StartOptions = Omit<Parameters<typeof startService>[1], "logDestination" | "stderr">;

export async function startTestService(
  env: EnvInput,
  options: StartOptions = {},
): Promise<{
  result: Awaited<ReturnType<typeof startService>>;
  log: LogCapture;
  stderr: TextCapture;
}> {
  const log = new LogCapture();
  const stderr = new TextCapture();
  const result = await startService(parseServiceConfig(env), {
    logDestination: log,
    stderr,
    port: 0,
    ...options,
  });
  if (result.ok) running.push(result.service);
  return { result, log, stderr };
}

export async function startedService(
  env: EnvInput,
  options: StartOptions = {},
): Promise<{ service: RunningService; log: LogCapture }> {
  const { result, log, stderr } = await startTestService(env, options);
  if (!result.ok) throw new Error(`service did not start: ${stderr.text}\n${log.text()}`);
  return { service: result.service, log };
}

export type RawResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

/** One HTTP request over `node:http` (no `fetch`), on a fresh connection. */
export function send(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path ?? "/v1/health",
        headers: options.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** Lowercased names of the `Access-Control-*` headers of a response. */
export function corsHeaderNames(headers: Headers): string[] {
  return [...headers.keys()].filter((name) => name.startsWith("access-control-")).sort();
}
