// Startup configuration (docs/10-configuration-reference.md §7, AGENTS.md rule 11; acceptance
// criterion 1), server timeouts (docs/06 §4.7) and the listening port.
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  parseServiceConfig,
} from "@askfolio/shared";
import { describe, expect, it, vi } from "vitest";
import { startService } from "../src/service.js";
import {
  devEnv,
  LogCapture,
  send,
  startedService,
  startTestService,
  TextCapture,
} from "./helpers.js";

describe("invalid configuration", () => {
  it("exits 1 and prints the variable name without its value", async () => {
    const { result, stderr, log } = await startTestService(devEnv({ ASKFOLIO_PORT: "0" }));
    expect(result).toEqual({ ok: false, exitCode: 1 });
    const lines = stderr.text.trimEnd().split("\n");
    expect(lines[0]).toBe("askfolio service: invalid configuration");
    expect(lines.slice(1)).toEqual([expect.stringMatching(/^ {2}ASKFOLIO_PORT: /)]);
    expect(lines[1]).not.toContain("=0");
    expect(lines[1]).not.toMatch(/\b0\b/);
    expect(log.lines).toEqual([]);
  });

  it("prints one line per invalid variable and never a value", async () => {
    const secretish = "{not-json-but-secret-looking-value";
    const { result, stderr } = await startTestService(
      devEnv({
        ASKFOLIO_PORT: "99999",
        ASKFOLIO_LLM_PROVIDER_OPTIONS: secretish,
        ASKFOLIO_SESSION_SECRET: "too-short-secret-value",
        ASKFOLIO_LLM_API_KEY: undefined,
      }),
    );
    expect(result.ok).toBe(false);
    const lines = stderr.text.trimEnd().split("\n").slice(1);
    expect(lines.map((line) => line.trim().split(":")[0])).toEqual([
      "ASKFOLIO_LLM_API_KEY",
      "ASKFOLIO_LLM_PROVIDER_OPTIONS",
      "ASKFOLIO_PORT",
      "ASKFOLIO_SESSION_SECRET",
    ]);
    expect(stderr.text).not.toContain(secretish);
    expect(stderr.text).not.toContain("too-short-secret-value");
    expect(stderr.text).not.toContain("99999");
  });

  it("applies the production rules when ASKFOLIO_ENV is unset", async () => {
    const { result, stderr } = await startTestService({ ASKFOLIO_LLM_API_KEY: "key-value-xyz" });
    expect(result.ok).toBe(false);
    for (const name of [
      "ASKFOLIO_ALLOWED_ORIGINS",
      "ASKFOLIO_SESSION_SECRET",
      "ASKFOLIO_STATE_URL",
      "ASKFOLIO_TURNSTILE_SECRET",
      "ASKFOLIO_TURNSTILE_SITE_KEY",
    ]) {
      expect(stderr.text).toContain(`${name}: is required in production`);
    }
    expect(stderr.text).not.toContain("key-value-xyz");
  });

  it("refuses Turnstile test keys in production", async () => {
    const { result, stderr } = await startTestService({
      ASKFOLIO_LLM_API_KEY: "key",
      ASKFOLIO_SESSION_SECRET: "s".repeat(40),
      ASKFOLIO_TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
      ASKFOLIO_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      ASKFOLIO_ALLOWED_ORIGINS: "https://jane.dev",
      ASKFOLIO_STATE_URL: "https://example-123.convex.cloud",
      ASKFOLIO_STATE_SECRET: "t".repeat(40),
    });
    expect(result.ok).toBe(false);
    expect(stderr.text).toContain("ASKFOLIO_TURNSTILE_SITE_KEY: must not be a Turnstile test key");
    expect(stderr.text).toContain("ASKFOLIO_TURNSTILE_SECRET: must not be a Turnstile test key");
  });
});

