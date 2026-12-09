// Startup of the service process (docs/10-configuration-reference.md §7, docs/05-agent-runtime.md
// §10): an invalid configuration prints one line per variable (name and rule, never the value)
// and exits 1; the warnings are logged; the snapshot is loaded once; a `private` project without
// the judge key exits 1; the state store is selected (`state/select.ts`) and the day's budget read
// once, so health is right from the first request; the system prompt is loaded and the agent
// runtime built over one explicit provider instance (docs/05 §2.1), whose `resilientFetch` is also
// the `fetch` of the Convex caller (§2.4, §8); the judge rubric is loaded and the validation layer
// built over the Decisions API client, when `ASKFOLIO_JUDGE_API_KEY` is set, with the same
// `fetch` (§5, task 19, S81 (j)); the job-offer prompt (segment 3) is loaded and the PDF extraction
// queue built (docs/09 §2, §4.1, task 21); then the HTTP server listens on `ASKFOLIO_PORT` with the
// timeouts of docs/06 §4.7. The configuration arrives parsed: only `main.ts` reads the environment.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type ConfigResult,
  formatConfigError,
  HTTP_CONNECTIONS_CHECK_INTERVAL_MS,
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  type ServiceConfig,
} from "@askfolio/shared";
import { createAdaptorServer } from "@hono/node-server";
import type { Hono } from "hono";
import type { LanguageModelV4 } from "./agent/failover.js";
import { type AgentRuntime, createAgentRuntime } from "./agent/loop.js";
import { loadSystemPrompt, type SystemPrompt } from "./agent/prompts.js";
import { createAgentModel } from "./agent/provider.js";
import { createResilientFetch, type ResilientFetch } from "./agent/resilient-fetch.js";
import { warmScopeBlocks } from "./agent/scope-block.js";
import { type AppEnv, createApp } from "./app.js";
import {
  type BudgetStateProvider,
  readServiceVersion,
  type StateStatusProvider,
} from "./health.js";
import { PdfQueue } from "./job-offer/pdf-queue.js";
import { extractPdfText } from "./job-offer/pdf-worker.js";
import { type JobOfferPrompt, loadJobOfferPrompt } from "./job-offer/phases.js";
import type { JobOfferEngine } from "./job-offer/run.js";
import { createLogger, type LogDestination, type Logger } from "./logger.js";
import type { ChatRouteOptions } from "./routes/chat.js";
import type { JobOfferRouteOptions } from "./routes/job-offer.js";
import { createLifecycle } from "./shutdown.js";
import { loadStartupSnapshot } from "./snapshot/load.js";
import type { SnapshotVersion } from "./snapshot/version.js";
import {
  createServiceState,
  readStartupBudget,
  type ServiceState,
  type ServiceStateDeps,
} from "./state/wiring.js";
import {
  createValidationLayer,
  type JudgeClient,
  type JudgeRubric,
  judgeClientFromConfig,
  loadJudgeRubric,
  type ValidationLayer,
} from "./validation/index.js";

export type StartDeps = {
  /** Where the JSON log lines go (`process.stdout`). */
  readonly logDestination: LogDestination;
  /** Where configuration errors go, before a logger exists (`process.stderr`). */
  readonly stderr: { write(text: string): unknown };
  /** Port override for tests (`0`: any free port); default `ASKFOLIO_PORT`. */
  readonly port?: number;
  readonly budget?: BudgetStateProvider;
  readonly state?: StateStatusProvider;
  /** Overrides of the state wiring (tests: clock, store, stubbed Siteverify, caller factory). */
  readonly stateDeps?: ServiceStateDeps;
  /**
   * The model of the first listed provider instead of its real instance, inside the failover model
   * (tests: the AI SDK mock model).
   */
  readonly agentModel?: LanguageModelV4;
  /** The `fetch` of the judge client instead of `resilientFetch` (tests: a stubbed Decisions API). */
  readonly judgeFetch?: typeof globalThis.fetch;
  /** Deadlines and keepalive of the chat stream (tests). */
  readonly chatOptions?: ChatRouteOptions;
  /** Deadlines and keepalive of the job-offer stream (tests). */
  readonly jobOfferOptions?: JobOfferRouteOptions;
};

