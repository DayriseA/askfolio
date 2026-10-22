// The request pipeline and HTTP conventions (docs/03-api-contract.md §1, §2, §2.1; acceptance
// criteria 8 and 9).
import { connect } from "node:net";
import { ChatRequestSchema, HealthResponseSchema } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  bodySizeCheck,
  CHECK_ORDER,
  type Check,
  type CheckName,
  contentTypeCheck,
  newRequestState,
  parseMediaType,
  readBodyWithin,
  runChecks,
  schemaCheck,
  scopeCheck,
} from "../src/pipeline.js";
import { loadSnapshot } from "../src/snapshot/load.js";
import {
  ALLOWED_ORIGIN,
  bearer,
  devConfig,
  devEnv,
  fixtureSnapshot,
  startedService,
  TEST_SESSION_SECRET,
  testApp,
} from "./helpers.js";

/** A POST from the allowed origin, with a valid session token for the chat and job-offer stubs. */
const json = (body: string, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json", ...bearer(), ...headers },
  body,
});

/** A valid chat body: without a loaded snapshot, the scope check answers 503. */
const VALID_CHAT = JSON.stringify({ scope: "all", message: "hi" });

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

describe("conventions", () => {
  it("answers an unknown path with 404 not_found", async () => {
    const { app } = testApp();
    for (const path of ["/v1/unknown", "/", "/v2/health", "/v1/health/", "/v1/chat/x"]) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: { code: "not_found", message: expect.any(String) },
      });
    }
  });

  it("answers a known path with a wrong method with 405 invalid_request and Allow", async () => {
    const { app } = testApp();
    const chat = await app.request("/v1/chat");
    expect(chat.status).toBe(405);
    expect(chat.headers.get("allow")).toBe("POST, OPTIONS");
    expect(await errorCode(chat)).toBe("invalid_request");
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      for (const path of ["/v1/sessions", "/v1/job-offer"]) {
        const response = await app.request(path, { method });
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("POST, OPTIONS");
      }
    }
    const health = await app.request("/v1/health", { method: "POST" });
    expect(health.status).toBe(405);
    expect(health.headers.get("allow")).toBe("GET, HEAD");
  });

  it("sends the JSON headers on every non-stream response", async () => {
    const { app } = testApp();
    const responses = [
      await app.request("/v1/health"),
      await app.request("/v1/unknown"),
      await app.request("/v1/chat"),
      await app.request("/v1/chat", json("{}")),
      await app.request("/v1/chat", {
        method: "OPTIONS",
        headers: { Origin: "https://x.example" },
      }),
    ];
    for (const response of responses) {
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("answers an unexpected failure with internal_error, logged with its request id", async () => {
    const { app, log } = testApp();
    app.get("/test/throw", () => {
      throw new Error("boom with detail");
    });
    const response = await app.request("/test/throw");
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("internal_error");
    expect(body.error.message).not.toContain("boom");
    const [logged] = log.events("internal_error");
    expect(logged?.requestId).toEqual(expect.any(String));
    const [request] = log.events("request");
    expect(request?.requestId).toBe(logged?.requestId);
    expect(request?.errorCode).toBe("internal_error");
  });

  it("serves HEAD on health without a body", async () => {
    const { app } = testApp();
    const response = await app.request("/v1/health", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });
});

describe("order of checks", () => {
  it("runs checks in CHECK_ORDER whatever order they are given in, and stops at the first rejection", async () => {
    const called: CheckName[] = [];
    const record =
      (name: CheckName, refuse = false): Check =>
      () => {
        called.push(name);
        return refuse ? { code: "invalid_request" } : null;
      };
    const reversed = [...CHECK_ORDER].reverse();
    const checks = Object.fromEntries(reversed.map((name) => [name, record(name)]));
    const state = newRequestState(new Request("http://localhost/v1/chat", { method: "POST" }));
    expect(await runChecks(state, checks)).toBeNull();
    expect(called).toEqual([...CHECK_ORDER]);

    called.length = 0;
    const rejection = await runChecks(state, { ...checks, schema: record("schema", true) });
    expect(rejection?.code).toBe("invalid_request");
    // Nothing after the schema ran: no scope, no slot, no admission, no extraction.
    expect(called).toEqual(CHECK_ORDER.slice(0, CHECK_ORDER.indexOf("schema") + 1));
  });

  it("follows docs/03 §2.1", () => {
    expect(CHECK_ORDER).toEqual([
      "origin",
      "accepting",
      "contentType",
      "bodySize",
      "bearerToken",
      "schema",
      "scope",
      "concurrency",
      "admission",
      "pdfExtraction",
    ]);
  });

  it("checks the origin before the content type, and the content type before the body size", async () => {
    const { app } = testApp();
    const big = "x".repeat(70_000);
    const noOrigin = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: big,
    });
    expect(noOrigin.status).toBe(403);
    const wrongType = await app.request("/v1/chat", json(big, { "Content-Type": "text/plain" }));
    expect(wrongType.status).toBe(415);
    const tooBig = await app.request("/v1/chat", json(big));
    expect(tooBig.status).toBe(413);
    expect(await errorCode(tooBig)).toBe("payload_too_large");
  });

  it("keeps the generic checks on the routes; chat and job offer check their body", async () => {
    const { app } = testApp();
    // An unknown field fails the job-offer body schema (S56); a valid body without a snapshot is 503.
    const unknownField = await app.request("/v1/job-offer", json('{"x":1}'));
    expect(unknownField.status).toBe(400);
    expect(await errorCode(unknownField)).toBe("invalid_request");
    const offer = await app.request(
      "/v1/job-offer",
      json(JSON.stringify({ text: "x ".repeat(150) })),
    );
    expect(offer.status).toBe(503);
    expect(await errorCode(offer)).toBe("service_unavailable");
    // An unknown field fails the chat body schema (S56); a valid body without a snapshot is 503.
    const chat = await app.request("/v1/chat", json('{"x":1}'));
    expect(chat.status).toBe(400);
    expect(await errorCode(chat)).toBe("invalid_request");
    const noSnapshot = await app.request("/v1/chat", json(VALID_CHAT));
    expect(noSnapshot.status).toBe(503);
    expect(await errorCode(noSnapshot)).toBe("service_unavailable");
    // The sessions route is complete: an unknown field fails its body schema (S56).
    const sessions = await app.request("/v1/sessions", json('{"x":1}'));
    expect(sessions.status).toBe(400);
    expect(await errorCode(sessions)).toBe("invalid_request");
  });

  it("refuses new POSTs while draining, after the origin check", async () => {
    const { app } = testApp({ draining: () => true });
    const response = await app.request("/v1/chat", json("{}"));
    expect(response.status).toBe(503);
    expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get("connection")).toBe("close");
    const unknown = await app.request("/v1/chat", { method: "POST", body: "{}" });
    expect(unknown.status).toBe(403);
    const health = await app.request("/v1/health");
    expect(health.status).toBe(200);
  });
});

