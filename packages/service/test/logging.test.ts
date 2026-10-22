// Logging and redaction (docs/06-security-and-abuse.md §8, §9, §13 "Logging"; acceptance
// criterion 11): no secret value, token, raw IP or request body in any log line.
import { describe, expect, it } from "vitest";
import { createLogger, REDACT_PATHS, REDACTED } from "../src/logger.js";
import {
  ALLOWED_ORIGIN,
  devConfig,
  devEnv,
  fixtureSnapshot,
  LogCapture,
  send,
  siteverifyStub,
  siteverifySuccess,
  startedService,
  testApp,
} from "./helpers.js";

const SECRETS = {
  ASKFOLIO_LLM_API_KEY: "sk-or-v1-llm-secret-value-0123456789",
  ASKFOLIO_JUDGE_API_KEY: "sk-proj-judge-secret-value-0123456789",
  ASKFOLIO_TURNSTILE_SECRET: "0x4AAAAAAA-turnstile-secret-value-0123",
  ASKFOLIO_SESSION_SECRET: "session-secret-value-0123456789-abcdefgh",
  ASKFOLIO_STATE_SECRET: "state-secret-value-0123456789-abcdefghij",
} as const;

describe("request logs", () => {
  it("carry no secret, token, raw IP or body", async () => {
    const { dir } = await fixtureSnapshot({ withPrivate: true });
    const { service, log } = await startedService(
      devEnv({
        ...SECRETS,
        ASKFOLIO_SNAPSHOT_DIR: dir,
        ASKFOLIO_STATE_URL: "https://example-123.convex.cloud",
        ASKFOLIO_LOG_LEVEL: "debug",
      }),
      {
        // Convex out of reach (no network in tests): degraded mode; Siteverify stubbed.
        stateDeps: {
          fetch: async () => {
            throw new TypeError("fetch failed");
          },
          turnstileFetch: siteverifyStub(siteverifySuccess()).fetch,
        },
      },
    );
    const token = "af1.eyJ2IjoxLCJzaWQiOiJzZWNyZXQifQ.token-mac-secret";
    const turnstileToken = "0.turnstile-token-secret-value";
    const message = "my password is hunter2-secret-message";
    const clientIp = "203.0.113.77";
    const requests: Parameters<typeof send>[1][] = [
      {
        method: "POST",
        path: "/v1/sessions",
        headers: {
          Origin: ALLOWED_ORIGIN,
          "Content-Type": "application/json",
          "Fly-Client-IP": clientIp,
        },
        body: JSON.stringify({ turnstileToken }),
      },
      {
        method: "POST",
        path: "/v1/chat?token=query-secret-value",
        headers: {
          Origin: ALLOWED_ORIGIN,
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Fly-Client-IP": clientIp,
        },
        body: JSON.stringify({ scope: "all", message }),
      },
      {
        method: "POST",
        path: "/v1/chat",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ scope: "all", message }),
      },
      { method: "GET", path: "/v1/health", headers: { "Fly-Client-IP": clientIp } },
      { method: "GET", path: "/v1/unknown-path-with-secret-value" },
    ];
    for (const request of requests) await send(service.port, request);

    const records = log.events("request");
    expect(records).toHaveLength(requests.length);
    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual(
        [
          "errorCode",
          "event",
          "ipHash",
          "latencyMs",
          "level",
          "method",
          "msg",
          "requestId",
          "route",
          "scope",
          "service",
          "status",
          "time",
        ].sort(),
      );
      // The session request carries the hash of its address (degraded mode answers it).
      expect(record.ipHash === null || /^[0-9a-f]{32}$/.test(String(record.ipHash))).toBe(true);
    }
    expect(records.map((record) => record.route)).toEqual([
      "/v1/sessions",
      "/v1/chat",
      "/v1/chat",
      "/v1/health",
      null,
    ]);

    const text = log.text();
    for (const secret of [
      ...Object.values(SECRETS),
      token,
      "token-mac-secret",
      turnstileToken,
      message,
      "hunter2",
      clientIp,
      "query-secret-value",
      "unknown-path-with-secret-value",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("time stamps in UTC and respect ASKFOLIO_LOG_LEVEL", async () => {
    const { service, log } = await startedService(devEnv({ ASKFOLIO_LOG_LEVEL: "warn" }));
    await send(service.port, { method: "GET", path: "/v1/unknown" });
    expect(log.events("request")).toEqual([]);
    expect(log.events("listening")).toEqual([]);
    const warnings = log.events("config_warning");
    expect(warnings.length).toBeGreaterThan(0);
    for (const record of warnings) expect(String(record.time)).toMatch(/Z$/);
  });

  it("warns once, naming the header only, when a POST lacks the configured client IP header", async () => {
    const { app, log } = testApp();
    const post = (headers: Record<string, string>) =>
      app.request("/v1/sessions", {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json", ...headers },
        body: "{}",
      });
    await app.request("/v1/health");
    await post({ "Fly-Client-IP": "203.0.113.5" });
    expect(log.events("client_ip_header_missing")).toEqual([]);
    await post({});
    await post({});
    const warnings = log.events("client_ip_header_missing");
    expect(warnings).toMatchObject([{ level: "warn", header: "fly-client-ip" }]);
    expect(log.text()).not.toContain("203.0.113.5");

    const socketOnly = testApp({ config: devConfig({ ASKFOLIO_CLIENT_IP_HEADER: "" }) });
    await socketOnly.app.request("/v1/sessions", { method: "POST", body: "{}" });
    expect(socketOnly.log.events("client_ip_header_missing")).toEqual([]);
  });

  it("log health at debug and other requests at info", async () => {
    const { app, log } = testApp();
    await app.request("/v1/health");
    await app.request("/v1/unknown");
    expect(log.events("request").map((record) => [record.route, record.level])).toEqual([
      ["/v1/health", "debug"],
      [null, "info"],
    ]);
  });
});

describe("redaction", () => {
  it("redacts secret fields at any of the first three levels", () => {
    const capture = new LogCapture();
    const logger = createLogger("debug", capture);
    logger.info({
      authorization: "Bearer top-secret-1",
      token: "top-secret-2",
      headers: { authorization: "Bearer top-secret-3", cookie: "top-secret-4" },
      request: { body: { turnstileToken: "top-secret-5" } },
      config: {
        sessionSecret: "top-secret-6",
        llmApiKey: "top-secret-7",
        judgeApiKey: "top-secret-8",
      },
      state: { secret: "top-secret-9" },
    });
    expect(capture.text()).not.toMatch(/top-secret-\d/);
    expect(capture.text()).toContain(REDACTED);
    expect(REDACT_PATHS).toContain("*.authorization");
  });

  it("writes configuration secrets as [redacted]", async () => {
    const { config, log } = testApp();
    const logger = createLogger("debug", log);
    logger.info({ event: "dump", config });
    expect(log.text()).not.toContain("test-llm-api-key-0123456789");
    expect(log.text()).toContain(REDACTED);
  });

  it("logs an error's class, message and stack, not the properties attached to it", () => {
    const capture = new LogCapture();
    const logger = createLogger("debug", capture);
    const error = Object.assign(new TypeError("failed"), { body: "attached-body-secret" });
    logger.error({ err: error }, "x");
    const [record] = capture.records();
    expect(record?.err).toEqual({
      type: "TypeError",
      message: "failed",
      stack: expect.any(String),
    });
    expect(capture.text()).not.toContain("attached-body-secret");
  });
});
