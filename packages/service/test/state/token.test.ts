// Session tokens (docs/03 §4.2, docs/06 §4.3; acceptance criterion 1): every failure is the same
// `401 unauthorized`, whatever the reason.
import { createHmac } from "node:crypto";
import {
  RedactedString,
  SESSION_TOKEN_MAX_CHARS,
  SessionTokenPayloadSchema,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { errorResponse } from "../../src/http-errors.js";
import { bearerTokenCheck, newRequestState, UNAUTHORIZED } from "../../src/pipeline.js";
import {
  bearerTokenOf,
  issueSessionToken,
  newSessionId,
  verifySessionToken,
} from "../../src/state/token.js";
import { T0 } from "../helpers.js";

const SECRET = new RedactedString("session-secret-0123456789-abcdefghijkl");
const PREVIOUS = new RedactedString("previous-secret-0123456789-abcdefghijk");
const SID = "qX3fAbCdEfGhIjKlMnOpQr";
const TTL = 7200;

function sign(payload: string, secret = SECRET): string {
  const signed = `af1.${payload}`;
  return `${signed}.${createHmac("sha256", secret.reveal()).update(signed).digest("base64url")}`;
}

function encode(claims: unknown): string {
  return Buffer.from(JSON.stringify(claims)).toString("base64url");
}

/** A validly signed token of exactly `length` characters (the payload JSON padded with spaces). */
function tokenOfLength(length: number): string {
  const claims = JSON.stringify({ v: 1, sid: SID, iat: T0 / 1000, exp: T0 / 1000 + TTL });
  for (let pad = 0; pad < 400; pad += 1) {
    const token = sign(Buffer.from(claims + " ".repeat(pad)).toString("base64url"));
    if (token.length === length) return token;
  }
  throw new Error("no padding reaches the length");
}

/** The response a route sends for a token, through the real bearer check. */
async function answer(token: string | null): Promise<{ status: number; body: string } | null> {
  const headers = token === null ? undefined : { Authorization: `Bearer ${token}` };
  const state = newRequestState(new Request("http://localhost/v1/chat", { headers }));
  const rejection = await bearerTokenCheck(SECRET, () => T0)(state);
  if (rejection === null) return null;
  const response = errorResponse(rejection);
  return { status: response.status, body: await response.text() };
}

describe("session token", () => {
  it("issues an af1. token whose payload follows the contract and that verifies", () => {
    const issued = issueSessionToken(SECRET, SID, T0, TTL);
    expect(issued.token.startsWith("af1.")).toBe(true);
    expect(issued.token.split(".")).toHaveLength(3);
    expect(issued.token.length).toBeLessThanOrEqual(SESSION_TOKEN_MAX_CHARS);
    expect(issued.token).not.toContain("=");
    const [, payload = ""] = issued.token.split(".");
    const claims = SessionTokenPayloadSchema.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString()),
    );
    expect(claims).toEqual({ v: 1, sid: SID, iat: T0 / 1000, exp: T0 / 1000 + TTL });
    expect(verifySessionToken(issued.token, SECRET, T0)).toEqual({
      sessionId: SID,
      createdAt: T0,
      expiresAt: T0 + TTL * 1000,
    });
  });

  it("checks expiry against now: valid until exp, refused from exp on (fixed, not sliding)", () => {
    const { token } = issueSessionToken(SECRET, SID, T0, TTL);
    expect(verifySessionToken(token, SECRET, T0 + TTL * 1000 - 1)).not.toBeNull();
    expect(verifySessionToken(token, SECRET, T0 + TTL * 1000)).toBeNull();
  });

  it("generates 16-byte base64url session ids", () => {
    const id = newSessionId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(id, "base64url")).toHaveLength(16);
    expect(newSessionId()).not.toBe(id);
  });

  it("refuses every bad token with the same 401 body", async () => {
    const { token } = issueSessionToken(SECRET, SID, T0, TTL);
    const [prefix, payload = "", mac = ""] = token.split(".");
    const tamperedPayload = encode({
      v: 1,
      sid: "AAAAAAAAAAAAAAAAAAAAAA",
      iat: T0 / 1000,
      exp: 9e9,
    });
    const flipped = `${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`;
    const cases: Record<string, string | null> = {
      missing: null,
      "tampered payload": `${prefix}.${tamperedPayload}.${mac}`,
      "tampered MAC": `${prefix}.${payload}.${flipped}`,
      expired: issueSessionToken(SECRET, SID, T0 - TTL * 1000, TTL).token,
      "previous secret": issueSessionToken(PREVIOUS, SID, T0, TTL).token,
      "257 characters": `${tokenOfLength(256)}A`,
      "two parts": `${prefix}.${payload}`,
      "four parts": `${token}.x`,
      "other prefix": token.replace(/^af1\./, "af2."),
      "version 2": sign(encode({ v: 2, sid: SID, iat: T0 / 1000, exp: T0 / 1000 + TTL })),
      "unknown claim": sign(encode({ v: 1, sid: SID, iat: T0 / 1000, exp: 9e9, ip: "x" })),
      "payload not JSON": sign(Buffer.from("not json").toString("base64url")),
      empty: "",
    };
    const bodies = new Set<string>();
    for (const [name, value] of Object.entries(cases)) {
      const response = await answer(value);
      expect(response, name).not.toBeNull();
      expect(response?.status, name).toBe(401);
      bodies.add(response?.body ?? "");
    }
    expect([...bodies]).toEqual([
      JSON.stringify({
        error: { code: "unauthorized", message: "The session is missing, invalid or expired." },
      }),
    ]);
    expect(UNAUTHORIZED.code).toBe("unauthorized");
    expect(cases["257 characters"]).toHaveLength(257);
  });

  it("accepts a valid token of 256 characters, the maximum", () => {
    const token = tokenOfLength(SESSION_TOKEN_MAX_CHARS);
    expect(verifySessionToken(token, SECRET, T0)?.sessionId).toBe(SID);
  });

  it("accepts a valid bearer token and records the session for admission", async () => {
    const { token } = issueSessionToken(SECRET, SID, T0, TTL);
    const state = newRequestState(
      new Request("http://localhost/v1/chat", { headers: { Authorization: `bearer  ${token}` } }),
    );
    expect(await bearerTokenCheck(SECRET, () => T0 + 1000)(state)).toBeNull();
    expect(state.session?.sessionId).toBe(SID);
  });

  it("reads the Bearer scheme only", () => {
    expect(bearerTokenOf(null)).toBeNull();
    expect(bearerTokenOf("Basic abc")).toBeNull();
    expect(bearerTokenOf("Bearer")).toBeNull();
    expect(bearerTokenOf("Bearer ")).toBeNull();
    expect(bearerTokenOf("Bearer abc")).toBe("abc");
  });
});
