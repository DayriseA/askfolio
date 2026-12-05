// Abort on disconnect, turn deadlines and the kill switch on the chat route (task 20, acceptance
// criteria 5 and 6; docs/03 §8.1, §8.3, §10; docs/05 §2.4, §9.2, §9.3; docs/06 §4.2, §4.7, §13
// "Kill switch").
import { RESERVATION_RETRY_AFTER_SECONDS } from "@askfolio/shared";
import { APICallError } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spendRow } from "../../src/state/cost.js";
import type { JudgeClient } from "../../src/validation/index.js";
import { KEY_LIMIT_403_BODY, MODERATION_403_BODY, providerRefusal } from "../agent/helpers.js";
import { untilAborted } from "../validation/helpers.js";
import {
  chatHarness,
  chatRequest,
  decodeStream,
  eventOf,
  namesOf,
  PRIVATE_FILE,
  postChat,
  readFile,
  sessionOf,
  shapeOf,
  T0,
  useChatSnapshot,
} from "./helpers.js";

const snapshot = useChatSnapshot();

/** Seconds from T0 (10:15:30 UTC) to the next 00:00 UTC. */
const UNTIL_MIDNIGHT = 13 * 3600 + 44 * 60 + 30;

/** Reads a stream until `until` holds for the text read so far, then cancels it (disconnect). */
async function readThenDisconnect(
  response: Response,
  until: (text: string) => boolean,
  beforeCancel: () => Promise<void> = async () => undefined,
) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!until(text)) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await beforeCancel();
  await reader.cancel();
  return text;
}

describe("client disconnect", () => {
  it("aborts the model, records the spend with saved: false, releases the slot", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "word ".repeat(400), delayMs: 5 }],
    });
    const response = await harness.app.request(
      "/v1/chat",
      chatRequest(
        { scope: "project:demo-public", message: "Tell me everything." },
        sessionOf().headers,
      ),
    );
    expect(response.status).toBe(200);
    const read = await readThenDisconnect(response, (text) => text.includes("event: delta"));
    expect(read).toContain("event: delta");

    await vi.waitFor(async () => expect((await harness.tables()).question_log).toHaveLength(1));
    expect(harness.streamCalls[0]?.abortSignal?.aborted).toBe(true);
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({ finish: "client_abort", answer_chars: 0 });
    expect(tables.conversations).toEqual([]);
    expect(tables.conversation_messages).toEqual([]);
    // The interrupted call is estimated from its streamed characters (docs/05 §9.1).
    expect(tables.spend_ledger).toHaveLength(1);
    expect(tables.spend_ledger[0]?.output_tokens).toBeGreaterThan(0);
    await vi.waitFor(() => expect(harness.serviceState.slots.inFlight()).toBe(0));
    expect(harness.serviceState.holder.inFlightTurns()).toBe(0);
  });

  it("aborts the judge when the client leaves while the answer is verified", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const judge: JudgeClient = {
      model: "gpt-6-luna",
      rubricVersion: "rubric-v4",
      judge: async (_text, options = {}) => {
        signals.push(options.signal);
        await untilAborted(options.signal).catch(() => undefined);
        return {
          ok: false,
          failure: "aborted",
          call: { model: "gpt-6-luna", attempts: 1, chars: 100 },
        };
      },
    };
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "Totals are sums of lines." }],
      judge,
    });
    const response = await harness.app.request(
      "/v1/chat",
      chatRequest(
        { scope: "project:demo-private", message: "How are totals computed?" },
        sessionOf().headers,
      ),
    );
    // Disconnect while the judge call is in flight.
    await readThenDisconnect(
      response,
      (text) => text.includes('"stage":"verifying"'),
      () => vi.waitFor(() => expect(signals.length).toBeGreaterThan(0)),
    );
    await vi.waitFor(async () => expect((await harness.tables()).question_log).toHaveLength(1));
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted === true)).toBe(true);
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({ finish: "client_abort" });
    // The judge call that sent a request is a ledger row too.
    expect(tables.spend_ledger.map((row) => row.kind)).toContain("judge");
    expect(tables.conversations).toEqual([]);
  });
});

