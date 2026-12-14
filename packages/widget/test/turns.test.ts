// Turns and their failures (docs/08-widget.md §5, §7; docs/03-api-contract.md §8, §11):
// a stream cut before `done`, the 45 s stall, `401` and `404` resends,
// `409`, `429` with `Retry-After`, `503`, network failures and the Retry button.
import { afterEach, describe, expect, test, vi } from "vitest";
import "../src/index.js";
import {
  chatAnswer,
  controlledSse,
  errorResponse,
  frame,
  installTurnstile,
  jsonResponse,
  mount,
  never,
  noticeText,
  openReady,
  query,
  type RecordedEvent,
  SESSION_OK,
  SESSION_TOKEN,
  send,
  sseResponse,
  states,
  stubFetch,
  waitForState,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

const CONVERSATION = "c_Q2k1bWdQbUZ0dTlXcmNKZg";
const TURN = "t_b3JpZ2luYWxUdXJuSWQwMQ";

function answer(text: string, conversationId: string | null = CONVERSATION): string[] {
  return chatAnswer(text, { turnId: TURN, ...(conversationId === null ? {} : { conversationId }) });
}

function errors(events: readonly RecordedEvent[]): unknown[] {
  return events.filter((event) => event.type === "askfolio:error").map((event) => event.detail);
}

function input(el: Element): HTMLTextAreaElement {
  return query<HTMLTextAreaElement>(el, "textarea");
}

function dividers(el: Element): string[] {
  return [...(el.shadowRoot?.querySelectorAll(".divider") ?? [])].map((n) => n.textContent ?? "");
}

describe("dropped streams", () => {
  test("a stream cut before done ends in error with message.interrupted and no second request", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "exploring", tool: "read_file", path: "profile/PROFILE.md" }),
          frame("delta", { text: "The first part" }),
        ]),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "Tell me about the author.");
    await waitForState(el, "error");
    expect(query(el, ".interrupted").textContent).toBe("The answer was interrupted.");
    expect(errors(events)).toEqual([{ code: "stream_dropped" }]);
    expect(noticeText(el)).toBe(
      "The assistant cannot be reached. Check your connection and try again.",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch.to("/v1/chat")).toHaveLength(1);
    expect(states(events)).toEqual(["idle", "waiting", "streaming", "error"]);
  });

  test("a stream silent for 45 s is dropped", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: () => sseResponse([": open\n\n", frame("progress", { stage: "writing" })], true),
    });
    const { el, events } = mount();
    await openReady(el);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send(el, "Hello?");
    await vi.waitFor(() => expect(query(el, ".status").textContent).toContain("Writing"));
    await vi.advanceTimersByTimeAsync(44_000);
    expect(el.state).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(el.state).toBe("error");
    expect(errors(events)).toEqual([{ code: "stream_dropped" }]);
    expect(fetch.to("/v1/chat")).toHaveLength(1);
  });

  test("an invalid payload of a known event drops the stream; an unknown event is ignored", async () => {
    installTurnstile();
    let turn = 0;
    stubFetch({
      chat: () => {
        turn += 1;
        return turn === 1
          ? sseResponse([": open\n\n", "event: future\ndata: {}\n\n", ...answer("Fine.").slice(1)])
          : sseResponse([": open\n\n", 'event: delta\ndata: {"text":3}\n\n']);
      },
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "First?");
    await vi.waitFor(() => expect(query(el, ".assistant .content").textContent).toBe("Fine."));
    await waitForState(el, "idle");
    await send(el, "Second?");
    await waitForState(el, "error");
    expect(errors(events)).toEqual([{ code: "stream_dropped" }]);
  });

  test("an error event ends in error with error.generic and the Retry button restores the message", async () => {
    installTurnstile();
    stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "writing" }),
          frame("error", { code: "service_unavailable", message: "turn timeout" }),
          frame("done", { turnId: TURN, status: "error" }),
        ]),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "What is the most complex project?");
    await waitForState(el, "error");
    expect(errors(events)).toEqual([{ code: "service_unavailable" }]);
    expect(noticeText(el)).toBe("Something went wrong. Please try again.");
    expect(input(el).value).toBe("");
    query<HTMLButtonElement>(el, ".notice button").click();
    expect(el.state).toBe("idle");
    expect(input(el).value).toBe("What is the most complex project?");
  });
});

