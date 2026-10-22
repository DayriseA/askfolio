// Test helpers: configuration, log capture, fixture snapshots under os.tmpdir() (POSIX file
// semantics), a started service on a free port, and raw HTTP clients over `node:http`/`node:net`.

import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvInput, parseServiceConfig, type ServiceConfig } from "@askfolio/shared";
import {
  type FixtureSnapshotOptions,
  fixtureProjects,
  writeFixtureSnapshot,
} from "@askfolio/shared/node";
import { afterEach } from "vitest";
import { createApp } from "../src/app.js";
import type { BudgetStateProvider, StateStatusProvider } from "../src/health.js";
import { createLogger } from "../src/logger.js";
import { type RunningService, startService } from "../src/service.js";
import type { SnapshotVersion } from "../src/snapshot/version.js";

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

export function devConfig(overrides: Record<string, string | undefined> = {}): ServiceConfig {
  const result = parseServiceConfig(devEnv(overrides));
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

/** An app over the given snapshot, without a server. */
export function testApp(
  options: {
    config?: ServiceConfig;
    snapshot?: SnapshotVersion | null;
    draining?: () => boolean;
    budget?: BudgetStateProvider;
    state?: StateStatusProvider;
    log?: LogCapture;
  } = {},
) {
  const log = options.log ?? new LogCapture();
  const config = options.config ?? devConfig();
  const app = createApp({
    config,
    logger: createLogger("debug", log),
    snapshot: options.snapshot ?? null,
    version: "0.0.0-test",
    isDraining: options.draining ?? (() => false),
    budget: options.budget,
    state: options.state,
  });
  return { app, log, config };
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

export async function startTestService(
  env: EnvInput,
  options: { budget?: BudgetStateProvider; state?: StateStatusProvider } = {},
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
  options: { budget?: BudgetStateProvider; state?: StateStatusProvider } = {},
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