export type RunningService = {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly app: Hono<AppEnv>;
  readonly server: Server;
  readonly port: number;
  readonly snapshot: SnapshotVersion | null;
  readonly serviceState: ServiceState;
  /** The agent runtime (tool loop, prompt, LLM client) the chat and job-offer routes run. */
  readonly agent: AgentRuntime;
  /** The `fetch` of the LLM provider, of the Convex caller and of the judge. */
  readonly resilientFetch: ResilientFetch;
  /** The judge rubric (`rubric_version` of the question log). */
  readonly judgeRubric: JudgeRubric;
  /** The Decisions API client; `null` without `ASKFOLIO_JUDGE_API_KEY`. */
  readonly judge: JudgeClient | null;
  /** The validation layer the chat and job-offer routes run before delivering an answer. */
  readonly validation: ValidationLayer;
  /** Segment 3 and the PDF extraction queue of the job-offer route. */
  readonly jobOffer: JobOfferEngine;
  isDraining(): boolean;
  /** Stops accepting POSTs, closes the server once open requests end. */
  shutdown(reason: string): Promise<void>;
};

export type StartResult =
  | { readonly ok: true; readonly service: RunningService }
  | { readonly ok: false; readonly exitCode: 1 };

/**
 * Builds the scope block of every scope of the snapshot once, so that a snapshot whose blocks
 * cannot be built (a malformed `meta.json`, an unreadable card) fails at startup, like any other
 * invalid snapshot (docs/05 §10: health `snapshot: null`, chat and job-offer 503), rather than on a
 * visitor's request (S80 (k)).
 */
function warmedSnapshot(
  snapshot: SnapshotVersion | null,
  dir: string,
  logger: Logger,
): SnapshotVersion | null {
  if (snapshot === null) return null;
  try {
    warmScopeBlocks(snapshot);
    return snapshot;
  } catch (error) {
    logger.error(
      { event: "snapshot_invalid", dir, reason: "scope_block", errorClass: (error as Error).name },
      "no snapshot: a scope block cannot be built; chat and job-offer answer 503",
    );
    return null;
  }
}

