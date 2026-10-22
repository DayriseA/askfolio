// Turnstile Siteverify client (docs/03 §4.3, docs/06 §4.3, S11, S14). Siteverify is stubbed by
// injection: no test reaches Cloudflare.
import { RedactedString, TURNSTILE_SITEVERIFY_TIMEOUT_MS } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  acceptedHostnames,
  createTurnstileClient,
  SITEVERIFY_URL,
  type TurnstileClientOptions,
} from "../../src/state/turnstile.js";
import { siteverifyStub, siteverifySuccess } from "../helpers.js";

const PRODUCTION_SECRET = new RedactedString("0x4AAAAAAA-production-secret-value");
const TEST_SECRET = new RedactedString("1x0000000000000000000000000000000AA");

function client(fetch: typeof globalThis.fetch, overrides: Partial<TurnstileClientOptions> = {}) {
  return createTurnstileClient({
    secret: PRODUCTION_SECRET,
    testSecret: false,
    allowedOrigins: ["https://jane.dev", "https://www.jane.dev:8443"],
    development: false,
    fetch,
    timeoutMs: 50,
    ...overrides,
  });
}

describe("Turnstile Siteverify", () => {
  it("posts secret, response, remoteip and an idempotency key to Siteverify", async () => {
    let url = "";
    const stub = siteverifyStub(siteverifySuccess("jane.dev"));
    const fetch = ((input: unknown, init?: RequestInit) => {
      url = String(input);
      return stub.fetch(input as string, init);
    }) as typeof globalThis.fetch;
    expect(await client(fetch).verify("token-value", "203.0.113.7")).toEqual({ ok: true });
    expect(url).toBe(SITEVERIFY_URL);
    const [form] = stub.calls;
    expect(form?.get("secret")).toBe(PRODUCTION_SECRET.reveal());
    expect(form?.get("response")).toBe("token-value");
    expect(form?.get("remoteip")).toBe("203.0.113.7");
    expect(form?.get("idempotency_key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("omits remoteip when the client address is unknown", async () => {
    const stub = siteverifyStub(siteverifySuccess("jane.dev"));
    await client(stub.fetch).verify("t", null);
    expect(stub.calls[0]?.has("remoteip")).toBe(false);
  });

  it("refuses success: false with Cloudflare's error codes", async () => {
    const stub = siteverifyStub({
      body: { success: false, "error-codes": ["timeout-or-duplicate"] },
    });
    expect(await client(stub.fetch).verify("t", null)).toEqual({
      ok: false,
      kind: "failed",
      reason: ["timeout-or-duplicate"],
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("checks the hostname against the allowed origins with a production secret", async () => {
    for (const [hostname, ok] of [
      ["jane.dev", true],
      ["www.jane.dev", true],
      ["evil.example", false],
      ["localhost", false],
      [undefined, false],
    ] as const) {
      const stub = siteverifyStub({ body: { success: true, hostname } });
      const outcome = await client(stub.fetch).verify("t", null);
      expect(outcome.ok, String(hostname)).toBe(ok);
      if (!outcome.ok) expect(outcome.kind).toBe("failed");
    }
  });

  it("also accepts localhost in development (S11)", async () => {
    const stub = siteverifyStub(siteverifySuccess("localhost"));
    expect((await client(stub.fetch, { development: true }).verify("t", null)).ok).toBe(true);
    expect(acceptedHostnames(["https://jane.dev"], true)).toEqual(
      new Set(["jane.dev", "localhost"]),
    );
  });

  it("checks the action when present", async () => {
    for (const [action, ok] of [
      ["askfolio_session", true],
      [undefined, true],
      ["", true],
      ["other_action", false],
    ] as const) {
      const stub = siteverifyStub({ body: { success: true, hostname: "jane.dev", action } });
      expect((await client(stub.fetch).verify("t", null)).ok, String(action)).toBe(ok);
    }
  });

  it("skips the hostname and action checks with a test secret (S11)", async () => {
    const stub = siteverifyStub({
      body: { success: true, hostname: "example.com", action: "anything" },
    });
    const outcome = await client(stub.fetch, { secret: TEST_SECRET, testSecret: true }).verify(
      "XXXX.DUMMY.TOKEN.XXXX",
      null,
    );
    expect(outcome.ok).toBe(true);
  });

  it("retries a timeout once with the same idempotency key, then fails closed", async () => {
    const stub = siteverifyStub("hang");
    const outcome = await client(stub.fetch).verify("t", null);
    expect(outcome).toEqual({ ok: false, kind: "unavailable", reason: "timeout" });
    expect(stub.calls).toHaveLength(2);
    const [first, second] = stub.calls;
    expect(second?.get("idempotency_key")).toBe(first?.get("idempotency_key"));
  });

  it("retries a network error once and accepts the retry's answer", async () => {
    const stub = siteverifyStub("network-error", siteverifySuccess("jane.dev"));
    expect(await client(stub.fetch).verify("t", null)).toEqual({ ok: true });
    expect(stub.calls).toHaveLength(2);
  });

  it("treats an HTTP 5xx as unreachable and an unreadable answer as unavailable", async () => {
    const down = siteverifyStub({ status: 502, body: {} });
    expect(await client(down.fetch).verify("t", null)).toMatchObject({ kind: "unavailable" });
    expect(down.calls).toHaveLength(2);
    const garbled = siteverifyStub({ body: "not an object" });
    expect(await client(garbled.fetch).verify("t", null)).toMatchObject({
      kind: "unavailable",
      reason: "unreadable",
    });
    expect(garbled.calls).toHaveLength(1);
  });

  it("uses a new idempotency key for each verification", async () => {
    const stub = siteverifyStub(siteverifySuccess("jane.dev"));
    const verifier = client(stub.fetch);
    await verifier.verify("a", null);
    await verifier.verify("b", null);
    expect(stub.calls[0]?.get("idempotency_key")).not.toBe(stub.calls[1]?.get("idempotency_key"));
  });

  it("bounds each attempt by the 5 s timeout of docs/03 §4.3 by default", () => {
    expect(TURNSTILE_SITEVERIFY_TIMEOUT_MS).toBe(5000);
  });
});
