// Degraded mode through the running service and the real HTTP caller (docs/05 §8.5, docs/03 §9,
// docs/10 §7; task 16 criteria 1, 2 and 6). The Convex HTTP caller runs over a fake `fetch`: no
// request leaves the process.
import { HealthResponseSchema } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_ORIGIN,
  devEnv,
  send,
  siteverifyStub,
  siteverifySuccess,
  startedService,
} from "../helpers.js";

const STATE_SECRET = "unreachable-store-secret-0123456789abcdef";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function start(fetch: typeof globalThis.fetch, env: Record<string, string> = {}) {
  return startedService(
    devEnv({
      ASKFOLIO_STATE_URL: "http://127.0.0.1:9",
      ASKFOLIO_STATE_SECRET: STATE_SECRET,
      ASKFOLIO_STATE_TIMEOUT_MS: "500",
      ASKFOLIO_LOG_LEVEL: "debug",
      ...env,
    }),
    { stateDeps: { fetch, turnstileFetch: siteverifyStub(siteverifySuccess()).fetch } },
  );
}

async function health(port: number) {
  return HealthResponseSchema.parse(JSON.parse((await send(port)).body));
}

function postSession(port: number) {
  return send(port, {
    method: "POST",
    path: "/v1/sessions",
    headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }),
  });
}

describe("a service whose state store is out of reach (criterion 6)", () => {
  it("starts degraded with an unreachable URL and creates sessions (201)", async () => {
    const { service, log } = await start(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await health(service.port)).toMatchObject({ state: "degraded", budget: "ok" });
    expect(log.events("state_degraded")).toMatchObject([
      { level: "error", operation: "budgetState", reason: "transport", errorClass: "TypeError" },
    ]);
    expect(log.events("startup_budget_failed")).toEqual([]);
    const created = await postSession(service.port);
    expect(created.status).toBe(201);
    expect(JSON.parse(created.body)).toMatchObject({ token: expect.stringMatching(/^af1\./) });
    expect(service.serviceState.holder.probing).toBe(true);
    expect(log.text()).not.toContain(STATE_SECRET);
  });

  it("switches on an HTTP 503 from the deployment", async () => {
    const { service } = await start(async () => json(503, { code: "Overloaded" }));
    expect(await health(service.port)).toMatchObject({ state: "degraded" });
    expect((await postSession(service.port)).status).toBe(201);
  });

  it("switches on a refusal by the deployment (HTTP 4xx, for example a plan cap)", async () => {
    const { service } = await start(async () => json(403, { code: "UsageLimitExceeded" }));
    expect(await health(service.port)).toMatchObject({ state: "degraded" });
  });

  it("switches on a call past ASKFOLIO_STATE_TIMEOUT_MS", async () => {
    const hang: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    const { service, log } = await start(hang, { ASKFOLIO_STATE_TIMEOUT_MS: "200" });
    expect(await health(service.port)).toMatchObject({ state: "degraded" });
    expect(log.events("state_degraded")).toMatchObject([{ reason: "timeout" }]);
  });

  it("never switches on a function failure: the request fails 500, health stays ok", async () => {
    const fetch: typeof globalThis.fetch = async (input) =>
      String(input).endsWith("/api/query")
        ? json(200, {
            status: "success",
            value: { day: "2026-10-22", totalUsd: 0, exhausted: false },
            logLines: [],
          })
        : json(200, {
            status: "error",
            errorMessage: "ArgumentValidationError: Value does not match validator.",
            logLines: [],
          });
    const { service, log } = await start(fetch);
    const refused = await postSession(service.port);
    expect(refused.status).toBe(500);
    expect(JSON.parse(refused.body)).toMatchObject({ error: { code: "internal_error" } });
    expect(await health(service.port)).toMatchObject({ state: "ok" });
    expect(log.events("state_degraded")).toEqual([]);
    expect(service.serviceState.holder.probing).toBe(false);
  });
});
