// @vitest-environment node
// Task 67: what the service says of the day's limits is dated by the moment its request was sent
// (the owner's decision of 2026-12-06). A response whose request left before a 00:00 UTC and that
// is read at or after it says nothing of the new day: the headless client keeps neither its
// `visitorShare` nor its `budget`, keeps what it already held, and uses the rest of the response
// as before; `Health.retryAt` is the 00:00 UTC that follows the send. The fake service's route
// handler builds the response as the service wrote it, 200 ms before 00:00 UTC, then moves the
// fake clock 100 ms past it before the client reads it. Nothing reaches the network.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { deferred, makeClient, sessionBody } from "./client-helpers.js";
import { HEALTH_OK, jsonResponse, sseResponse } from "./helpers.js";

const MIDNIGHT = Date.UTC(2026, 9, 21);
const SENT = MIDNIGHT - 200;
const RECEIVED = MIDNIGHT + 100;
const DAY = 86_400_000;

/** The response as the service wrote it at `SENT`, handed to the client at `RECEIVED`. */
function crossing(response: () => Response): () => Response {
  return () => {
    const made = response();
    vi.setSystemTime(RECEIVED);
    return made;
  };
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const DONE = { turnId: "t_dHVybklkMDAwMDAwMDAwMDAw", conversationId: "c_Q29udmVyc2F0aW9uT25lMDE" };

function answered(usage: Record<string, unknown>): Response {
  return sseResponse([
    ": open\n\n",
    frame("message", { text: "Fine.", mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [] }),
    frame("done", { ...DONE, status: "ok", ...usage }),
  ]);
}

/** The refusal at the visitor's ceiling, with the Retry-After the crossing leaves: one second. */
function refusal(): Response {
  return jsonResponse(
    429,
    {
      error: { code: "rate_limited", message: "Too many requests." },
      limit: "visitor_daily_budget",
      visitorShare: 100,
      budget: "ok",
    },
    { "Retry-After": "1" },
  );
}

const REFUSED = {
  ok: false,
  error: {
    kind: "http",
    code: "rate_limited",
    status: 429,
    retryAfter: 1,
    limit: "visitor_daily_budget",
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a response read after the 00:00 UTC that followed its send (task 67)", () => {
  test("the refusal at the ceiling: a refusal with its limit and Retry-After, no share, then or after a failed turn or health", async () => {
    vi.setSystemTime(SENT - 60_000);
    const { client } = makeClient({
      chat: (_call, index) => {
        if (index === 0) return crossing(refusal)();
        throw new TypeError("fetch failed");
      },
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    vi.setSystemTime(SENT);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual(REFUSED);
    expect(client.usage).toEqual({ visitorShare: null, budget: null, resetAt: MIDNIGHT + DAY });
    vi.setSystemTime(MIDNIGHT + 12 * 3_600_000);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "network" },
    });
    expect(client.usage.visitorShare).toBeNull();
    expect(await client.health()).toMatchObject({ status: "available" });
    // Health of the new day says its budget; it carries no share.
    expect(client.usage).toMatchObject({ visitorShare: null, budget: "ok" });
  });

  test("a done at 100: the answer is delivered, and neither its share nor its budget is kept", async () => {
    vi.setSystemTime(SENT - 60_000);
    const { client } = makeClient({
      chat: crossing(() => answered({ visitorShare: 100, budget: "exhausted" })),
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    vi.setSystemTime(SENT);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toMatchObject({
      ok: true,
      value: { text: "Fine.", conversationId: DONE.conversationId },
    });
    expect(client.conversation).toEqual({ id: DONE.conversationId, scope: "all" });
    expect(client.usage).toMatchObject({ visitorShare: null, budget: null });
  });

  test("a job offer's done at 100: the report is delivered, and its share is not kept", async () => {
    vi.setSystemTime(SENT - 60_000);
    const report = {
      formatVersion: 1,
      language: "en",
      summary: "Backend role.",
      requirements: [],
      gaps: [],
      questionsForCandidate: [],
      disclaimer: "AI-generated analysis.",
      input: { kind: "text", characters: 340, truncated: false },
    };
    const { client } = makeClient({
      jobOffer: crossing(() =>
        sseResponse([
          ": open\n\n",
          frame("result", { report }),
          frame("done", { turnId: DONE.turnId, status: "ok", visitorShare: 100, budget: "ok" }),
        ]),
      ),
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    vi.setSystemTime(SENT);
    expect(await client.sendOffer({ text: "Senior engineer. ".repeat(20) })).toMatchObject({
      ok: true,
      value: { kind: "report" },
    });
    expect(client.usage).toMatchObject({ visitorShare: null, budget: null });
  });

  test("the session response: the session is used, its share and its budget are not kept", async () => {
    vi.setSystemTime(SENT);
    const { client } = makeClient({
      sessions: crossing(() =>
        jsonResponse(201, { ...sessionBody(), visitorShare: 80, budget: "near_limit" }),
      ),
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    expect(client.session).not.toBeNull();
    expect(client.usage).toMatchObject({ visitorShare: null, budget: null });
  });

  test("health: budget_exhausted with a retryAt that is not in the future, and no budget kept", async () => {
    vi.setSystemTime(SENT);
    const { client } = makeClient({
      health: crossing(() => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" })),
    });
    const health = await client.health();
    // `Health` is what this answer said, its budget included; `usage` keeps none of it.
    expect(health).toMatchObject({
      status: "budget_exhausted",
      budget: "exhausted",
      retryAt: MIDNIGHT,
      checkedAt: RECEIVED,
    });
    expect(health.retryAt).toBeLessThanOrEqual(Date.now());
    expect(client.usage).toMatchObject({ visitorShare: null, budget: null });
  });

  test("what a response of the new day said stays when an older one, sent before 00:00 UTC, arrives", async () => {
    vi.setSystemTime(SENT - 60_000);
    const gate = deferred<void>();
    const { client } = makeClient({
      health: async (_call, index) => {
        if (index === 0) return jsonResponse(200, HEALTH_OK);
        await gate.promise;
        return jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" });
      },
      chat: (_call, index) =>
        index === 0 ? answered({ visitorShare: 60, budget: "near_limit" }) : refusal(),
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    vi.setSystemTime(SENT);
    const checking = client.health(); // sent now, answered after 00:00 UTC
    vi.setSystemTime(MIDNIGHT + 1000);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toMatchObject({ ok: true });
    expect(client.usage).toMatchObject({ visitorShare: 60, budget: "near_limit" });
    gate.resolve();
    expect(await checking).toMatchObject({ status: "budget_exhausted", retryAt: MIDNIGHT });
    expect(client.usage).toMatchObject({ visitorShare: 60, budget: "near_limit" });
  });

  test("a response sent and read on the same day is kept until 00:00 UTC, as before", async () => {
    vi.setSystemTime(SENT - 60_000);
    const { client } = makeClient({
      chat: () => answered({ visitorShare: 100, budget: "near_limit" }),
    });
    vi.setSystemTime(SENT);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toMatchObject({ ok: true });
    expect(client.usage).toEqual({ visitorShare: 100, budget: "near_limit", resetAt: MIDNIGHT });
    vi.setSystemTime(MIDNIGHT);
    expect(client.usage).toMatchObject({ visitorShare: null, budget: null });
  });
});
