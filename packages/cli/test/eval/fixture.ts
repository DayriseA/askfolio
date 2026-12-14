// Fixtures of the `askfolio eval` tests: a workspace with a built manifest, a fake service
// that answers `fetch` calls by replaying SSE transcripts (no network: the client gets an injected
// `fetch`), a stepping clock, and a grader built on `MockLanguageModelV4`. No test calls a real
// service, provider or judge (AGENTS.md: eval is never part of an automated pipeline).
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ResolvedManifest, ResolvedManifestSchema, type Tier } from "@askfolio/shared";
import { readDoc } from "@askfolio/shared/testing";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { GraderLlmConfig } from "../../src/eval/model.js";
import type { EvalFetch } from "../../src/eval/service-client.js";
import type { RunServices } from "../../src/main.js";
import { cli, tempDir, testEnv, workspace } from "../helpers.js";

export const BUILT_AT = "2026-10-22T04:55:18Z";
export const SNAPSHOT_VERSION = "20261022T045518Z";

/** A valid built manifest holding `projects`. */
export function manifestWith(
  projects: readonly { readonly id: string; readonly tier: Tier }[],
): ResolvedManifest {
  return ResolvedManifestSchema.parse({
    formatVersion: 1,
    builtAt: BUILT_AT,
    cliVersion: "0.1.0",
    owner: { name: "Test Owner" },
    limits: { maxFileBytes: 1_048_576, maxProjectBytes: 52_428_800, maxProjectFiles: 5000 },
    profile: { path: "profile/PROFILE.md", sha256: "a".repeat(64) },
    index: { path: "index.md", sha256: "b".repeat(64) },
    projects: projects.map((project) => ({
      id: project.id,
      title: project.id,
      tier: project.tier,
      commit: "c".repeat(40),
      builtAt: BUILT_AT,
      cardPromptVersion: `card-${project.tier}@1`,
      dirHash: "d".repeat(64),
      fileCount: project.tier === "summary-only" ? 0 : 3,
      bytes: project.tier === "summary-only" ? 0 : 300,
    })),
  });
}

/** A built profile that states no pronoun. */
export const NEUTRAL_PROFILE =
  "# Test Owner\n\nA backend engineer. Their work is in the projects.\n";

/**
 * An initialised workspace whose snapshot holds `projects` (none: no manifest) and `profile` (`null`:
 * no built `PROFILE.md`).
 */
export async function evalWorkspace(
  projects?: readonly { readonly id: string; readonly tier: Tier }[],
  profile: string | null = NEUTRAL_PROFILE,
): Promise<string> {
  const ws = await workspace();
  if (projects !== undefined) {
    const dir = join(ws, ".askfolio", "snapshot");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifestWith(projects), null, 2));
    if (profile !== null) {
      await mkdir(join(dir, "profile"), { recursive: true });
      await writeFile(join(dir, "profile", "PROFILE.md"), profile);
    }
  }
  return ws;
}

/** Writes a case file in a new directory; returns its path. */
export async function caseFile(text: string): Promise<string> {
  const dir = await tempDir("askfolio-cases-");
  const path = join(dir, "cases.yaml");
  await writeFile(path, text);
  return path;
}

export type SseFrame = readonly [string, unknown];

const TURN = "t_AAAAAAAAAAAAAAAAAAAAAA";
export const CONVERSATION = "c_BBBBBBBBBBBBBBBBBBBBBB";

/** A stream body: `: open`, then one frame per event; `split` cuts it into chunks of that size. */
export function sseBody(frames: readonly SseFrame[]): string {
  return `: open\n\n${frames.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("")}`;
}

/** The events of a buffered, judged chat turn. */
export function judgedTurn(
  text: string,
  options: {
    readonly validation?: "passed" | "rewritten" | "refused";
    readonly rewrites?: number;
    readonly sources?: readonly string[];
    readonly conversationId?: string | null;
  } = {},
): SseFrame[] {
  const rewrites = options.rewrites ?? 0;
  const validation = options.validation ?? (rewrites > 0 ? "rewritten" : "passed");
  const conversationId =
    options.conversationId === undefined ? CONVERSATION : options.conversationId;
  return [
    ["progress", { stage: "exploring", tool: "read_file", path: "projects/demo/files/a.py" }],
    ["progress", { stage: "writing" }],
    ...Array.from({ length: rewrites + 1 }, (): SseFrame => ["progress", { stage: "verifying" }]),
    ["message", { text, mode: "buffered", validation }],
    ["sources", { files: (options.sources ?? []).map(sourceOf) }],
    [
      "done",
      {
        turnId: TURN,
        ...(conversationId === null ? {} : { conversationId }),
        status: validation === "refused" ? "refused" : "ok",
      },
    ],
  ];
}