describe("turn deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends a turn past its deadline with error service_unavailable, then done", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "slow ".repeat(200), delayMs: 5 }],
      chatOptions: { deadlineMs: 100, graceMs: 5000 },
    });
    const { events } = await postChat(harness, { scope: "profile", message: "Hi" });
    expect(namesOf(events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(events, "done").data.status).toBe("error");
    expect((await harness.tables()).question_log[0]).toMatchObject({ finish: "error" });
  });

  it("never lets the stream outlive the deadline plus its margin", async () => {
    let release: () => void = () => undefined;
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    let judged = false;
    const judge: JudgeClient = {
      model: "gpt-6-luna",
      rubricVersion: "rubric-v4",
      // A judge that ignores the abort signal.
      judge: async () => {
        judged = true;
        await late;
        return { ok: true, probability: 0.01, call: { model: "m", attempts: 1, chars: 10 } };
      },
    };
    const deadlineMs = 50;
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Prose only." }],
      judge,
      chatOptions: { deadlineMs, graceMs: 50, flushMs: 20 },
    });
    // The deadline (50 ms), the bound (deadline + grace - flush = 80 ms) and the flush run on fake
    // timers that only the test advances (task 28d): under load, a real 50 ms deadline could pass
    // before the turn reached `verifying`, or the bound before the deadline.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const response = await harness.app.request(
      "/v1/chat",
      chatRequest({ scope: "project:demo-private", message: "Hi" }, sessionOf().headers),
    );
    expect(response.status).toBe(200);
    let raw = "";
    let ended = false;
    const reading = (async () => {
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
      }
      ended = true;
    })();
    let elapsed = 0;
    const advanceTo = async (ms: number) => {
      for (; elapsed < ms; elapsed += 1) await vi.advanceTimersByTimeAsync(1);
    };
    // The scripted model streams behind 0 ms timers: 1 ms at a time until the judge is called.
    while (!judged && !ended && elapsed < deadlineMs - 1) await advanceTo(elapsed + 1);
    // A turn that ended, or reached the deadline, before its judge call fails here at once.
    expect({ judged, ended }).toEqual({ judged: true, ended: false });
    // The deadline passes, but the judge ignores the abort: the turn cannot end, only the bound
    // ends the stream.
    await advanceTo(79);
    expect(ended).toBe(false);
    expect(shapeOf(decodeStream(raw))).toEqual(["progress:writing", "progress:verifying"]);
    await advanceTo(80);
    expect(ended).toBe(true);
    await reading;
    const events = decodeStream(raw);
    expect(shapeOf(events)).toEqual(["progress:writing", "progress:verifying", "error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(events, "done").data.status).toBe("error");
    // The turn still finishes once the judge answers, and nothing is delivered late.
    release();
    await vi.waitFor(async () => expect((await harness.tables()).question_log).toHaveLength(1));
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
    expect(tables.conversations).toEqual([]);
  });
});

