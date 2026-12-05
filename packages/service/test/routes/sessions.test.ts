// POST /v1/sessions (docs/03 §4.1, §2.1, §10; docs/06 §4.2-4.5, §9; acceptance criteria 2, 3,
// 4 and 6). Siteverify is stubbed (S14), the store is a MemoryStateStore or a ConvexStateStore over
// the convex-test deployment, the clock is fake: no test reaches the network.
import {
  CreateSessionResponseSchema,
  HealthResponseSchema,
  RESERVATION_RETRY_AFTER_SECONDS,
  RedactedString,
  type ServiceConfig,
  type StateStore,
} from "@askfolio/shared";
import {
  ConvexStateStore,
  MemoryStateStore,
  StateFunctionError,
  StateUnavailableError,
} from "@askfolio/state";
import { makeConvex, SECRET, testCaller } from "@askfolio/state/testing";
import { describe, expect, it, vi } from "vitest";
import { secondsUntilUtcMidnight } from "../../src/state/clock.js";
import { verifySessionToken } from "../../src/state/token.js";
import { createTurnstileClient } from "../../src/state/turnstile.js";
import {
  ALLOWED_ORIGIN,
  devConfig,
  type FakeClock,
  fakeClock,
  LogCapture,
  type SiteverifyAnswer,
  siteverifyStub,
  siteverifySuccess,
  T0,
  TEST_IP,
  testApp,
  testServiceState,
} from "../helpers.js";

const PRODUCTION_SECRET = "0x4AAAAAAA-production-turnstile-secret";
const DAY_MS = 86_400_000;

/** A store whose every call (operation and serialised arguments) is recorded. */
function recorded(inner: StateStore): { store: StateStore; calls: { op: string; args: string }[] } {
  const calls: { op: string; args: string }[] = [];
  const store = new Proxy(inner, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push({
          op: String(property),
          args: JSON.stringify(args, (_, v) => (v instanceof Uint8Array ? [...v] : v)),
        });
        return value.apply(target, args);
      };
    },
  });
  return { store, calls };
}

