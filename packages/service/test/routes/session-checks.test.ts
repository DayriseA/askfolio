// The bearer token and concurrency checks on the chat and job-offer routes (docs/03 §2.1, §4.2,
// §10; acceptance criteria 1 and 5). The routes themselves are stubs until tasks 20 and 21: once
// both checks pass they answer `503`, and the slot is released by the route's `finally`.
import { RedactedString } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { issueSessionToken } from "../../src/state/token.js";
import {
  ALLOWED_ORIGIN,
  bearer,
  siteverifyStub,
  siteverifySuccess,
  T0,
  TEST_IP,
  TEST_SESSION_SECRET,
  testApp,
} from "../helpers.js";

const SID = "AbCdEfGhIjKlMnOpQrStUv";

function post(headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json", ...headers },
    body: "{}",
  };
}

describe("session checks on the agent routes", () => {
  it("answers 401 with one body for a missing, malformed, expired or foreign token", async () => {
    const { app } = testApp();
    const secret = new RedactedString(TEST_SESSION_SECRET);
    const headers = [
      {},
      { Authorization: "Bearer not-a-token" },
      { Authorization: `Bearer ${issueSessionToken(secret, SID, T0 - 7_200_000, 7200).token}` },
      bearer("another-session-secret-0123456789-abcdef"),
      { Authorization: `Basic ${issueSessionToken(secret, SID, T0, 7200).token}` },
    ];
    const bodies = new Set<string>();
    for (const path of ["/v1/chat", "/v1/job-offer"]) {
      for (const header of headers) {
        const response = await app.request(path, post(header));
        expect(response.status).toBe(401);
        expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
        bodies.add(await response.text());
      }
    }
    expect(bodies.size).toBe(1);
  });

  it("lets a valid token through to the stub and releases its slot", async () => {
    const { app, serviceState } = testApp();
    for (const path of ["/v1/chat", "/v1/job-offer"]) {
      const response = await app.request(path, post(bearer()));
      expect(response.status).toBe(503);
      expect(serviceState.slots.inFlight()).toBe(0);
    }
  });

  it("refuses a turn of a session that already holds its slot: 429, Retry-After 5", async () => {
    const { app, serviceState } = testApp();
    const { token } = issueSessionToken(new RedactedString(TEST_SESSION_SECRET), SID, T0, 7200);
    const grant = serviceState.slots.acquire(SID);
    const response = await app.request("/v1/chat", post({ Authorization: `Bearer ${token}` }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("access-control-expose-headers")).toBe("Retry-After");
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "rate_limited",
    );
    expect(serviceState.slots.inFlight()).toBe(1);
    if (grant.ok) grant.release();
    expect((await app.request("/v1/chat", post({ Authorization: `Bearer ${token}` }))).status).toBe(
      503,
    );
  });

  it("accepts the token issued by POST /v1/sessions", async () => {
    const { app } = testApp({ turnstileFetch: siteverifyStub(siteverifySuccess()).fetch });
    const created = await app.request("/v1/sessions", {
      method: "POST",
      headers: {
        Origin: ALLOWED_ORIGIN,
        "Content-Type": "application/json",
        "Fly-Client-IP": TEST_IP,
      },
      body: JSON.stringify({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }),
    });
    expect(created.status).toBe(201);
    const { token } = (await created.json()) as { token: string };
    const chat = await app.request("/v1/chat", post({ Authorization: `Bearer ${token}` }));
    expect(chat.status).toBe(503);
  });
});
