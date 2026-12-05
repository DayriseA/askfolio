// Error enum and every JSON example of docs/03-api-contract.md against the shared schemas.
import { describe, expect, test } from "vitest";
import type { z } from "zod";
import {
  ChatRequestSchema,
  CreateSessionRequestSchema,
  CreateSessionResponseSchema,
  ERROR_HTTP_STATUS,
  ErrorBodySchema,
  ErrorCodeSchema,
  HealthResponseSchema,
  JobOfferTextRequestSchema,
  SessionTokenPayloadSchema,
  SSE_EVENT_SCHEMAS,
  SseEventNameSchema,
} from "../src/index.js";
import { fencedBlocks, readDoc, section, tableRows } from "./docs.js";

const doc = readDoc("03-api-contract.md");

function expectParses(schema: z.ZodType, value: unknown, label: string): void {
  const result = schema.safeParse(value);
  expect(result.success, `${label}: ${result.error?.message ?? ""}`).toBe(true);
}

describe("error codes (§2)", () => {
  // The code table only: section 2.2 has a table of its own.
  const codeTable = section(doc, "## 2.").split("### 2.1")[0] ?? "";
  const rows = tableRows(codeTable).map((row) => ({
    code: /^`([a-z_]+)`$/.exec(row[0] ?? "")?.[1],
    status: Number(/^(\d{3})/.exec(row[1] ?? "")?.[1]),
  }));

  test("ErrorCodeSchema.options is the code column, in order", () => {
    expect(ErrorCodeSchema.options).toEqual(rows.map((row) => row.code));
  });

  test("each code has the HTTP status of the table", () => {
    for (const row of rows) {
      expect(ERROR_HTTP_STATUS[row.code as keyof typeof ERROR_HTTP_STATUS], row.code).toBe(
        row.status,
      );
    }
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...ErrorCodeSchema.options].sort());
  });

  test("the error body is { error: { code, message } }, with the optional fields of §2.2", () => {
    expectParses(ErrorBodySchema, { error: { code: "not_found", message: "x" } }, "body");
    expect(ErrorBodySchema.safeParse({ error: { code: "teapot", message: "x" } }).success).toBe(
      false,
    );
    // The fields of a refusal by admission sit next to `error`; `error` itself has no other key.
    const [example] = fencedBlocks(section(doc, "### 2.2"), "json");
    const body = JSON.parse(example ?? "");
    expectParses(ErrorBodySchema, body, "§2.2 example");
    expect(Object.keys(body.error).sort()).toEqual(["code", "message"]);
    for (const bad of [{ visitorShare: 101 }, { visitorShare: 12.5 }, { limit: "daily_budget" }]) {
      expect(
        ErrorBodySchema.safeParse({ error: { code: "rate_limited", message: "x" }, ...bad })
          .success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    // §1: a `budget` this version does not know is read as `ok`.
    expect(
      ErrorBodySchema.parse({ error: { code: "rate_limited", message: "x" }, budget: "low" }),
    ).toMatchObject({ budget: "ok" });
  });
});