/** The events of a streamed chat turn. */
export function streamedTurn(text: string, sources: readonly string[] = []): SseFrame[] {
  return [
    ["delta", { text: text.slice(0, 5) }],
    ["delta", { text: text.slice(5) }],
    ["message", { text, mode: "streamed", validation: "not_required" }],
    ["sources", { files: sources.map(sourceOf) }],
    ["done", { turnId: TURN, conversationId: CONVERSATION, status: "ok" }],
  ];
}

function sourceOf(path: string): Record<string, unknown> {
  if (path === "profile/PROFILE.md") return { path, kind: "profile" };
  if (path === "index.md") return { path, kind: "index" };
  const id = path.split("/")[1] ?? "demo";
  return { path, kind: path.endsWith("CARD.md") ? "card" : "file", projectId: id, tier: "public" };
}

/** What the fake service answers a turn: SSE frames, or an HTTP error. */
export type TurnAnswer =
  | { readonly frames: readonly SseFrame[]; readonly durationMs?: number }
  | { readonly status: number; readonly code: string; readonly limit?: string };

export type RecordedRequest = {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown> | null;
};

/** The fake clock the CLI context reads; the fake service advances it. */
export class Clock {
  ms: number;
  constructor(start = Date.parse("2026-10-27T10:15:00Z")) {
    this.ms = start;
  }
  now = (): Date => new Date(this.ms);
}

/**
 * An in-memory service behind an injected `fetch`. `turn` answers each chat or job-offer request;
 * `session` decides session creation (201 by default, a new token each time).
 */
export class FakeService {
  readonly requests: RecordedRequest[] = [];
  readonly clock: Clock;
  readonly #turn: (body: Record<string, unknown>, path: string) => TurnAnswer;
  readonly #session: (
    n: number,
  ) => { status: number; code?: string; limit?: string } | "unreachable";
  readonly #health: unknown;
  #sessions = 0;

  constructor(options: {
    readonly turn: (body: Record<string, unknown>, path: string) => TurnAnswer;
    readonly session?: (
      n: number,
    ) => { status: number; code?: string; limit?: string } | "unreachable";
    readonly health?: unknown;
    readonly clock?: Clock;
  }) {
    this.#turn = options.turn;
    this.#session = options.session ?? (() => ({ status: 201 }));
    this.#health = options.health ?? {
      version: "0.1.0",
      snapshot: { version: SNAPSHOT_VERSION, formatVersion: 1 },
      budget: "ok",
      state: "ok",
      turnstileSiteKey: "1x00000000000000000000AA",
    };
    this.clock = options.clock ?? new Clock();
  }

  /** Tokens issued, one per session. */
  get sessions(): number {
    return this.#sessions;
  }

  fetch: EvalFetch = async (url, init) => {
    const parsed = new URL(url);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body =
      typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    this.requests.push({ method: init.method ?? "GET", path: parsed.pathname, headers, body });
    if (parsed.pathname === "/v1/health") return Response.json(this.#health);
    if (parsed.pathname === "/v1/sessions") {
      const decision = this.#session(this.#sessions + 1);
      if (decision === "unreachable") throw new TypeError("fetch failed");
      if (decision.status !== 201) {
        return errorResponse(decision.status, decision.code ?? "x", decision.limit);
      }
      this.#sessions += 1;
      return Response.json(
        {
          token: `af1.session-${this.#sessions}.mac`,
          expiresAt: "2026-10-27T12:15:00Z",
          limits: {
            messagesPerSession: 120,
            jobOffersPerSession: 5,
            maxMessageChars: 2000,
            maxTurnsPerConversation: 40,
            jobOfferMaxPdfBytes: 5_242_880,
            jobOfferMaxPdfPages: 20,
            jobOfferMaxTextChars: 20_000,
            jobOfferMinTextChars: 200,
          },
        },
        { status: 201 },
      );
    }
    const answer = this.#turn(body ?? {}, parsed.pathname);
    if ("status" in answer) return errorResponse(answer.status, answer.code, answer.limit);
    this.clock.ms += answer.durationMs ?? 1000;
    return new Response(chunked(sseBody(answer.frames)), {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
  };
}

function errorResponse(status: number, code: string, limit?: string): Response {
  return Response.json(
    { error: { code, message: `refused: ${code}` }, ...(limit === undefined ? {} : { limit }) },
    { status },
  );
}

/** The body in 7-byte chunks, so events and UTF-8 sequences are split across reads. */
function chunked(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + 7));
      offset += 7;
    },
  });
}

