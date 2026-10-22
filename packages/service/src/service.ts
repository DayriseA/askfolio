// Startup of the service process (docs/10-configuration-reference.md §7, docs/05-agent-runtime.md
// §10): an invalid configuration prints one line per variable (name and rule, never the value)
// and exits 1; the warnings are logged; the snapshot is loaded once; a `private` project without
// the judge key exits 1; then the HTTP server listens on `ASKFOLIO_PORT` with the timeouts of
// docs/06 §4.7. The configuration arrives parsed: only `main.ts` reads the environment.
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
import { type AppEnv, createApp } from "./app.js";
import {
  type BudgetStateProvider,
  readServiceVersion,
  type StateStatusProvider,
} from "./health.js";
import { createLogger, type LogDestination, type Logger } from "./logger.js";
import { createLifecycle } from "./shutdown.js";
import { loadStartupSnapshot } from "./snapshot/load.js";
import type { SnapshotVersion } from "./snapshot/version.js";

export type StartDeps = {
  /** Where the JSON log lines go (`process.stdout`). */
  readonly logDestination: LogDestination;
  /** Where configuration errors go, before a logger exists (`process.stderr`). */
  readonly stderr: { write(text: string): unknown };
  /** Port override for tests (`0`: any free port); default `ASKFOLIO_PORT`. */
  readonly port?: number;
  readonly budget?: BudgetStateProvider;
  readonly state?: StateStatusProvider;
};

export type RunningService = {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly app: Hono<AppEnv>;
  readonly server: Server;
  readonly port: number;
  readonly snapshot: SnapshotVersion | null;
  isDraining(): boolean;
  /** Stops accepting POSTs, closes the server once open requests end. */
  shutdown(reason: string): Promise<void>;
};

export type StartResult =
  | { readonly ok: true; readonly service: RunningService }
  | { readonly ok: false; readonly exitCode: 1 };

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
  const { snapshot } = loaded;

  const lifecycle = createLifecycle(logger);
  const app = createApp({
    config,
    logger,
    snapshot,
    version: readServiceVersion(),
    isDraining: lifecycle.isDraining,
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
        port: deps.port ?? config.port,
        errorCode: (error as NodeJS.ErrnoException).code,
      },
      "cannot listen on ASKFOLIO_PORT",
    );
    return { ok: false, exitCode: 1 };
  }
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
      isDraining: lifecycle.isDraining,
      shutdown: lifecycle.shutdown,
    },
  };
}