describe("expired sessions and conversations", () => {
  test("401: a new session, one resend without conversationId, and conversation.expired", async () => {
    const turnstile = installTurnstile();
    let sessions = 0;
    const fetch = stubFetch({
      sessions: () => {
        sessions += 1;
        return jsonResponse(201, { ...SESSION_OK, token: `${SESSION_TOKEN}${sessions}` });
      },
      chat: (_call, index) =>
        index === 1 ? errorResponse(401, "unauthorized") : sseResponse(answer(`Answer ${index}.`)),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "First question");
    await waitForState(el, "idle");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(1));
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "askfolio:message")).toHaveLength(2),
    );
    await send(el, "Second question");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(3));
    await waitForState(el, "idle");
    const chats = fetch.to("/v1/chat");
    expect(chats.map((call) => call.body)).toEqual([
      { scope: "all", message: "First question" },
      { scope: "all", message: "Second question", conversationId: CONVERSATION },
      { scope: "all", message: "Second question" },
    ]);
    expect(chats.map((call) => call.headers.get("Authorization"))).toEqual([
      `Bearer ${SESSION_TOKEN}1`,
      `Bearer ${SESSION_TOKEN}1`,
      `Bearer ${SESSION_TOKEN}2`,
    ]);
    expect(fetch.to("/v1/sessions")).toHaveLength(2);
    expect(turnstile.renders).toHaveLength(2);
    expect(dividers(el)).toEqual(["Your previous conversation expired. A new one has started."]);
    expect(errors(events)).toEqual([]);
  });

  test("a second 401 is not resent: error, two requests", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => errorResponse(401, "unauthorized") });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await waitForState(el, "error");
    expect(fetch.to("/v1/chat")).toHaveLength(2);
    expect(fetch.to("/v1/sessions")).toHaveLength(2);
    expect(errors(events)).toEqual([{ code: "unauthorized", httpStatus: 401 }]);
  });

  test("after a second 401 the refused session is dropped: the next send starts with a new one", async () => {
    installTurnstile();
    let sessions = 0;
    const fetch = stubFetch({
      sessions: () => {
        sessions += 1;
        return jsonResponse(201, { ...SESSION_OK, token: `${SESSION_TOKEN}${sessions}` });
      },
      chat: (_call, index) =>
        index < 2 ? errorResponse(401, "unauthorized") : sseResponse(answer("Answer.")),
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await waitForState(el, "error");
    query<HTMLButtonElement>(el, ".notice button").click();
    await send(el, "Hello?");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(3));
    await waitForState(el, "idle");
    expect(fetch.to("/v1/chat").map((call) => call.headers.get("Authorization"))).toEqual([
      `Bearer ${SESSION_TOKEN}1`,
      `Bearer ${SESSION_TOKEN}2`,
      `Bearer ${SESSION_TOKEN}3`,
    ]);
    expect(fetch.to("/v1/sessions")).toHaveLength(3);
  });

  test("404 not_found on a conversation: one resend without conversationId, same session", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: (_call, index) =>
        index === 1 ? errorResponse(404, "not_found") : sseResponse(answer(`Answer ${index}.`)),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "One");
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "askfolio:message")).toHaveLength(2),
    );
    await waitForState(el, "idle");
    await send(el, "Two");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(3));
    await waitForState(el, "idle");
    expect(fetch.to("/v1/chat").map((call) => call.body)).toEqual([
      { scope: "all", message: "One" },
      { scope: "all", message: "Two", conversationId: CONVERSATION },
      { scope: "all", message: "Two" },
    ]);
    expect(fetch.to("/v1/sessions")).toHaveLength(1);
    expect(dividers(el)).toEqual(["Your previous conversation expired. A new one has started."]);
  });
});

