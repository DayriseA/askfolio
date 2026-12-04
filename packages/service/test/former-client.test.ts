// A client of the former shape against the service of task 62 (criterion 4; D31; docs/03 §2.2).
// The widget and the headless client of the tag v0.1.0 read the service through the guards
// below, copied from `packages/widget/src/health.ts`, `session.ts`, `client.ts`, `stream.ts` and
// `lifecycle.ts` at v0.1.0 and frozen: they must not follow the current code. The client reads
// health, opens a session, completes a turn with that session's token, and treats the refusal at
// the visitor's ceiling as a quota with its `Retry-After`: the new fields are ignored, and nothing
// it checks has changed.
import { admitInput, finishInput, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { secondsUntilUtcMidnight } from "../src/state/clock.js";
import { chatHarness, chatRequest, decodeStream, useChatSnapshot } from "./chat/helpers.js";
import { ALLOWED_ORIGIN, siteverifyStub, siteverifySuccess, T0, TEST_IP } from "./helpers.js";
import { degradedSetup } from "./state/degraded-harness.js";

// The guards of v0.1.0, frozen.
type Json = Record<string, unknown>;
const V010_ERROR_CODES = [
  "invalid_request",
  "invalid_scope",
  "turnstile_failed",
  "origin_not_allowed",
  "unauthorized",
  "not_found",
  "conversation_limit",
  "payload_too_large",
  "unsupported_media_type",
  "document_unreadable",
  "rate_limited",
  "budget_exhausted",
  "service_unavailable",
  "internal_error",
];
const V010_DONE_STATUSES = ["ok", "refused", "error"];
const V010_MESSAGE_MODES = ["streamed", "buffered"];
const V010_MESSAGE_VALIDATIONS = ["not_required", "passed", "rewritten", "refused"];
const V010_LIMIT_KEYS = [
  "messagesPerSession",
  "jobOffersPerSession",
  "maxMessageChars",
  "maxTurnsPerConversation",
  "jobOfferMaxPdfBytes",
  "jobOfferMaxPdfPages",
  "jobOfferMaxTextChars",
  "jobOfferMinTextChars",
];
const V010_SESSION_TOKEN_MAX_CHARS = 512;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHealthResponse(body: unknown): boolean {
  if (!isObject(body)) return false;
  const snapshot = body.snapshot;
  return (
    (snapshot === null || (isObject(snapshot) && typeof snapshot.version === "string")) &&
    (body.budget === "ok" || body.budget === "exhausted") &&
    typeof body.turnstileSiteKey === "string" &&
    body.turnstileSiteKey !== ""
  );
}

function isSessionResponse(body: unknown): boolean {
  if (!isObject(body) || !isObject(body.limits)) return false;
  const limits = body.limits;
  return (
    typeof body.token === "string" &&
    body.token.length > 0 &&
    body.token.length <= V010_SESSION_TOKEN_MAX_CHARS &&
    V010_LIMIT_KEYS.every((key) => {
      const value = limits[key];
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
    })
  );
}

function isMessage(data: unknown): boolean {
  return (
    isObject(data) &&
    typeof data.text === "string" &&
    V010_MESSAGE_MODES.includes(data.mode as string) &&
    V010_MESSAGE_VALIDATIONS.includes(data.validation as string)
  );
}

/**
 * What `connect()` of the headless client of v0.1.0 accepts from a `201` (`client.ts` and
 * `session.ts` at the tag, frozen): the session guard above, then an `expiresAt` that
 * `Date.parse` reads, else the session is discarded as an unusable response. The token, or null.
 */
function v010SessionToken(body: unknown): string | null {
  if (!isSessionResponse(body) || !isObject(body)) return null;
  const expiresAt: unknown = body.expiresAt;
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) return null;
  return body.token as string;
}

function isDone(data: unknown): boolean {
  return (
    isObject(data) &&
    typeof data.turnId === "string" &&
    (data.conversationId === undefined || typeof data.conversationId === "string") &&
    typeof data.status === "string" &&
    V010_DONE_STATUSES.includes(data.status)
  );
}