describe("content type", () => {
  it.each([
    ["application/json", "json"],
    ["application/json; charset=utf-8", "json"],
    ["Application/JSON; Charset=UTF-8", "json"],
    ['application/json; charset="utf-8"', "json"],
  ])("accepts %s as JSON", async (value) => {
    const { app } = testApp();
    const response = await app.request("/v1/chat", json(VALID_CHAT, { "Content-Type": value }));
    expect(response.status).toBe(503);
  });

  it.each([
    "text/plain",
    "application/json; charset=latin1",
    "application/problem+json",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "json",
    "application/json/x",
    "",
  ])("refuses %j on chat with 415", async (value) => {
    const { app } = testApp();
    const response = await app.request("/v1/chat", json("{}", { "Content-Type": value }));
    expect(response.status).toBe(415);
    expect(await errorCode(response)).toBe("unsupported_media_type");
  });

  it("refuses a missing Content-Type", async () => {
    const { app } = testApp();
    const response = await app.request("/v1/sessions", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN },
      body: new Uint8Array([123, 125]),
    });
    expect(response.status).toBe(415);
  });

  it("accepts multipart on the job-offer route only", async () => {
    const { app } = testApp();
    const multipart = { "Content-Type": "multipart/form-data; boundary=----askfolio" };
    // Accepted by the content-type check, then refused by the multipart parser: no part.
    expect((await app.request("/v1/job-offer", json("--", multipart))).status).toBe(400);
    expect((await app.request("/v1/sessions", json("--", multipart))).status).toBe(415);
  });

  it("parses media types", () => {
    expect(parseMediaType("text/plain")?.type).toBe("text/plain");
    expect(parseMediaType('a/b; x=1; y="2"')?.parameters).toEqual(
      new Map([
        ["x", "1"],
        ["y", "2"],
      ]),
    );
    expect(parseMediaType("a/b;")).not.toBeNull();
    expect(parseMediaType("a")).toBeNull();
    expect(parseMediaType("a/b; novalue")).toBeNull();
    expect(parseMediaType("a b/c")).toBeNull();
  });
});