describe("ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES (task 58)", () => {
  it("refuses to start in production, naming the variable", async () => {
    const { result, stderr } = await startTestService({
      ASKFOLIO_LLM_API_KEY: "key",
      ASKFOLIO_SESSION_SECRET: "s".repeat(40),
      ASKFOLIO_TURNSTILE_SECRET: "0x4AAAAAAAinvented-secret",
      ASKFOLIO_TURNSTILE_SITE_KEY: "0x4AAAAAAAinvented-site-key",
      ASKFOLIO_ALLOWED_ORIGINS: "https://jane.dev",
      ASKFOLIO_STATE_URL: "https://example-123.convex.cloud",
      ASKFOLIO_STATE_SECRET: "t".repeat(40),
      ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true",
    });
    expect(result).toEqual({ ok: false, exitCode: 1 });
    expect(stderr.text.trimEnd().split("\n").slice(1)).toEqual([
      expect.stringMatching(
        /^ {2}ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: must not be true in production/,
      ),
    ]);
  });

  it("logs one startup warning in development", async () => {
    const { log } = await startedService(
      devEnv({ ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true" }),
    );
    const warnings = log
      .events("config_warning")
      .filter((record) => record.code === "debug_log_rejected_candidates");
    expect(warnings).toEqual([
      expect.objectContaining({
        level: "warn",
        variables: ["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES"],
        msg: expect.stringContaining("may then hold private code"),
      }),
    ]);
  });
});

describe("warnings", () => {
  it("logs each configuration warning, naming variables only", async () => {
    const { log } = await startedService(
      devEnv({
        ASKFOLIO_LLM_BASE_URL: "https://llm.example/v1",
        ASKFOLIO_PROT: "8080",
        ASKFOLIO_PUBLIC_URL: "https://askfolio.example",
      }),
    );
    const codes = log.events("config_warning").map((record) => record.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "unknown_variable",
        "other_component_variable",
        "turnstile_test_keys",
        "generated_session_secret",
        "memory_state_store",
        "default_llm_prices",
      ]),
    );
    for (const record of log.events("config_warning")) {
      expect(record.level).toBe("warn");
      expect(record.variables).toEqual(expect.any(Array));
    }
    expect(log.text()).not.toContain("8080");
  });
});

describe("environment", () => {
  it("reads process.env in main.ts only (AGENTS.md rule 11)", async () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = (await readdir(src, { recursive: true })).filter((file) => file.endsWith(".ts"));
    const readers: string[] = [];
    for (const file of files) {
      if ((await readFile(join(src, file), "utf8")).includes("process.env")) readers.push(file);
    }
    expect(readers).toEqual(["main.ts"]);
  });

  it("starts from the parsed configuration, whatever process.env holds", async () => {
    vi.stubEnv("ASKFOLIO_PORT", "0");
    vi.stubEnv("ASKFOLIO_ENV", "production");
    try {
      const { service } = await startedService(devEnv());
      expect(service.config.env).toBe("development");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("server", () => {
  it("sets the timeouts of docs/06 §4.7 and answers on its port", async () => {
    const { service } = await startedService(devEnv());
    expect(service.server.headersTimeout).toBe(HTTP_HEADERS_TIMEOUT_MS);
    expect(service.server.requestTimeout).toBe(HTTP_REQUEST_TIMEOUT_MS);
    expect(service.server.keepAliveTimeout).toBe(HTTP_KEEP_ALIVE_TIMEOUT_MS);
    expect([HTTP_HEADERS_TIMEOUT_MS, HTTP_REQUEST_TIMEOUT_MS, HTTP_KEEP_ALIVE_TIMEOUT_MS]).toEqual([
      10_000, 30_000, 5000,
    ]);
    expect((await send(service.port)).status).toBe(200);
  });

  it("exits 1 when the port is taken", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, resolve));
    const port = (blocker.address() as { port: number }).port;
    try {
      const log = new LogCapture();
      const result = await startService(parseServiceConfig(devEnv()), {
        logDestination: log,
        stderr: new TextCapture(),
        port,
      });
      expect(result).toEqual({ ok: false, exitCode: 1 });
      expect(log.events("listen_failed")[0]?.errorCode).toBe("EADDRINUSE");
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
