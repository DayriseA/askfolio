// CORS and origin allowlist (docs/03-api-contract.md §3; acceptance criterion 7).
import { describe, expect, it } from "vitest";
import { ALLOWED_ORIGIN, corsHeaderNames, devConfig, testApp } from "./helpers.js";

const POST_PATHS = ["/v1/sessions", "/v1/chat", "/v1/job-offer"] as const;

function preflight(origin?: string): RequestInit {
  const headers: Record<string, string> = {
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization,content-type",
  };
  if (origin !== undefined) headers.Origin = origin;
  return { method: "OPTIONS", headers };
}

describe("preflight", () => {
  it.each(POST_PATHS)("answers 204 with exactly the §3 headers on %s", async (path) => {
    const { app } = testApp();
    const response = await app.request(path, preflight(ALLOWED_ORIGIN));
    expect(response.status).toBe(204);
    expect(Object.fromEntries(response.headers)).toEqual({
      "access-control-allow-origin": ALLOWED_ORIGIN,
      vary: "Origin",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type",
      "access-control-max-age": "600",
    });
    expect(await response.text()).toBe("");
  });

  it.each([
    ["an unlisted origin", "https://evil.example"],
    ["an absent origin", undefined],
    ["the null origin", "null"],
    ["a listed origin with a trailing slash", `${ALLOWED_ORIGIN}/`],
    ["a listed origin with another port", "http://localhost:5174"],
    ["a listed origin with another scheme", "https://localhost:5173"],
  ])("refuses %s with 403 origin_not_allowed and no CORS header", async (_, origin) => {
    const { app } = testApp();
    for (const path of POST_PATHS) {
      const response = await app.request(path, preflight(origin));
      expect(response.status).toBe(403);
      expect(corsHeaderNames(response.headers)).toEqual([]);
      expect(response.headers.get("vary")).toBeNull();
      expect(await response.json()).toEqual({
        error: { code: "origin_not_allowed", message: expect.any(String) },
      });
    }
  });

  it("accepts every configured origin, and only those", async () => {
    const config = devConfig({
      ASKFOLIO_ALLOWED_ORIGINS: "https://jane.dev,https://www.jane.dev,http://localhost:5173",
    });
    const { app } = testApp({ config });
    for (const origin of ["https://jane.dev", "https://www.jane.dev", "http://localhost:5173"]) {
      const response = await app.request("/v1/chat", preflight(origin));
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
    const other = await app.request("/v1/chat", preflight("https://jane.dev.evil.example"));
    expect(other.status).toBe(403);
  });
});

describe("POST", () => {
  it.each(POST_PATHS)("refuses %s without Origin with 403 and no CORS header", async (path) => {
    const { app } = testApp();
    const response = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(corsHeaderNames(response.headers)).toEqual([]);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "origin_not_allowed",
    );
  });

  it("refuses an unlisted origin before reading the body", async () => {
    const { app } = testApp();
    let pulled = false;
    // highWaterMark 0: the stream is pulled only when someone reads it.
    const body = new ReadableStream(
      {
        pull() {
          pulled = true;
          throw new Error("the body must not be read");
        },
      },
      { highWaterMark: 0 },
    );
    const response = await app.request("/v1/chat", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(response.status).toBe(403);
    expect(pulled).toBe(false);
  });

  it.each(POST_PATHS)(
    "adds the POST CORS headers to %s responses, errors included",
    async (path) => {
      const { app } = testApp();
      // A wrong content type: an error answered after the origin check.
      const response = await app.request(path, {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "text/plain" },
        body: "hello",
      });
      expect(response.status).toBe(415);
      expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
      expect(response.headers.get("vary")).toBe("Origin");
      expect(response.headers.get("access-control-expose-headers")).toBe("Retry-After");
      expect(corsHeaderNames(response.headers)).toEqual([
        "access-control-allow-origin",
        "access-control-expose-headers",
      ]);
    },
  );
});

describe("health", () => {
  it("is readable from any origin, without credentials", async () => {
    const { app } = testApp();
    const response = await app.request("/v1/health", {
      headers: { Origin: "https://any.example" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(corsHeaderNames(response.headers)).toEqual(["access-control-allow-origin"]);
  });
});

describe("credentials", () => {
  it("never sends Access-Control-Allow-Credentials", async () => {
    const { app } = testApp();
    const requests: [string, RequestInit][] = [
      ["/v1/health", {}],
      ["/v1/chat", preflight(ALLOWED_ORIGIN)],
      ["/v1/chat", preflight("https://evil.example")],
      [
        "/v1/chat",
        {
          method: "POST",
          headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
          body: "{}",
        },
      ],
    ];
    for (const [path, init] of requests) {
      const response = await app.request(path, init);
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });
});
