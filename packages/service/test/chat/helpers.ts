// Fixtures of the chat endpoint tests (task 20): the agent fixture snapshot (public, private,
// summary-only), a chat engine over the scripted mock model and the in-memory judge fake (no
// network, AGENTS.md), an app over a `MemoryStateStore` or a `ConvexStateStore` whose caller is the
// convex-test deployment, session tokens, and an in-process client that posts a chat and reads the
// stream with the shared `SseParser`, decoding every event against the shared schemas.
import {
  decodeSseEvent,
  RedactedString,
  type ServiceConfig,
  type SseEvent,
  SseParser,
  type StateStore,
} from "@askfolio/shared";
import { ConvexStateStore, MemoryStateStore } from "@askfolio/state";
import { makeConvex, readTables, SECRET, testCaller } from "@askfolio/state/testing";
import type { MockLanguageModelV4 } from "ai/test";
import { createAgentRuntime } from "../../src/agent/loop.js";
import type { ChatEngine } from "../../src/chat/turn.js";
import { createLogger, type Logger } from "../../src/logger.js";
import type { ChatRouteOptions } from "../../src/routes/chat.js";
import type { SnapshotVersion } from "../../src/snapshot/version.js";
import { issueSessionToken, newSessionId } from "../../src/state/token.js";
import type { ServiceState } from "../../src/state/wiring.js";
import { createValidationLayer, type JudgeClient } from "../../src/validation/index.js";
import {
  type RecordedCall,
  type StepScript,
  testSystemPrompt,
  useAgentSnapshot,
} from "../agent/helpers.js";
import {
  ALLOWED_ORIGIN,
  devConfig,
  type FakeClock,
  fakeClock,
  LogCapture,
  T0,
  TEST_IP,
  TEST_SESSION_SECRET,
  testApp,
  testServiceState,
} from "../helpers.js";
import {
  fakeJudge,
  type GenerateOptions,
  type JudgeAnswer,
  type RewriteScript,
  turnAndRewriteModel,
} from "../validation/helpers.js";

export const PUBLIC_FILE = "projects/demo-public/files/src/greet.ts";
export const PUBLIC_FILE_2 = "projects/demo-public/files/src/farewell.ts";
export const PRIVATE_FILE = "projects/demo-private/files/src/invoice.ts";

/** The read-only agent fixture snapshot, written once per test file. */
export const useChatSnapshot = useAgentSnapshot;

export function readFile(path: string) {
  return { toolName: "read_file", input: { path } };
}

/** The tables of the store under test, in the shapes of docs/05 §8.1. */
export type Tables = ReturnType<MemoryStateStore["inspect"]>;

export type StoreKind = "memory" | "convex";

export type StoreUnderTest = { readonly store: StateStore; tables(): Promise<Tables> };

export function storeOf(kind: StoreKind, clock: () => number): StoreUnderTest {
  if (kind === "memory") {
    const store = new MemoryStateStore({ clock });
    return { store, tables: async () => store.inspect() };
  }
  const t = makeConvex();
  const store = new ConvexStateStore({ caller: testCaller(t), secret: new RedactedString(SECRET) });
  return { store, tables: async () => (await readTables(t)) as unknown as Tables };
}

export type ChatHarnessOptions = {
  readonly steps: readonly StepScript[];
  readonly rewrites?: readonly RewriteScript[];
  /** The judge fake's answers, a judge client of the test's own, or `null` for no judge. */
  readonly judge?:
    | readonly JudgeAnswer[]
    | ((text: string, n: number) => JudgeAnswer)
    | JudgeClient
    | null;
  readonly env?: Record<string, string | undefined>;
  readonly store?: StoreKind | StoreUnderTest;
  readonly clock?: FakeClock;
  readonly chatOptions?: ChatRouteOptions;
  /** The model instead of the scripted one. */
  readonly model?: MockLanguageModelV4;
  /** The validation layer logs to the harness's capture too (it logs nothing by default). */
  readonly logValidation?: boolean;
  /** Siteverify's answers, for a test that opens its session through `POST /v1/sessions`. */
  readonly turnstileFetch?: typeof globalThis.fetch;
};

export async function chatEngineOf(
  config: ServiceConfig,
  model: MockLanguageModelV4,
  judge: JudgeClient | null,
  clock: () => number,
  onProviderExhausted?: () => void,
  logger?: Logger,
): Promise<ChatEngine> {
  return {
    agent: createAgentRuntime({
      config,
      model,
      systemPrompt: await testSystemPrompt(),
      ...(onProviderExhausted === undefined ? {} : { onProviderExhausted }),
    }),
    validation: createValidationLayer({
      config,
      model,
      judge,
      clock,
      ...(onProviderExhausted === undefined ? {} : { onProviderExhausted }),
      ...(logger === undefined ? {} : { logger }),
    }),
    judge,
    rubricVersion: "rubric-v4",
  };
}