function parseRetryAfter(header: string | null, now: number): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (/^\d{1,10}$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

function codeFromStatus(status: number): string {
  switch (status) {
    case 401:
      return "unauthorized";
    case 404:
      return "not_found";
    case 409:
      return "conversation_limit";
    case 413:
      return "payload_too_large";
    case 429:
      return "rate_limited";
    case 503:
      return "service_unavailable";
    default:
      return "internal_error";
  }
}

async function readFailure(response: Response) {
  let code = codeFromStatus(response.status);
  try {
    const body: unknown = await response.json();
    if (
      isObject(body) &&
      isObject(body.error) &&
      V010_ERROR_CODES.includes(body.error.code as string)
    ) {
      code = body.error.code as string;
    }
  } catch {
    // Not JSON: the status decides.
  }
  return {
    kind: "http" as const,
    status: response.status,
    code,
    retryAfter: parseRetryAfter(response.headers.get("Retry-After"), Date.now()),
  };
}

/** `#applyFailure` of v0.1.0's lifecycle: the state a failure leads to. */
function stateAfter(failure: { code: string }): string {
  switch (failure.code) {
    case "rate_limited":
      return "limited";
    case "budget_exhausted":
      return "budget-exhausted";
    case "service_unavailable":
      return "unavailable";
    default:
      return "error";
  }
}

const snapshot = useChatSnapshot();
const CEILING_ENV = { ASKFOLIO_DAILY_BUDGET_USD: "4", ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "1" };

describe("a client of v0.1.0 against the service of task 62", () => {
  it("reads health and opens a session, whatever the new fields say", async () => {
    const { postSession, state } = degradedSetup(CEILING_ENV);
    const ipHash = await state.ipHasher.hash(TEST_IP);
    // The visitor is at 80 %: the 201 carries `visitorShare: 80`, which the client ignores.
    const { turn } = await state.holder.admitTurn({
      ...admitInput({ now: T0, session: 90, budgetUsd: 1000 }),
      ipHash,
    });
    await turn?.finish(
      finishInput({
        now: T0,
        session: 90,
        spend: [spendRow(T0, 0.8)],
        questionLog: { ip_hash: ipHash },
      }),
    );
    const created = await postSession();
    const body: unknown = await created.json();
    expect(body).toMatchObject({ visitorShare: 80, budgetLevel: "ok" });
    expect(created.status).toBe(201);
    expect(v010SessionToken(body)).toEqual(expect.any(String));
  });

  it("reads health with budgetLevel near_limit as a service that is up", async () => {
    const h = await chatHarness(snapshot(), {
      steps: [{ text: "Fine." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "4", ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "4" },
    });
    await h.serviceState.holder.recordSpend({ now: T0, rows: [spendRow(T0, 3.2)] });
    const body: unknown = await (await h.app.request("/v1/health")).json();
    expect(body).toMatchObject({ budget: "ok", budgetLevel: "near_limit" });
    expect(isHealthResponse(body)).toBe(true);
  });

  it("completes a turn, then treats the refusal at the ceiling as a quota until 00:00 UTC", async () => {
    const h = await chatHarness(snapshot(), {
      steps: [{ text: "Fine." }],
      env: CEILING_ENV,
      turnstileFetch: siteverifyStub(siteverifySuccess()).fetch,
    });
    // The session the client opens, read as the client of v0.1.0 reads it, and its token used.
    const created = await h.app.request("/v1/sessions", {
      method: "POST",
      headers: {
        Origin: ALLOWED_ORIGIN,
        "Content-Type": "application/json",
        "Fly-Client-IP": TEST_IP,
      },
      body: JSON.stringify({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }),
    });
    expect(created.status).toBe(201);
    const token = v010SessionToken(await created.json());
    if (token === null) throw new Error("the client of v0.1.0 refuses the session response");
    const session = { headers: { Authorization: `Bearer ${token}` } };
    const response = await h.app.request(
      "/v1/chat",
      chatRequest({ scope: "project:demo-public", message: "Hello?" }, session.headers),
    );
    expect(response.status).toBe(200);
    const events = decodeStream(await response.text());
    const done = events.find((event) => event.event === "done");
    expect(done?.data).toHaveProperty("visitorShare");
    expect(isDone(done?.data)).toBe(true);
    // What a completed turn is to v0.1.0: no `error` event, a final `message`, and a `done` whose
    // status is `ok` (the widget needs the message, the headless client also refuses `error`).
    expect(events.some((event) => event.event === "error")).toBe(false);
    expect(isMessage(events.find((event) => event.event === "message")?.data)).toBe(true);
    expect(done?.data).toMatchObject({ status: "ok" });

    const ipHash = await h.serviceState.ipHasher.hash(TEST_IP);
    const { turn } = await h.serviceState.holder.admitTurn({
      ...admitInput({ now: T0, session: 91, budgetUsd: 1000 }),
      ipHash,
    });
    await turn?.finish(
      finishInput({
        now: T0,
        session: 91,
        spend: [spendRow(T0, 1)],
        questionLog: { ip_hash: ipHash },
      }),
    );
    const refused = await h.app.request(
      "/v1/chat",
      chatRequest({ scope: "project:demo-public", message: "Again?" }, session.headers),
    );
    const failure = await readFailure(refused);
    expect(failure).toEqual({
      kind: "http",
      status: 429,
      code: "rate_limited",
      retryAfter: secondsUntilUtcMidnight(T0),
    });
    expect(stateAfter(failure)).toBe("limited");
  });
});