describe("limits", () => {
  test("409 conversation_limit stays idle with limited.conversation and New conversation", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: (_call, index) =>
        index === 1 ? errorResponse(409, "conversation_limit") : sseResponse(answer("Ok.")),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "One");
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "askfolio:message")).toHaveLength(2),
    );
    await waitForState(el, "idle");
    await send(el, "Two");
    await vi.waitFor(() =>
      expect(noticeText(el)).toBe(
        "This conversation has reached its maximum length. Start a new one to continue.",
      ),
    );
    expect(el.state).toBe("idle");
    expect(input(el).value).toBe("Two");
    expect(errors(events)).toEqual([{ code: "conversation_limit", httpStatus: 409 }]);
    query<HTMLButtonElement>(el, ".notice button").click();
    expect(noticeText(el)).toBeNull();
    expect(el.shadowRoot?.querySelectorAll(".msg")).toHaveLength(0);
    await send(el, "Two");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(3));
    expect(fetch.to("/v1/chat")[2]?.body).toEqual({ scope: "all", message: "Two" });
  });

  test("429 enters limited with the contact link and returns to idle after Retry-After", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: () => errorResponse(429, "rate_limited", { "Retry-After": "30" }),
    });
    const { el, events } = mount({ "contact-url": "https://jane.test/contact" });
    await openReady(el);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send(el, "Hello?");
    await vi.waitFor(() => expect(el.state).toBe("limited"));
    expect(noticeText(el)).toBe(
      "You have reached the message limit for now. Please come back later or get in touch directly.",
    );
    expect(query<HTMLAnchorElement>(el, ".notice a").href).toBe("https://jane.test/contact");
    expect(input(el).disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(el.state).toBe("limited");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(el.state).toBe("idle");
    expect(input(el).disabled).toBe(false);
    expect(input(el).value).toBe("Hello?");
    expect(errors(events)).toEqual([{ code: "rate_limited", httpStatus: 429 }]);
    expect(fetch.to("/v1/chat")).toHaveLength(1);
  });

  test("429 with Retry-After 5 (turns in flight hold the budget) is a short wait, not the day's end", async () => {
    installTurnstile();
    const fetch = stubFetch({
      chat: (_call, index) =>
        index === 0
          ? errorResponse(429, "rate_limited", { "Retry-After": "5" })
          : sseResponse(answer("Back.")),
    });
    const { el, events } = mount();
    await openReady(el);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send(el, "Hello?");
    await vi.waitFor(() => expect(el.state).toBe("limited"));
    expect(states(events)).not.toContain("budget-exhausted");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(el.state).toBe("idle");
    vi.useRealTimers();
    await send(el, "Hello?");
    await vi.waitFor(() => expect(fetch.to("/v1/chat")).toHaveLength(2));
    await waitForState(el, "idle");
    expect(states(events)).not.toContain("budget-exhausted");
    expect(fetch.to("/v1/health")).toHaveLength(1);
  });

  test("503 service_unavailable enters unavailable without a retry", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => errorResponse(503, "service_unavailable") });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await waitForState(el, "unavailable");
    expect(noticeText(el)).toBe("The assistant is currently unavailable.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch.to("/v1/chat")).toHaveLength(1);
    expect(query(el, ".launcher").classList.contains("muted")).toBe(true);
  });

  test("other errors (500, 400, unparseable bodies) end in error.generic", async () => {
    installTurnstile();
    const responses = [
      () => errorResponse(500, "internal_error"),
      () => errorResponse(400, "invalid_scope"),
      () => new Response("bad gateway", { status: 502 }),
    ];
    stubFetch({ chat: (_call, index) => (responses[index] as () => Response)() });
    const { el, events } = mount();
    await openReady(el);
    for (const _ of responses) {
      await send(el, "Hello?");
      await waitForState(el, "error");
      expect(noticeText(el)).toBe("Something went wrong. Please try again.");
      query<HTMLButtonElement>(el, ".notice button").click();
    }
    expect(errors(events)).toEqual([
      { code: "internal_error", httpStatus: 500 },
      { code: "invalid_scope", httpStatus: 400 },
      { code: "internal_error", httpStatus: 502 },
    ]);
  });

  test("a network failure ends in error.network; Retry puts the message back, nothing is resent", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => Promise.reject(new TypeError("Failed to fetch")) });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "Hello?");
    await waitForState(el, "error");
    expect(errors(events)).toEqual([{ code: "network_error" }]);
    query<HTMLButtonElement>(el, ".notice button").click();
    expect(input(el).value).toBe("Hello?");
    expect(fetch.to("/v1/chat")).toHaveLength(1);
  });

  test("client-side length check: input.tooLong inline, Send disabled, nothing sent", async () => {
    installTurnstile();
    const fetch = stubFetch({
      sessions: () =>
        jsonResponse(201, { ...SESSION_OK, limits: { ...SESSION_OK.limits, maxMessageChars: 10 } }),
      chat: () => never(),
    });
    const { el } = mount();
    await openReady(el);
    const field = input(el);
    field.value = "x".repeat(11);
    field.dispatchEvent(new Event("input"));
    expect(query(el, ".inline-error").hidden).toBe(false);
    expect(query(el, ".inline-error").textContent).toBe(
      "Your message is too long (10 characters max).",
    );
    expect(query(el, ".counter").textContent).toBe("11/10");
    expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(true);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(el.state).toBe("idle");
    expect(fetch.to("/v1/chat")).toEqual([]);
  });
});

