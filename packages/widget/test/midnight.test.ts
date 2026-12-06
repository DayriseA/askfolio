// Task 67 in the widget: what the service says of the day's limits is dated by the moment its
// request was sent (the owner's decision of 2026-12-06). A response whose request left before a
// 00:00 UTC and that is read at or after it shows no gauge and no line, never gives `limited`
// from its `done`, and leaves the share and the budget the widget already held; a refusal still
// waits as long as its `Retry-After`; a budget exhausted by such a health answer is checked again
// at the visitor's next `open()`. The fake service's route handler builds the response as the
// service wrote it, 200 ms before 00:00 UTC, then moves the fake clock 100 ms past it before the
// widget reads it. Nothing reaches the network or Cloudflare.
import { afterEach, describe, expect, test, vi } from "vitest";
import "../src/index.js";
import {
  HEALTH_OK,
  installTurnstile,
  jsonResponse,
  localHour,
  mount,
  noticeText,
  openReady,
  query,
  SESSION_OK,
  send,
  sseResponse,
  stubFetch,
  waitForState,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

const MIDNIGHT = Date.UTC(2026, 9, 21);
const SENT = MIDNIGHT - 200;
const RECEIVED = MIDNIGHT + 100;
const DAY = 86_400_000;

/** The response as the service wrote it at `SENT`, handed to the widget at `RECEIVED`. */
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

function answer(usage: Record<string, unknown>): Response {
  return sseResponse([
    ": open\n\n",
    frame("delta", { text: "Hello." }),
    frame("message", { text: "Hello.", mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [] }),
    frame("done", {
      turnId: "t_b3JpZ2luYWxUdXJuSWQwMQ",
      conversationId: "c_Q2k1bWdQbUZ0dTlXcmNKZg",
      status: "ok",
      ...usage,
    }),
  ]);
}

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

function gaugeShown(el: Element): boolean {
  return !query(el, ".usage").hidden;
}

describe("a response read after the 00:00 UTC that followed its send (task 67)", () => {
  test("the refusal at the ceiling: limited for its Retry-After, then idle, and no gauge from it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SENT - 60_000);
    installTurnstile();
    stubFetch({
      sessions: () => jsonResponse(201, { ...SESSION_OK, visitorShare: 30 }),
      chat: crossing(refusal),
    });
    const { el } = mount();
    await openReady(el);
    vi.setSystemTime(SENT);
    await send(el, "Hi");
    await waitForState(el, "limited");
    expect(gaugeShown(el)).toBe(false);
    // The timer runs on the real clock: the one second of Retry-After.
    await vi.waitFor(() => expect(el.state).toBe("idle"), { timeout: 3000 });
    vi.setSystemTime(MIDNIGHT + 12 * 3_600_000);
    query<HTMLTextAreaElement>(el, "textarea").dispatchEvent(new Event("input"));
    expect(gaugeShown(el)).toBe(false);
  });

  test("a done at 100: the answer, idle, no limited state and no gauge", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SENT - 60_000);
    installTurnstile();
    stubFetch({ chat: crossing(() => answer({ visitorShare: 100, budget: "exhausted" })) });
    const { el, states } = mount();
    await openReady(el);
    vi.setSystemTime(SENT);
    await send(el, "Hi");
    await vi.waitFor(() => expect(states().at(-1)).toBe("idle"));
    expect(states()).not.toContain("limited");
    expect(gaugeShown(el)).toBe(false);
    expect(noticeText(el)).toBeNull();
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(false);
  });

  test("the session response: the session is used, no gauge and no near-limit line from it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SENT);
    installTurnstile();
    stubFetch({
      sessions: crossing(() =>
        jsonResponse(201, { ...SESSION_OK, visitorShare: 80, budget: "near_limit" }),
      ),
    });
    const { el } = mount();
    await openReady(el);
    expect(gaugeShown(el)).toBe(false);
    expect(noticeText(el)).toBeNull();
  });

  test("health exhausted: budget-exhausted, checked again at the next open()", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SENT);
    const fetch = stubFetch({
      health: (_call, index) =>
        index === 0
          ? crossing(() => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }))()
          : jsonResponse(200, HEALTH_OK),
    });
    const { el } = mount();
    await waitForState(el, "budget-exhausted");
    el.open();
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
    await waitForState(el, "idle");
  });

  test("what a response of the new day said stays when an older turn's done arrives", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(MIDNIGHT - 10 * 60_000);
    installTurnstile();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = stubFetch({
      health: (_call, index) =>
        jsonResponse(200, { ...HEALTH_OK, budget: index === 0 ? "ok" : "near_limit" }),
      sessions: () => jsonResponse(201, { ...SESSION_OK, visitorShare: 30 }),
      chat: async () => {
        await gate;
        return answer({ visitorShare: 100, budget: "ok" });
      },
    });
    const { el, states } = mount();
    await openReady(el);
    vi.setSystemTime(SENT);
    await send(el, "Hi"); // sent before 00:00 UTC, answered after it
    vi.setSystemTime(MIDNIGHT + 1000);
    el.close();
    el.open(); // health is older than five minutes: asked again, in the new day
    await vi.waitFor(() => expect(fetch.to("/v1/health")).toHaveLength(2));
    release();
    await vi.waitFor(() => expect(states().at(-1)).toBe("idle"));
    await vi.waitFor(() => expect(query(el, ".msg.assistant").textContent).toContain("Hello."));
    expect(states()).not.toContain("limited");
    expect(gaugeShown(el)).toBe(false);
    expect(noticeText(el)).toBe(
      `The assistant is close to its daily limit and may pause until ${localHour(MIDNIGHT + DAY)}.`,
    );
  });

  test("a done at 100 sent and read on the same day: limited until 00:00 UTC, as before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SENT - 60_000);
    installTurnstile();
    stubFetch({ chat: () => answer({ visitorShare: 100, budget: "ok" }) });
    const { el } = mount();
    await openReady(el);
    vi.setSystemTime(SENT);
    await send(el, "Hi");
    await waitForState(el, "limited");
    expect(noticeText(el)).toBe(
      `You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`,
    );
  });
});