export type ChatHarness = {
  readonly app: ReturnType<typeof testApp>["app"];
  readonly config: ServiceConfig;
  readonly clock: FakeClock;
  readonly log: LogCapture;
  readonly serviceState: ServiceState;
  readonly model: MockLanguageModelV4;
  /** The tool-loop calls of the scripted model (empty when the test passed its own model). */
  readonly streamCalls: RecordedCall[];
  /** The rewrite calls of the scripted model. */
  readonly generateCalls: GenerateOptions[];
  /** The judge fake, when the test did not pass a judge client of its own. */
  readonly judge: ReturnType<typeof fakeJudge> | null;
  /** The chat engine the app runs. */
  readonly engine: ChatEngine;
  tables(): Promise<Tables>;
  /** Waits for the background work turns left after `done` (observation mode). */
  settled(): Promise<void>;
};

export async function chatHarness(
  snapshot: SnapshotVersion,
  options: ChatHarnessOptions,
): Promise<ChatHarness> {
  const clock = options.clock ?? fakeClock();
  const log = new LogCapture();
  const config = devConfig({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET, ...options.env });
  const scripted = turnAndRewriteModel(options.steps, options.rewrites ?? ["Rewritten prose."]);
  const model = options.model ?? scripted.model;
  const own = options.judge;
  const fake =
    own !== undefined && !Array.isArray(own) && typeof own === "object"
      ? null
      : fakeJudge(
          (own as readonly JudgeAnswer[] | ((text: string, n: number) => JudgeAnswer)) ?? [0.1],
        );
  const judge = fake?.client ?? (own as JudgeClient | null);
  const storeOption = options.store ?? "memory";
  const underTest = typeof storeOption === "string" ? storeOf(storeOption, clock) : storeOption;
  const serviceState = testServiceState(config, {
    clock,
    store: underTest.store,
    log,
    ...(options.turnstileFetch === undefined ? {} : { turnstileFetch: options.turnstileFetch }),
  });
  const tracked: Promise<unknown>[] = [];
  const engine = await chatEngineOf(
    config,
    model,
    judge,
    clock,
    () => serviceState.budget.setProviderExhausted(),
    options.logValidation === true ? createLogger("debug", log) : undefined,
  );
  const { app } = testApp({
    config,
    snapshot,
    serviceState,
    log,
    chat: engine,
    chatOptions: { track: (task) => tracked.push(task), ...options.chatOptions },
  });
  return {
    app,
    config,
    clock,
    log,
    serviceState,
    model,
    streamCalls: scripted.streamCalls,
    generateCalls: scripted.generateCalls,
    judge: fake,
    engine,
    tables: () => underTest.tables(),
    settled: async () => {
      await Promise.all(tracked);
    },
  };
}

/** A session token of a new session, issued at `now`. */
export function sessionOf(now: number = T0) {
  const sessionId = newSessionId();
  const { token } = issueSessionToken(
    new RedactedString(TEST_SESSION_SECRET),
    sessionId,
    now,
    7200,
  );
  return { sessionId, token, headers: { Authorization: `Bearer ${token}` } };
}

export type ChatBody = { scope: string; message: string; conversationId?: string };

export function chatRequest(
  body: ChatBody | string,
  headers: Record<string, string> = {},
): RequestInit {
  return {
    method: "POST",
    headers: {
      Origin: ALLOWED_ORIGIN,
      "Content-Type": "application/json",
      "Fly-Client-IP": TEST_IP,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

/** Every event of a stream body, decoded and checked against the shared schemas. */
export function decodeStream(raw: string): SseEvent[] {
  const parser = new SseParser();
  const events: SseEvent[] = [];
  for (const rawEvent of [...parser.push(raw), ...parser.end()]) {
    const decoded = decodeSseEvent(rawEvent);
    if (!decoded.ok) throw new Error(`invalid event ${rawEvent.event}: ${decoded.reason}`);
    events.push(decoded.event);
  }
  return events;
}

export type ChatResponse = {
  readonly status: number;
  readonly headers: Headers;
  readonly raw: string;
  readonly events: SseEvent[];
  /** The JSON body of a pre-stream error. */
  readonly error?: { code: string; message: string };
};

/** Posts one chat and reads the whole answer. */
export async function postChat(
  harness: Pick<ChatHarness, "app">,
  body: ChatBody | string,
  headers: Record<string, string> = sessionOf().headers,
): Promise<ChatResponse> {
  const response = await harness.app.request("/v1/chat", chatRequest(body, headers));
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

/** The event names of a stream, in order. */
export function namesOf(events: readonly SseEvent[]): string[] {
  return events.map((event) => event.event);
}

export function eventOf<N extends SseEvent["event"]>(
  events: readonly SseEvent[],
  name: N,
): Extract<SseEvent, { event: N }> {
  const found = events.find((event) => event.event === name);
  if (found === undefined) throw new Error(`no ${name} event`);
  return found as Extract<SseEvent, { event: N }>;
}

export function deltasOf(events: readonly SseEvent[]): string {
  return events.map((event) => (event.event === "delta" ? event.data.text : "")).join("");
}

/** A compact form of a sequence: `progress:exploring`, `delta`, `message`, … */
export function shapeOf(events: readonly SseEvent[]): string[] {
  return events.map((event) =>
    event.event === "progress" ? `progress:${event.data.stage}` : event.event,
  );
}

export { fakeClock, T0 };