describe("states while a turn runs", () => {
  test("labels: reading with the path, searching, writing, checking", async () => {
    installTurnstile();
    let push: ((chunk: string) => void) | undefined;
    stubFetch({
      chat: () => {
        const stream = controlledSse();
        push = stream.push;
        return stream.response;
      },
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hi");
    await vi.waitFor(() => expect(push).toBeDefined());
    const status = (): string => query(el, ".status").textContent ?? "";
    push?.(
      frame("progress", { stage: "exploring", tool: "read_file", path: "profile/PROFILE.md" }),
    );
    await vi.waitFor(() => expect(status()).toBe("Reading profile/PROFILE.md"));
    push?.(frame("progress", { stage: "exploring", tool: "search_files", path: "projects" }));
    await vi.waitFor(() => expect(status()).toBe("Looking through the files…"));
    push?.(frame("progress", { stage: "writing" }));
    await vi.waitFor(() => expect(status()).toBe("Writing the answer…"));
    push?.(frame("progress", { stage: "verifying" }));
    await waitForState(el, "verifying");
    expect(status()).toBe("Checking the answer before showing it…");
    push?.(frame("message", { text: "Done.", mode: "buffered", validation: "passed" }));
    push?.(frame("done", { turnId: TURN, conversationId: CONVERSATION, status: "ok" }));
    await waitForState(el, "idle");
    expect(query(el, ".status").hidden).toBe(true);
  });

  test("progress while streaming updates a transient status line and keeps the text", async () => {
    installTurnstile();
    let push: ((chunk: string) => void) | undefined;
    stubFetch({
      chat: () => {
        const stream = controlledSse();
        push = stream.push;
        return stream.response;
      },
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hi");
    await vi.waitFor(() => expect(push).toBeDefined());
    push?.(frame("delta", { text: "Part one" }));
    await waitForState(el, "streaming");
    push?.(frame("progress", { stage: "exploring", tool: "search_files", path: "projects" }));
    await vi.waitFor(() => expect(query(el, ".assistant .line").hidden).toBe(false));
    expect(query(el, ".assistant .line").textContent).toBe("Looking through the files…");
    await vi.waitFor(() => expect(query(el, ".assistant .content").textContent).toBe("Part one"));
    push?.(frame("progress", { stage: "verifying" }));
    await vi.waitFor(() =>
      expect(query(el, ".assistant .line").textContent).toBe(
        "Checking the answer before showing it…",
      ),
    );
    expect(el.state).toBe("streaming");
    push?.(frame("message", { text: "Final text.", mode: "buffered", validation: "passed" }));
    push?.(frame("done", { turnId: TURN, conversationId: CONVERSATION, status: "ok" }));
    await waitForState(el, "idle");
    expect(query(el, ".assistant .content").textContent).toBe("Final text.");
    expect(query(el, ".assistant .line").hidden).toBe(true);
  });

  test("waking: no response after 1 s on the first turn shows status.waking until it arrives", async () => {
    installTurnstile();
    let respond: ((response: Response) => void) | undefined;
    stubFetch({
      chat: () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    });
    const { el } = mount();
    await openReady(el);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send(el, "Hi");
    await vi.waitFor(() => expect(respond).toBeDefined());
    await vi.advanceTimersByTimeAsync(900);
    expect(query(el, ".status").textContent).toBe("");
    await vi.advanceTimersByTimeAsync(200);
    expect(query(el, ".status").textContent).toBe("Waking up the assistant…");
    vi.useRealTimers();
    respond?.(sseResponse(answer("Awake.")));
    await waitForState(el, "idle");
    expect(query(el, ".status").hidden).toBe(true);
  });

  test("one turn at a time: Send is disabled while a turn is in flight", async () => {
    installTurnstile();
    const fetch = stubFetch({ chat: () => never() });
    const { el } = mount();
    await openReady(el);
    await send(el, "One");
    await waitForState(el, "waiting");
    const field = input(el);
    field.value = "Two";
    field.dispatchEvent(new Event("input"));
    expect(query<HTMLButtonElement>(el, ".send").disabled).toBe(true);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetch.to("/v1/chat")).toHaveLength(1);
  });

  test("close() does not abort the turn; the answer is visible on reopen", async () => {
    installTurnstile();
    let respond: ((response: Response) => void) | undefined;
    stubFetch({
      chat: () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "Hi");
    await vi.waitFor(() => expect(respond).toBeDefined());
    el.close();
    expect(query(el, ".panel").hidden).toBe(true);
    respond?.(sseResponse(answer("Still here.")));
    await waitForState(el, "idle");
    el.open();
    expect(query(el, ".assistant .content").textContent).toBe("Still here.");
    expect(events.filter((event) => event.type === "askfolio:close")).toEqual([
      { type: "askfolio:close", detail: {} },
    ]);
  });
});