describe("body size", () => {
  const limit = devConfig().maxJsonBodyBytes;

  it("accepts a body at the limit and refuses one byte more", async () => {
    const { app } = testApp();
    const at = `"${"x".repeat(limit - 2)}"`;
    // Read in full, then refused by the body schema.
    expect((await app.request("/v1/chat", json(at))).status).toBe(400);
    const over = `"${"x".repeat(limit - 1)}"`;
    const response = await app.request("/v1/chat", json(over));
    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBe("close");
  });

  it("applies the job-offer limits per media type", async () => {
    const config = devConfig({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET });
    const { app } = testApp({ config });
    const text = "x".repeat(config.maxJsonBodyBytes + 10);
    // Above the chat limit, below the pasted job-offer limit: read, then refused by the schema.
    expect((await app.request("/v1/job-offer", json(text))).status).toBe(400);
    expect((await app.request("/v1/chat", json(text))).status).toBe(413);
    const pasted = "x".repeat(config.jobOfferMaxBodyBytes + 1);
    expect((await app.request("/v1/job-offer", json(pasted))).status).toBe(413);
  });

  it("refuses a declared Content-Length above the limit without reading the body", async () => {
    let pulls = 0;
    // highWaterMark 0: the stream is pulled only when someone reads it.
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("http://localhost/v1/chat", {
      method: "POST",
      headers: { "Content-Length": String(limit + 1) },
      body,
      duplex: "half",
    } as RequestInit);
    const result = await readBodyWithin(request, limit);
    expect(result.ok).toBe(false);
    expect(pulls).toBe(0);
  });

  it("stops reading a stream as soon as it passes the limit", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1024;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("http://localhost/v1/chat", {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);
    const result = await readBodyWithin(request, 10_000);
    expect(result.ok).toBe(false);
    // The tenth 1 KiB chunk passes the limit; nothing more is read.
    expect(pulled).toBe(10 * 1024);
  });

  it("refuses a streamed body over the limit on a real socket without draining it", async () => {
    const { service } = await startedService(devEnv());
    const total = 64 * 1024 * 1024;
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    const outcome = await new Promise<{ response: string; sent: number }>((resolve) => {
      const socket = connect(service.port, "127.0.0.1");
      let response = "";
      let sent = 0;
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        socket.destroy();
        resolve({ response, sent });
      };
      socket.on("data", (data: Buffer) => {
        response += data.toString("latin1");
      });
      socket.on("error", finish);
      socket.on("close", finish);
      socket.write(
        "POST /v1/chat HTTP/1.1\r\nHost: localhost\r\n" +
          `Origin: ${ALLOWED_ORIGIN}\r\nContent-Type: application/json\r\n` +
          "Transfer-Encoding: chunked\r\n\r\n",
      );
      const pump = (): void => {
        while (!finished && sent < total) {
          sent += chunk.length;
          const more = socket.write(
            Buffer.concat([
              Buffer.from(`${chunk.length.toString(16)}\r\n`),
              chunk,
              Buffer.from("\r\n"),
            ]),
          );
          if (!more) {
            socket.once("drain", pump);
            return;
          }
        }
        if (!finished) socket.end("0\r\n\r\n");
      };
      pump();
    });
    expect(outcome.response.startsWith("HTTP/1.1 413")).toBe(true);
    expect(outcome.response.toLowerCase()).toContain("connection: close");
    expect(outcome.sent).toBeLessThan(total);
  });

  it("answers a declared oversized body on a real socket before any byte of it is sent", async () => {
    const { service } = await startedService(devEnv());
    const response = await new Promise<string>((resolve, reject) => {
      const socket = connect(service.port, "127.0.0.1");
      let data = "";
      socket.on("data", (chunk: Buffer) => {
        data += chunk.toString("latin1");
        if (data.includes("\r\n\r\n")) {
          socket.destroy();
          resolve(data);
        }
      });
      socket.on("error", reject);
      socket.write(
        "POST /v1/chat HTTP/1.1\r\nHost: localhost\r\n" +
          `Origin: ${ALLOWED_ORIGIN}\r\nContent-Type: application/json\r\n` +
          "Content-Length: 104857600\r\n\r\n",
      );
    });
    expect(response.startsWith("HTTP/1.1 413")).toBe(true);
  });
});