function setup(
  options: {
    config?: ServiceConfig;
    clock?: FakeClock;
    store?: StateStore;
    kind?: "memory" | "convex";
    answers?: SiteverifyAnswer[];
  } = {},
) {
  const clock = options.clock ?? fakeClock();
  const memory = new MemoryStateStore({ clock });
  const { store, calls } = recorded(options.store ?? memory);
  const siteverify = siteverifyStub(...(options.answers ?? [siteverifySuccess()]));
  const log = new LogCapture();
  const config = options.config ?? devConfig();
  const serviceState = testServiceState(config, {
    clock,
    store,
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    turnstileFetch: siteverify.fetch,
    log,
  });
  const { app } = testApp({ config, serviceState, log });
  const post = (
    body: unknown = { turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" },
    headers: Record<string, string> = {},
  ) =>
    app.request("/v1/sessions", {
      method: "POST",
      headers: {
        Origin: ALLOWED_ORIGIN,
        "Content-Type": "application/json",
        "Fly-Client-IP": TEST_IP,
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const health = async () =>
    HealthResponseSchema.parse(await (await app.request("/v1/health")).json());
  return { app, clock, memory, calls, siteverify, log, config, serviceState, post, health };
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

describe("POST /v1/sessions", () => {
  it("exchanges a verified Turnstile token for a session token (201)", async () => {
    const { post, config, memory, siteverify, log } = setup();
    const response = await post();
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get("access-control-expose-headers")).toBe("Retry-After");
    const body = CreateSessionResponseSchema.parse(await response.json());
    expect(body.token.startsWith("af1.")).toBe(true);
    expect(body.expiresAt).toBe("2026-10-22T12:15:30Z");
    expect(body.limits).toEqual({
      messagesPerSession: 120,
      jobOffersPerSession: 5,
      maxMessageChars: 4000,
      maxTurnsPerConversation: 40,
      jobOfferMaxPdfBytes: 5_242_880,
      jobOfferMaxPdfPages: 20,
      jobOfferMaxTextChars: 30_000,
      jobOfferMinTextChars: 200,
    });

    const session = verifySessionToken(body.token, config.sessionSecret, T0);
    expect(session).toEqual({
      sessionId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      createdAt: T0,
      expiresAt: T0 + 7200 * 1000,
    });

    const [record] = memory.inspect().sessions;
    expect(record).toMatchObject({
      session_id: session?.sessionId,
      created_at: T0,
      expires_at: T0 + 7_200_000,
      revoked: false,
      messages: 0,
      job_offers: 0,
    });
    expect(record?.ip_hash).toMatch(/^[0-9a-f]{32}$/);

    expect(siteverify.calls[0]?.get("response")).toBe("XXXX.DUMMY.TOKEN.XXXX");
    expect(siteverify.calls[0]?.get("remoteip")).toBe(TEST_IP);
    const [line] = log.events("request");
    expect(line).toMatchObject({ status: 201, route: "/v1/sessions", ipHash: record?.ip_hash });
    expect(log.text()).not.toContain(TEST_IP);
    expect(log.text()).not.toContain(body.token);
  });

  it("follows the configured TTL and limits", async () => {
    const { post } = setup({
      config: devConfig({
        ASKFOLIO_SESSION_TTL_SECONDS: "600",
        ASKFOLIO_SESSION_MAX_MESSAGES: "7",
        ASKFOLIO_PDF_MAX_PAGES: "3",
      }),
    });
    const body = CreateSessionResponseSchema.parse(await (await post()).json());
    expect(body.expiresAt).toBe("2026-10-22T10:25:30Z");
    expect(body.limits).toMatchObject({ messagesPerSession: 7, jobOfferMaxPdfPages: 3 });
  });

  it("refuses success: false with 403 turnstile_failed and no store call", async () => {
    const { post, calls, memory } = setup({
      answers: [{ body: { success: false, "error-codes": ["invalid-input-response"] } }],
    });
    const response = await post();
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe("turnstile_failed");
    expect(calls).toEqual([]);
    expect(memory.inspect().rate_counters).toEqual([]);
  });

  it("answers 503 service_unavailable after one retry with the same idempotency key on a timeout", async () => {
    const clock = fakeClock();
    const siteverify = siteverifyStub("hang");
    const { store, calls } = recorded(new MemoryStateStore({ clock }));
    const config = devConfig();
    const serviceState = testServiceState(config, {
      clock,
      store,
      turnstile: createTurnstileClient({
        secret: config.turnstileSecret,
        testSecret: config.turnstileTestSecret,
        allowedOrigins: config.allowedOrigins,
        development: true,
        fetch: siteverify.fetch,
        timeoutMs: 30,
      }),
    });
    const { app } = testApp({ config, serviceState });
    const response = await app.request("/v1/sessions", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }),
    });
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("service_unavailable");
    expect(siteverify.calls).toHaveLength(2);
    expect(siteverify.calls[1]?.get("idempotency_key")).toBe(
      siteverify.calls[0]?.get("idempotency_key"),
    );
    expect(calls).toEqual([]);
  });

  it("fails closed when Siteverify is unreachable", async () => {
    const { post, calls } = setup({ answers: ["network-error"] });
    const response = await post();
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("service_unavailable");
    expect(calls).toEqual([]);
  });

  it("refuses a hostname that is no allowed origin's host with a production secret (403)", async () => {
    const config = devConfig({ ASKFOLIO_TURNSTILE_SECRET: PRODUCTION_SECRET });
    expect(config.turnstileTestSecret).toBe(false);
    const refused = setup({ config, answers: [siteverifySuccess("evil.example")] });
    const response = await refused.post({ turnstileToken: "0.real-token" });
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe("turnstile_failed");
    expect(refused.calls).toEqual([]);

    const accepted = setup({ config, answers: [siteverifySuccess("localhost")] });
    expect((await accepted.post({ turnstileToken: "0.real-token" })).status).toBe(201);
    const wrongAction = setup({ config, answers: [siteverifySuccess("localhost", "other")] });
    expect((await wrongAction.post({ turnstileToken: "0.real-token" })).status).toBe(403);
  });

  it("does not check the hostname with a test secret (S11)", async () => {
    const { post } = setup({ answers: [siteverifySuccess("example.com", "")] });
    expect((await post()).status).toBe(201);
  });

  it("runs the generic checks first: none of them calls Siteverify or the store", async () => {
    const { app, post, siteverify, calls } = setup();
    const noOrigin = await app.request("/v1/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: "x" }),
    });
    expect(noOrigin.status).toBe(403);
    expect(await errorOf(noOrigin)).toBe("origin_not_allowed");
    expect((await post({ turnstileToken: "x" }, { "Content-Type": "text/plain" })).status).toBe(
      415,
    );
    for (const body of [
      {},
      { turnstileToken: "" },
      { turnstileToken: "x".repeat(2049) },
      { turnstileToken: 1 },
      { turnstileToken: "x", extra: true },
      "not json",
    ]) {
      const response = await post(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await errorOf(response)).toBe("invalid_request");
    }
    expect((await post({ turnstileToken: "x".repeat(2048) })).status).toBe(201);
    expect(siteverify.calls).toHaveLength(1);
    expect(calls.filter((call) => call.op === "createSession")).toHaveLength(1);
  });

  it("limits sessions per IP hash per UTC hour; a refusal consumes no counter", async () => {
    const { post, clock, memory } = setup();
    for (let n = 0; n < 20; n += 1) expect((await post()).status).toBe(201);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(await errorOf(refused)).toBe("rate_limited");
    expect(refused.headers.get("retry-after")).toBe("2670");
    expect(refused.headers.get("access-control-expose-headers")).toBe("Retry-After");
    const counters = memory.inspect().rate_counters;
    expect(counters).toHaveLength(1);
    expect(counters[0]).toMatchObject({ window: "hour", count: 20 });
    expect(counters[0]?.key).toMatch(/^ip:[0-9a-f]{32}:sessions$/);
    expect(memory.inspect().sessions).toHaveLength(20);

    // Another address has its own quota; the next UTC hour starts a new window.
    expect((await post(undefined, { "Fly-Client-IP": "198.51.100.9" })).status).toBe(201);
    clock.set(Date.UTC(2026, 9, 22, 11));
    expect((await post()).status).toBe(201);
  });

  it("aggregates IPv6 addresses to their /64 for the quota", async () => {
    const { post } = setup({ config: devConfig({ ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR: "2" }) });
    expect((await post(undefined, { "Fly-Client-IP": "2001:db8:5:6::1" })).status).toBe(201);
    expect((await post(undefined, { "Fly-Client-IP": "2001:db8:5:6::2" })).status).toBe(201);
    expect((await post(undefined, { "Fly-Client-IP": "2001:db8:5:6:a::3" })).status).toBe(429);
    expect((await post(undefined, { "Fly-Client-IP": "2001:db8:5:7::1" })).status).toBe(201);
  });

  it("refuses with 503 budget_exhausted once the day's spend reached the budget; ok the next day", async () => {
    const { post, clock, memory, health } = setup();
    await memory.recordSpend({
      now: T0,
      rows: [
        {
          at: T0,
          day: "2026-10-22",
          kind: "agent",
          request_id: "seed",
          model: "m",
          input_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          output_tokens: 1,
          cost_usd: 2,
          cost_source: "provider",
        },
      ],
    });
    expect((await health()).budget).toBe("ok");
    const refused = await post();
    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect((await health()).budget).toBe("exhausted");
    // The refusal tripped the kill switch (S60) and consumed no counter.
    expect(memory.inspect().daily_spend).toMatchObject([{ day: "2026-10-22", exhausted_at: T0 }]);
    expect(memory.inspect().rate_counters).toEqual([]);

    clock.set(Date.UTC(2026, 9, 23, 0, 0, 1));
    expect((await health()).budget).toBe("ok");
    expect((await post()).status).toBe(201);
  });

  it("refuses with 429 rate_limited, Retry-After 5, while other turns in flight reach the budget (task 63)", async () => {
    const { post, memory, health, serviceState } = setup();
    const seed = (cost: number) =>
      memory.recordSpend({
        now: T0,
        rows: [
          {
            at: T0,
            day: "2026-10-22",
            kind: "agent",
            request_id: "seed",
            model: "m",
            input_tokens: 1,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            output_tokens: 1,
            cost_usd: cost,
            cost_source: "provider",
          },
        ],
      });
    await seed(1.92);
    // Two turns in flight reserve 0.10, the new session's first turn 0.05: 1.92 + 0.15 reaches
    // the budget of 2, while one turn alone still fits (1.97 < 2).
    const grants = [
      serviceState.slots.acquire("AAAAAAAAAAAAAAAAAAAAAA"),
      serviceState.slots.acquire("BBBBBBBBBBBBBBBBBBBBBB"),
    ];
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(await errorOf(refused)).toBe("rate_limited");
    expect(refused.headers.get("retry-after")).toBe(String(RESERVATION_RETRY_AFTER_SECONDS));
    expect((await health()).budget).toBe("near_limit");
    expect(memory.inspect().daily_spend).toMatchObject([{ day: "2026-10-22", exhausted_at: null }]);
    expect(memory.inspect().rate_counters).toEqual([]);
    // The turns finish with a real cost that leaves budget: a session is created again.
    await seed(0.01);
    for (const grant of grants) if (grant.ok) grant.release();
    expect((await post()).status).toBe(201);
  });

  it("refuses with 503 budget_exhausted when no turn of a new session could run (task 63)", async () => {
    const { post, memory, health } = setup();
    // 1.95 + 0.05 is exactly 2: nothing in flight, but one turn no longer fits.
    await memory.recordSpend({
      now: T0,
      rows: [
        {
          at: T0,
          day: "2026-10-22",
          kind: "agent",
          request_id: "seed",
          model: "m",
          input_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          output_tokens: 1,
          cost_usd: 1.95,
          cost_source: "provider",
        },
      ],
    });
    const refused = await post();
    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect((await health()).budget).toBe("exhausted");
    expect(memory.inspect().daily_spend).toMatchObject([{ day: "2026-10-22", exhausted_at: T0 }]);
  });

  it("closes from the first request with a budget at or below one turn's reservation", async () => {
    const { post, health } = setup({ config: devConfig({ ASKFOLIO_DAILY_BUDGET_USD: "0.05" }) });
    const response = await post();
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("budget_exhausted");
    expect((await health()).budget).toBe("exhausted");
  });

  it("refuses everything with ASKFOLIO_DAILY_BUDGET_USD=0 (manual kill switch)", async () => {
    const { post, health } = setup({ config: devConfig({ ASKFOLIO_DAILY_BUDGET_USD: "0" }) });
    const response = await post();
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("budget_exhausted");
    expect((await health()).budget).toBe("exhausted");
  });

  it("passes the in-flight reservation to the store", async () => {
    const { post, calls, serviceState } = setup();
    const grant = serviceState.slots.acquire("AAAAAAAAAAAAAAAAAAAAAA");
    expect((await post()).status).toBe(201);
    const create = calls.find((call) => call.op === "createSession");
    expect(JSON.parse(create?.args ?? "[]")[0]).toMatchObject({
      reservedUsd: 0.05,
      budgetUsd: 2,
      limits: { rateSessionsPerIpPerHour: 20 },
    });
    if (grant.ok) grant.release();
  });

  it("refuses until 00:00 UTC after a provider 402, without a store call", async () => {
    const { post, clock, calls, serviceState, health } = setup();
    serviceState.budget.setProviderExhausted();
    const refused = await post();
    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect((await health()).budget).toBe("exhausted");
    expect(calls).toEqual([]);
    clock.set(T0 + DAY_MS);
    expect((await post()).status).toBe(201);
    expect((await health()).budget).toBe("ok");
  });

  it("never sends the raw client address to the store", async () => {
    const { post, calls, log } = setup();
    expect((await post()).status).toBe(201);
    expect((await post(undefined, { "Fly-Client-IP": "2001:db8:abcd:12::7" })).status).toBe(201);
    expect((await post(undefined, { "Fly-Client-IP": "::ffff:198.51.100.23" })).status).toBe(201);
    expect(calls.map((call) => call.op)).toEqual([
      "dailySalt",
      "createSession",
      "createSession",
      "createSession",
    ]);
    for (const call of calls) {
      for (const fragment of ["203.0.113", "2001:db8", "db8:abcd", "198.51.100", "::ffff"]) {
        expect(call.args).not.toContain(fragment);
      }
    }
    for (const fragment of ["203.0.113", "2001:db8", "198.51.100"]) {
      expect(log.text()).not.toContain(fragment);
    }
  });

  it("switches to degraded mode and still answers 201 when Convex is out of reach", async () => {
    const clock = fakeClock();
    const remote = new MemoryStateStore({ clock });
    vi.spyOn(remote, "createSession").mockRejectedValue(
      new StateUnavailableError("createSession", "timeout", "TimeoutError"),
    );
    const { post, health } = setup({ clock, store: remote, kind: "convex" });
    const response = await post();
    expect(response.status).toBe(201);
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
  });

  it("answers 500 internal_error on a function error, without switching", async () => {
    const clock = fakeClock();
    const remote = new MemoryStateStore({ clock });
    vi.spyOn(remote, "createSession").mockRejectedValue(
      new StateFunctionError("createSession", "invalid_argument", "ZodError"),
    );
    const { post, health } = setup({ clock, store: remote, kind: "convex" });
    const response = await post();
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toBe("internal_error");
    expect(await health()).toMatchObject({ state: "ok" });
  });

  it("works over ConvexStateStore and the Convex functions (convex-test caller)", async () => {
    const t = makeConvex();
    const store = new ConvexStateStore({
      caller: testCaller(t),
      secret: new RedactedString(SECRET),
    });
    const { post, config, health } = setup({
      store,
      config: devConfig({ ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR: "2" }),
    });
    const created = await post();
    expect(created.status).toBe(201);
    const body = CreateSessionResponseSchema.parse(await created.json());
    expect(verifySessionToken(body.token, config.sessionSecret, T0)).not.toBeNull();
    expect((await post()).status).toBe(201);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("2670");
    const sessions = await t.run((ctx) => ctx.db.query("sessions").collect());
    expect(sessions).toHaveLength(2);
    expect((await health()).budget).toBe("ok");
  });
});