describe("kill switch", () => {
  it("refuses a turn when the ledger is at the budget: 503, Retry-After to 00:00 UTC", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Ok." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "1" },
    });
    const row = (cost: number) =>
      spendRow({
        at: T0,
        kind: "agent",
        requestId: "seed",
        model: "m",
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        costUsd: cost,
        costSource: "configured",
      });
    await harness.serviceState.holder.recordSpend({ now: T0, rows: [row(0.9)] });
    const session = sessionOf();
    // 0.90 spent + 0.05 reserved for this turn stays under 1.00.
    expect(
      (await postChat(harness, { scope: "profile", message: "a" }, session.headers)).status,
    ).toBe(200);
    await harness.serviceState.holder.recordSpend({ now: T0, rows: [row(0.1)] });
    const refused = await postChat(harness, { scope: "profile", message: "b" }, session.headers);
    expect(refused.status).toBe(503);
    expect(refused.error?.code).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(UNTIL_MIDNIGHT));
    const health = (await (await harness.app.request("/v1/health")).json()) as { budget: string };
    expect(health.budget).toBe("exhausted");
    // The next UTC day starts at zero.
    harness.clock.set(Date.UTC(2026, 9, 23, 0, 0, 1));
    expect(
      (
        await postChat(
          harness,
          { scope: "profile", message: "c" },
          sessionOf(harness.clock()).headers,
        )
      ).status,
    ).toBe(200);
  });

  it("refuses for 5 seconds, without closing the day, while only reservations reach the budget (task 63)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Ok." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "1" },
    });
    const row = (cost: number) =>
      spendRow({
        at: T0,
        kind: "agent",
        requestId: "seed",
        model: "m",
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        costUsd: cost,
        costSource: "configured",
      });
    await harness.serviceState.holder.recordSpend({ now: T0, rows: [row(0.92)] });
    // Another turn in flight: 0.92 + 0.05 for it + 0.05 for this one reaches 1.00.
    const other = harness.serviceState.slots.acquire("BBBBBBBBBBBBBBBBBBBBBB");
    const session = sessionOf();
    const refused = await postChat(harness, { scope: "profile", message: "a" }, session.headers);
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    expect(refused.headers.get("retry-after")).toBe(String(RESERVATION_RETRY_AFTER_SECONDS));
    const health = async () =>
      ((await (await harness.app.request("/v1/health")).json()) as { budget: string }).budget;
    expect(await health()).toBe("near_limit");
    expect((await harness.tables()).daily_spend).toMatchObject([{ exhausted_at: null }]);
    // The other turn finishes and records its real cost, leaving budget: admitted again.
    await harness.serviceState.holder.recordSpend({ now: T0, rows: [row(0.02)] });
    if (other.ok) other.release();
    const admitted = await postChat(harness, { scope: "profile", message: "b" }, session.headers);
    expect(admitted.status).toBe(200);
    // The recorded spend alone reaching the budget closes the day until 00:00 UTC.
    await harness.serviceState.holder.recordSpend({ now: T0, rows: [row(0.1)] });
    const closed = await postChat(harness, { scope: "profile", message: "c" }, session.headers);
    expect(closed.status).toBe(503);
    expect(closed.error?.code).toBe("budget_exhausted");
    expect(closed.headers.get("retry-after")).toBe(String(UNTIL_MIDNIGHT));
    expect(await health()).toBe("exhausted");
  });

  it("closes the day when a turn alone no longer fits: 0.95 + 0.05 reaches 1.00 (task 63)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Ok." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "1" },
    });
    await harness.serviceState.holder.recordSpend({
      now: T0,
      rows: [
        spendRow({
          at: T0,
          kind: "agent",
          requestId: "seed",
          model: "m",
          usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
          costUsd: 0.95,
          costSource: "configured",
        }),
      ],
    });
    const refused = await postChat(
      harness,
      { scope: "profile", message: "a" },
      sessionOf().headers,
    );
    expect(refused.status).toBe(503);
    expect(refused.error?.code).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(UNTIL_MIDNIGHT));
    expect((await harness.tables()).daily_spend).toMatchObject([{ exhausted_at: T0 }]);
    const health = (await (await harness.app.request("/v1/health")).json()) as { budget: string };
    expect(health.budget).toBe("exhausted");
  });

  it("treats a provider 402 as budget_exhausted until 00:00 UTC", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [
        {
          throws: new APICallError({
            message: "Payment Required",
            url: "https://openrouter.ai/api/v1/chat/completions",
            requestBodyValues: {},
            statusCode: 402,
            isRetryable: false,
          }),
        },
      ],
    });
    const first = await postChat(harness, { scope: "profile", message: "a" });
    expect(namesOf(first.events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(first.events, "error").data.code).toBe("service_unavailable");
    const refused = await postChat(harness, { scope: "profile", message: "b" });
    expect(refused.status).toBe(503);
    expect(refused.error?.code).toBe("budget_exhausted");
    expect(refused.headers.get("retry-after")).toBe(String(UNTIL_MIDNIGHT));
    // The refusal consumed nothing: no second question-log row.
    expect((await harness.tables()).question_log).toHaveLength(1);
    harness.clock.set(Date.UTC(2026, 9, 23, 0, 0, 1));
    const nextDay = await postChat(
      harness,
      { scope: "profile", message: "c" },
      sessionOf(harness.clock()).headers,
    );
    expect(nextDay.status).toBe(200);
    expect(decodeStream(nextDay.raw).at(-1)?.event).toBe("done");
  });

  it("treats the provider's key-limit 403 as a 402: health and chat (task 27c)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ throws: providerRefusal(403, KEY_LIMIT_403_BODY) }, { text: "Back." }],
    });
    const health = async () =>
      ((await (await harness.app.request("/v1/health")).json()) as { budget: string }).budget;
    expect(await health()).toBe("ok");
    const first = await postChat(harness, { scope: "profile", message: "a" });
    expect(namesOf(first.events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(first.events, "error").data.code).toBe("service_unavailable");
    expect(await health()).toBe("exhausted");
    // The next turns are refused before any model call or store mutation.
    for (const message of ["b", "c"]) {
      const refused = await postChat(harness, { scope: "profile", message });
      expect(refused.status).toBe(503);
      expect(refused.error?.code).toBe("budget_exhausted");
      expect(refused.headers.get("retry-after")).toBe(String(UNTIL_MIDNIGHT));
    }
    expect(harness.streamCalls).toHaveLength(1);
    expect((await harness.tables()).question_log).toHaveLength(1);
    // 00:00 UTC clears the flag; the provider is called again.
    harness.clock.set(Date.UTC(2026, 9, 23, 0, 0, 1));
    expect(await health()).toBe("ok");
    const nextDay = await postChat(
      harness,
      { scope: "profile", message: "d" },
      sessionOf(harness.clock()).headers,
    );
    expect(nextDay.status).toBe(200);
    expect(harness.streamCalls).toHaveLength(2);
  });

  it.each([
    ["the key-limit 403", KEY_LIMIT_403_BODY],
    ["a 402", '{"error":{"message":"Insufficient credits","code":402}}'],
  ] as const)(
    "sets the flag when %s first appears on a rewrite (task 27c review)",
    async (_, body) => {
      const status = body === KEY_LIMIT_403_BODY ? 403 : 402;
      const harness = await chatHarness(snapshot(), {
        steps: [
          { toolCalls: [readFile(PRIVATE_FILE)] },
          { text: "The function reduces the lines." },
        ],
        judge: [0.95],
        rewrites: [{ throws: providerRefusal(status, body) }],
      });
      const first = await postChat(harness, {
        scope: "project:demo-private",
        message: "Show me the total function.",
      });
      // D28: a failed rewrite ends the turn with an error (it was the refusal before task 60).
      expect(namesOf(first.events).slice(-2)).toEqual(["error", "done"]);
      expect(eventOf(first.events, "error").data.code).toBe("service_unavailable");
      expect(harness.generateCalls).toHaveLength(1);
      const health = (await (await harness.app.request("/v1/health")).json()) as { budget: string };
      expect(health.budget).toBe("exhausted");
      const refused = await postChat(harness, { scope: "profile", message: "b" });
      expect(refused.status).toBe(503);
      expect(refused.error?.code).toBe("budget_exhausted");
      expect(harness.streamCalls).toHaveLength(2);
      expect(harness.generateCalls).toHaveLength(1);
    },
  );

  // D28: the failed rewrite ends the turn with an error, where it gave the refusal before task 60;
  // what this test pins is unchanged: a generic 403 does not set the budget flag.
  it("keeps a generic 403 on a rewrite an error without the flag (task 27c review)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "The function reduces the lines." }],
      judge: [0.95],
      rewrites: [{ throws: providerRefusal(403, MODERATION_403_BODY) }],
    });
    const first = await postChat(harness, {
      scope: "project:demo-private",
      message: "Show me the total function.",
    });
    expect(eventOf(first.events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(first.events, "done").data.status).toBe("error");
    const health = (await (await harness.app.request("/v1/health")).json()) as { budget: string };
    expect(health.budget).toBe("ok");
  });

  it("keeps a generic provider 403 an error: the next turn calls the provider (task 27c)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ throws: providerRefusal(403, MODERATION_403_BODY) }, { text: "Fine." }],
    });
    const first = await postChat(harness, { scope: "profile", message: "a" });
    expect(eventOf(first.events, "error").data.code).toBe("service_unavailable");
    const health = (await (await harness.app.request("/v1/health")).json()) as { budget: string };
    expect(health.budget).toBe("ok");
    const second = await postChat(harness, { scope: "profile", message: "b" });
    expect(second.status).toBe(200);
    expect(eventOf(second.events, "message").data.text).toBe("Fine.");
    expect(harness.streamCalls).toHaveLength(2);
  });
});