describe("schema and scope checks", () => {
  const stateWith = (body: string) => {
    const state = newRequestState(new Request("http://localhost/v1/chat", { method: "POST" }));
    state.mediaType = "json";
    state.body = new TextEncoder().encode(body);
    return state;
  };

  it("maps every schema failure to invalid_request, without echoing the body", async () => {
    const check = schemaCheck(ChatRequestSchema);
    for (const body of [
      "not json secret-text",
      "[1,2]",
      '{"scope":"all"}',
      '{"scope":"all","message":"hi","extra":1}',
    ]) {
      const rejection = await check(stateWith(body));
      expect(rejection?.code).toBe("invalid_request");
      expect(rejection?.message ?? "").not.toContain("secret-text");
    }
    const invalidUtf8 = newRequestState(new Request("http://localhost/", { method: "POST" }));
    invalidUtf8.mediaType = "json";
    invalidUtf8.body = new Uint8Array([0x7b, 0xff, 0x7d]);
    expect((await check(invalidUtf8))?.code).toBe("invalid_request");
    const ok = stateWith('{"scope":"all","message":"hi"}');
    expect(await check(ok)).toBeNull();
    expect(ok.payload).toEqual({ scope: "all", message: "hi" });
  });

  it("checks the scope against the loaded snapshot", async () => {
    const { dir } = await fixtureSnapshot();
    const loaded = await loadSnapshot(dir);
    if (loaded.status !== "loaded") throw new Error("fixture not loaded");
    const scopeOf = (scope: string) => () => scope;
    const state = stateWith("{}");
    expect(await scopeCheck(loaded.snapshot, scopeOf("project:demo-public"))(state)).toBeNull();
    expect(state.scope).toEqual({ kind: "project", id: "demo-public" });
    expect(await scopeCheck(loaded.snapshot, scopeOf("all"))(state)).toBeNull();
    expect(await scopeCheck(loaded.snapshot, scopeOf("profile"))(state)).toBeNull();
    for (const scope of ["project:absent", "project:", "Project:demo-public", "everything"]) {
      expect((await scopeCheck(loaded.snapshot, scopeOf(scope))(state))?.code).toBe(
        "invalid_scope",
      );
    }
    expect((await scopeCheck(null, scopeOf("all"))(state))?.code).toBe("service_unavailable");
  });

  it("reads the body only after the content type", async () => {
    const state = newRequestState(new Request("http://localhost/", { method: "POST", body: "{}" }));
    await expect(Promise.resolve().then(() => bodySizeCheck(state))).rejects.toThrow();
    expect(await contentTypeCheck({ json: 10 })(state)).not.toBeNull(); // no Content-Type
  });
});

describe("health body", () => {
  it("passes HealthResponse", async () => {
    const { app } = testApp();
    const response = await app.request("/v1/health");
    expect(HealthResponseSchema.safeParse(await response.json()).success).toBe(true);
  });
});