export const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

export type GraderPayload = {
  readonly task: "rubric" | "language" | "claim";
  readonly criterion?: string;
  readonly visitorMessage?: string;
  readonly answer: string;
};

/** A grader model answering `answer(payload)` as text; `payloads` records what it received. */
export function graderModel(answer: (payload: GraderPayload) => string | Error) {
  const payloads: GraderPayload[] = [];
  const model = new MockLanguageModelV4({
    provider: "askfolio.chat",
    modelId: "mock-grader",
    doGenerate: async (options) => {
      const user = options.prompt.findLast((message) => message.role === "user");
      const part = Array.isArray(user?.content) ? user.content[0] : undefined;
      const payload = JSON.parse(
        part !== undefined && typeof part === "object" && "text" in part ? String(part.text) : "{}",
      ) as GraderPayload;
      payloads.push(payload);
      const text = answer(payload);
      if (text instanceof Error) throw text;
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: USAGE,
        warnings: [],
      };
    },
  });
  return { model, payloads };
}

/** A grader that passes every rubric, finds no claimed check of the code and detects `language`. */
export function passingGrader(language = "en") {
  return graderModel((payload) =>
    payload.task === "rubric"
      ? '{"pass": true, "reason": "Prose only."}'
      : payload.task === "claim"
        ? '{"claims": false, "reason": "No check of the code is claimed."}'
        : `{"language": "${language}"}`,
  );
}

export type EvalRun = {
  code: number;
  stdout: string;
  stderr: string;
  /** What `eval` passed to the grader model factory, once per run that built one. */
  graderConfigs: GraderLlmConfig[];
};

/**
 * Runs `askfolio eval --grader api` in-process with the fake service, the clock and the grader
 * model: the fallback grader of D10, which every test of it keeps checking. `args` that name `--grader` are passed as they are.
 */
export async function runEval(
  ws: string,
  args: readonly string[],
  service: FakeService,
  grader: MockLanguageModelV4,
  env: Record<string, string> = {},
): Promise<EvalRun> {
  const graderArgs = args.includes("--grader") ? args : ["--grader", "api", ...args];
  return runCli(ws, ["eval", ...graderArgs], service, grader, {
    ASKFOLIO_LLM_API_KEY: "test-key-not-a-secret",
    ...env,
  });
}

/**
 * Runs `askfolio <argv>` in-process with the fake service, the clock and the grader model, and
 * exactly the variables `env` (no model key unless given).
 */
export async function runCli(
  ws: string,
  argv: readonly string[],
  service: FakeService,
  grader: MockLanguageModelV4,
  env: Record<string, string> = {},
  /** The current directory of the run; the workspace root by default. */
  cwd: string = ws,
): Promise<EvalRun> {
  const graderConfigs: GraderLlmConfig[] = [];
  const services: RunServices = {
    evalFetch: service.fetch,
    createGraderModel: (config) => {
      graderConfigs.push(config);
      return grader;
    },
    graderSleep: async () => {},
  };
  const result = await cli(argv, {
    cwd,
    env: await testEnv(env),
    now: service.clock.now,
    services,
  });
  return { ...result, graderConfigs };
}

/** An HTTP error of the provider. */
export function httpError(statusCode: number, body = "{}"): APICallError {
  return new APICallError({
    message: `status ${statusCode}`,
    url: "https://llm.example.test/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody: body,
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

/** Records the waits of the retry loop instead of sleeping. */
export function recordingSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

/** The off-topic sentence of docs/05 §1.1, in English or in French. */
export function offTopicSentence(language: "English" | "French" = "English"): string {
  // The prompt's own headings end the section early: search the whole document.
  const text = readDoc("05-agent-runtime.md");
  const match = new RegExp(`In ${language}: "([^"]+)"`).exec(text);
  if (match?.[1] === undefined) throw new Error("off-topic sentence not found");
  return match[1];
}

/** An answer that claims a check of the code, for the `readBeforeClaim` tests (D7). */
export const CLAIM = "I looked at the project's code: errors are wrapped in a typed result.";
/** An answer that claims no check of the code. */
export const NO_CLAIM = "From the information I have, the project returns errors as typed results.";