describe("JSON examples", () => {
  test("§4.1 session request and response", () => {
    const [request, response] = fencedBlocks(section(doc, "### 4.1"), "json");
    expectParses(CreateSessionRequestSchema, JSON.parse(request ?? ""), "§4.1 request");
    expectParses(CreateSessionResponseSchema, JSON.parse(response ?? ""), "§4.1 response");
  });

  test("§6 chat request", () => {
    const [request] = fencedBlocks(section(doc, "## 6."), "json");
    expectParses(ChatRequestSchema, JSON.parse(request ?? ""), "§6 request");
  });

  test("§7 pasted job-offer request", () => {
    const [request] = fencedBlocks(section(doc, "## 7."), "json");
    expectParses(JobOfferTextRequestSchema, JSON.parse(request ?? ""), "§7 request");
  });

  test("§9 health response, with its required state field", () => {
    const [health] = fencedBlocks(section(doc, "## 9."), "json");
    const value = JSON.parse(health ?? "");
    expectParses(HealthResponseSchema, value, "§9 health");
    const { state: _state, ...withoutState } = value;
    expect(HealthResponseSchema.safeParse(withoutState).success).toBe(false);
    expectParses(HealthResponseSchema, { ...value, snapshot: null, state: "degraded" }, "null");
  });

  test("§8.4 transcripts: every request line, error body and data line", () => {
    const transcripts = fencedBlocks(section(doc, "### 8.4"), "text");
    expect(transcripts.length).toBe(6);
    const counts = { requests: 0, errors: 0, events: 0 };
    for (const transcript of transcripts) {
      const lines = transcript.split("\n");
      lines.forEach((line, i) => {
        const previous = lines[i - 1] ?? "";
        if (line.startsWith("{") && previous === "POST /v1/chat") {
          expectParses(ChatRequestSchema, JSON.parse(line), line);
          counts.requests += 1;
        } else if (line.startsWith('{"error"')) {
          expectParses(ErrorBodySchema, JSON.parse(line), line);
          counts.errors += 1;
        } else if (line.startsWith("data: ")) {
          const name = SseEventNameSchema.parse(/^event: (\w+)$/.exec(previous)?.[1]);
          expectParses(SSE_EVENT_SCHEMAS[name], JSON.parse(line.slice(6)), line);
          counts.events += 1;
        }
      });
    }
    expect(counts).toEqual({ requests: 5, errors: 2, events: 30 });
  });
});

describe("request schemas", () => {
  test("chat scope: a missing or non-string scope is invalid_type, a bad grammar is custom", () => {
    const issues = (body: unknown) => {
      const result = ChatRequestSchema.safeParse(body);
      return result.success ? [] : result.error.issues.map((i) => [i.code, i.path.join(".")]);
    };
    expect(issues({ message: "x" })).toEqual([["invalid_type", "scope"]]);
    expect(issues({ scope: 42, message: "x" })).toEqual([["invalid_type", "scope"]]);
    expect(issues({ scope: null, message: "x" })).toEqual([["invalid_type", "scope"]]);
    expect(issues({ scope: "project:A", message: "x" })).toEqual([["custom", "scope"]]);
    expect(issues({ scope: "Project:a", message: "x" })).toEqual([["custom", "scope"]]);
    expect(issues({ scope: "all", message: "x" })).toEqual([]);
  });

  test("reject unknown fields and enforce bounds", () => {
    const scope = "project:askfolio";
    expect(ChatRequestSchema.safeParse({ scope, message: "x", extra: 1 }).success).toBe(false);
    expect(
      ChatRequestSchema.safeParse({ scope, message: "x", conversationId: "c_x" }).success,
    ).toBe(false);
    expect(ChatRequestSchema.safeParse({ scope: "project:", message: "x" }).success).toBe(false);
    expect(CreateSessionRequestSchema.safeParse({ turnstileToken: "" }).success).toBe(false);
    expect(CreateSessionRequestSchema.safeParse({ turnstileToken: "a".repeat(2049) }).success).toBe(
      false,
    );
  });

  test("session token payload", () => {
    const sid = "qX3fAAAAAAAAAAAAAAAAAA";
    expectParses(SessionTokenPayloadSchema, { v: 1, sid, iat: 1, exp: 7201 }, "payload");
    expect(SessionTokenPayloadSchema.safeParse({ v: 2, sid, iat: 1, exp: 2 }).success).toBe(false);
    expect(SessionTokenPayloadSchema.safeParse({ v: 1, sid, iat: 5, exp: 5 }).success).toBe(false);
    expect(
      SessionTokenPayloadSchema.safeParse({ v: 1, sid: "short", iat: 1, exp: 2 }).success,
    ).toBe(false);
  });
});