/** Sets the timeouts of docs/06 §4.7 on the Node server. */
export function applyServerTimeouts(server: Server): void {
  server.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
  server.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(port, () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export async function startService(
  parsed: ConfigResult<ServiceConfig>,
  deps: StartDeps,
): Promise<StartResult> {
  if (!parsed.ok) {
    deps.stderr.write("askfolio service: invalid configuration\n");
    for (const error of parsed.errors) deps.stderr.write(`  ${formatConfigError(error)}\n`);
    return { ok: false, exitCode: 1 };
  }
  const { config } = parsed;
  const logger = createLogger(config.logLevel, deps.logDestination);
  for (const warning of parsed.warnings) {
    logger.warn(
      { event: "config_warning", code: warning.code, variables: warning.variables },
      warning.message,
    );
  }

  const loaded = await loadStartupSnapshot(config.snapshotDir, config.judgeApiKey !== null, logger);
  if (!loaded.ok) return { ok: false, exitCode: 1 };
  const snapshot = warmedSnapshot(loaded.snapshot, config.snapshotDir, logger);

  let systemPrompt: SystemPrompt;
  try {
    systemPrompt = await loadSystemPrompt();
  } catch (error) {
    logger.fatal(
      { event: "system_prompt_unreadable", errorClass: (error as Error).name },
      "cannot load prompts/system.md",
    );
    return { ok: false, exitCode: 1 };
  }

  let judgeRubric: JudgeRubric;
  try {
    judgeRubric = await loadJudgeRubric();
  } catch (error) {
    logger.fatal(
      { event: "judge_rubric_unreadable", errorClass: (error as Error).name },
      "cannot load prompts/judge-rubric.md",
    );
    return { ok: false, exitCode: 1 };
  }

  let jobOfferPrompt: JobOfferPrompt;
  try {
    jobOfferPrompt = await loadJobOfferPrompt();
  } catch (error) {
    logger.fatal(
      { event: "job_offer_prompt_unreadable", errorClass: (error as Error).name },
      "cannot load prompts/job-offer.md",
    );
    return { ok: false, exitCode: 1 };
  }

  const resilientFetch = createResilientFetch({ logger });
  const serviceState = createServiceState(config, logger, {
    fetch: resilientFetch.fetch,
    ...deps.stateDeps,
  });
  await readStartupBudget(serviceState, logger);
  // The failover model over the listed providers (D34); a test's model replaces the first one.
  const firstProvider = config.llmProviders[0] ?? "openai-compatible";
  const agentModel = createAgentModel(config, {
    fetch: resilientFetch.fetch,
    logger,
    clock: serviceState.clock,
    ...(deps.agentModel === undefined ? {} : { models: { [firstProvider]: deps.agentModel } }),
  });
  const agent = createAgentRuntime({
    config,
    model: agentModel,
    systemPrompt,
    onProviderExhausted: () => serviceState.budget.setProviderExhausted(),
    logger,
  });
  const judge = judgeClientFromConfig(config, {
    rubric: judgeRubric,
    fetch: deps.judgeFetch ?? resilientFetch.fetch,
  });
  const validation = createValidationLayer({
    config,
    model: agentModel,
    judge,
    clock: serviceState.clock,
    logger,
    onProviderExhausted: () => serviceState.budget.setProviderExhausted(),
  });

  const jobOffer: JobOfferEngine = {
    prompt: jobOfferPrompt,
    queue: new PdfQueue({ concurrency: config.pdfConcurrency, maxWaitMs: config.pdfTimeoutMs }),
    extract: extractPdfText,
    onProviderExhausted: () => serviceState.budget.setProviderExhausted(),
  };

  const lifecycle = createLifecycle(logger);
  const app = createApp({
    config,
    logger,
    snapshot,
    version: readServiceVersion(),
    isDraining: lifecycle.isDraining,
    serviceState,
    chat: { agent, validation, judge, rubricVersion: judgeRubric.version },
    ...(deps.chatOptions === undefined ? {} : { chatOptions: deps.chatOptions }),
    jobOffer,
    ...(deps.jobOfferOptions === undefined ? {} : { jobOfferOptions: deps.jobOfferOptions }),
    budget: deps.budget,
    state: deps.state,
  });
  const server = createAdaptorServer({
    fetch: app.fetch,
    serverOptions: { connectionsCheckingInterval: HTTP_CONNECTIONS_CHECK_INTERVAL_MS },
  }) as Server;
  applyServerTimeouts(server);
  lifecycle.attach(server);

  let port: number;
  try {
    port = await listen(server, deps.port ?? config.port);
  } catch (error) {
    logger.fatal(
      {
        event: "listen_failed",
        errorCode: (error as NodeJS.ErrnoException).code,
      },
      "cannot listen on ASKFOLIO_PORT",
    );
    serviceState.stop();
    resilientFetch.stop();
    return { ok: false, exitCode: 1 };
  }
  let stopping: Promise<void> | null = null;
  logger.info(
    { event: "listening", port, snapshot: snapshot?.name ?? null, env: config.env },
    "askfolio service listening",
  );
  return {
    ok: true,
    service: {
      config,
      logger,
      app,
      server,
      port,
      snapshot,
      serviceState,
      agent,
      resilientFetch,
      judgeRubric,
      judge,
      validation,
      jobOffer,
      isDraining: lifecycle.isDraining,
      shutdown: (reason) => {
        stopping ??= lifecycle.shutdown(reason).then(() => {
          serviceState.stop();
          resilientFetch.stop();
        });
        return stopping;
      },
    },
  };
}
