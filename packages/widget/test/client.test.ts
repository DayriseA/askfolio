// @vitest-environment node
// The headless client's own behaviour (D13), under Node with its `fetch`, `getToken` and
// storage injected: the one resend after `401` and `404`, the stored session, one turn at a time,
// `stop()`, `forget()`, `destroy()` and what each method returns afterwards, Turnstile through
// `getToken`, the job-offer paths, every kind of failure, and rule 1: no call throws or rejects,
// even when a callback of the page does. The transcripts of docs/03 §8.4 are in
// client-transcripts.test.ts; Turnstile in a container and the DOM in client-dom.test.ts.
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AI_DISCLOSURE,
  AskfolioClient,
  messageLength,
  OFFER_DISCLAIMER,
  OFFER_NOTICE,
  offerTextLength,
  TURNSTILE_ACTION,
} from "../src/client.js";
import { COPY } from "../src/i18n.js";
import { DEFAULT_LIMITS } from "../src/session.js";
import {
  deferred,
  fakeService,
  makeClient,
  memoryStore,
  STORAGE_KEY,
  sessionBody,
  settle,
} from "./client-helpers.js";
import {
  errorResponse,
  HEALTH_OK,
  jsonResponse,
  never,
  SERVICE_URL,
  sseResponse,
  TEST_SITE_KEY,
} from "./helpers.js";
import { readDoc } from "./transcripts.js";

const CONVERSATION_1 = "c_Q29udmVyc2F0aW9uT25lMDE";
const CONVERSATION_2 = "c_Q29udmVyc2F0aW9uVHdvMDI";
const OFFER_TEXT = "Senior engineer. ".repeat(20);

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A complete chat stream answering `text`, saved in `conversationId` when given. */
function answer(text = "Hello.", conversationId: string | undefined = CONVERSATION_1): Response {
  return sseResponse([
    ": open\n\n",
    frame("delta", { text }),
    frame("message", { text, mode: "streamed", validation: "not_required" }),
    frame("sources", { files: [] }),
    frame("done", {
      turnId: "t_dHVybklkMDAwMDAwMDAwMDAw",
      ...(conversationId === undefined ? {} : { conversationId }),
      status: "ok",
    }),
  ]);
}

const REPORT = {
  formatVersion: 1,
  language: "en",
  summary: "Backend role.",
  requirements: [
    {
      requirement: "Node.js",
      importance: "must",
      match: "strong",
      evidence: [{ projectId: "profile", description: "Six years." }],
    },
  ],
  gaps: [],
  questionsForCandidate: [],
  disclaimer: OFFER_DISCLAIMER.en,
  input: { kind: "text", characters: 340, truncated: false },
};

function report(): Response {
  return sseResponse([
    ": open\n\n",
    frame("progress", { stage: "exploring" }),
    frame("result", { report: REPORT }),
    frame("sources", { files: [{ path: "profile/PROFILE.md", kind: "profile" }] }),
    frame("done", { turnId: "t_am9iT2ZmZXJUdXJuSWQwNA", status: "ok" }),
  ]);
}

function storedEntry(map: Map<string, string>): Record<string, unknown> | null {
  const text = map.get(STORAGE_KEY);
  return text === undefined ? null : (JSON.parse(text) as Record<string, unknown>);
}

function seeded(conversation: { id: string; scope: string } | null = null, inMs?: number) {
  return memoryStore({
    [STORAGE_KEY]: JSON.stringify({ v: 1, ...sessionBody(inMs, "af1.restored"), conversation }),
  });
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the one resend (docs/03 §11)", () => {
  test("401 on a continued conversation: one new session, one resend without the id, one notice", async () => {
    const chat = vi.fn((_call: unknown, index: number) =>
      index === 1
        ? errorResponse(401, "unauthorized")
        : answer("Hi.", index === 0 ? CONVERSATION_1 : CONVERSATION_2),
    );
    const tokens = ["af1.first", "af1.second"];
    const { client, service, getToken, store } = makeClient({
      chat,
      sessions: (_call, index) => jsonResponse(201, sessionBody(undefined, tokens[index])),
    });
    await client.sendMessage({ scope: "all", message: "First" });
    expect(client.conversation?.id).toBe(CONVERSATION_1);
    const expired = vi.fn();
    const result = await client.sendMessage({
      scope: "all",
      message: "Second",
      onConversationExpired: expired,
    });
    expect(result.ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(expired).toHaveBeenCalledTimes(1);
    const calls = service.to("/v1/chat");
    expect(calls).toHaveLength(3);
    expect(calls[1]?.body).toEqual({
      scope: "all",
      message: "Second",
      conversationId: CONVERSATION_1,
    });
    expect(calls[2]?.body).toEqual({ scope: "all", message: "Second" });
    expect(calls[1]?.headers.get("Authorization")).toBe("Bearer af1.first");
    expect(calls[2]?.headers.get("Authorization")).toBe("Bearer af1.second");
    expect(client.conversation).toEqual({ id: CONVERSATION_2, scope: "all" });
    expect(storedEntry(store.map)).toMatchObject({
      token: "af1.second",
      conversation: { id: CONVERSATION_2, scope: "all" },
    });
  });

  test("401 without a conversation: a new session and one resend, no notice", async () => {
    const { client, service, getToken } = makeClient({
      chat: (_call, index) => (index === 0 ? errorResponse(401, "unauthorized") : answer()),
    });
    const expired = vi.fn();
    const result = await client.sendMessage({
      scope: "all",
      message: "Hi",
      onConversationExpired: expired,
    });
    expect(result.ok).toBe(true);
    expect(service.to("/v1/chat")).toHaveLength(2);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(expired).not.toHaveBeenCalled();
  });

  test("404 not_found on a conversation: one resend without the id, no new session", async () => {
    const store = seeded({ id: CONVERSATION_1, scope: "all" });
    const { client, service, getToken } = makeClient(
      {
        chat: (_call, index) =>
          index === 0 ? errorResponse(404, "not_found") : answer("Hi.", CONVERSATION_2),
      },
      { store },
    );
    const expired = vi.fn();
    const result = await client.sendMessage({
      scope: "all",
      message: "Hi",
      onConversationExpired: expired,
    });
    expect(result.ok).toBe(true);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(getToken).not.toHaveBeenCalled();
    expect(service.to("/v1/sessions")).toHaveLength(0);
    expect(service.to("/v1/chat").map((call) => call.body)).toEqual([
      { scope: "all", message: "Hi", conversationId: CONVERSATION_1 },
      { scope: "all", message: "Hi" },
    ]);
    expect(client.conversation?.id).toBe(CONVERSATION_2);
  });

  test("a second 401 reaches the page after exactly one resend; the session is dropped", async () => {
    const { client, service, store } = makeClient({
      chat: () => errorResponse(401, "unauthorized"),
    });
    const result = await client.sendMessage({ scope: "all", message: "Hi" });
    expect(result).toEqual({
      ok: false,
      error: { kind: "http", code: "unauthorized", status: 401, retryAfter: null },
    });
    expect(service.to("/v1/chat")).toHaveLength(2);
    expect(client.session).toBeNull();
    expect(storedEntry(store.map)).toBeNull();
  });

  test("404 without a conversation is not resent", async () => {
    const { client, service } = makeClient({ chat: () => errorResponse(404, "not_found") });
    const result = await client.sendMessage({ scope: "all", message: "Hi" });
    expect(result.ok === false && result.error).toMatchObject({ kind: "http", code: "not_found" });
    expect(service.to("/v1/chat")).toHaveLength(1);
  });

  test("a job offer is resent once after a 401, with a new session", async () => {
    const { client, service, getToken } = makeClient({
      jobOffer: (_call, index) => (index === 0 ? errorResponse(401, "unauthorized") : report()),
    });
    const result = await client.sendOffer({ text: OFFER_TEXT });
    expect(result.ok && result.value.kind).toBe("report");
    expect(service.to("/v1/job-offer")).toHaveLength(2);
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  test("409, 429 and 503 are not resent", async () => {
    for (const [status, code, header] of [
      [409, "conversation_limit", undefined],
      [429, "rate_limited", "5"],
      [503, "service_unavailable", undefined],
    ] as const) {
      const { client, service } = makeClient({
        chat: () =>
          errorResponse(status, code, header === undefined ? {} : { "Retry-After": header }),
      });
      const result = await client.sendMessage({ scope: "all", message: "Hi" });
      expect(result).toEqual({
        ok: false,
        error: { kind: "http", code, status, retryAfter: header === undefined ? null : 5 },
      });
      expect(service.to("/v1/chat")).toHaveLength(1);
    }
  });
});

describe("the stored session", () => {
  test("constructing reads nothing; a valid entry is restored on first need, with no request", async () => {
    const store = seeded({ id: CONVERSATION_1, scope: "project:askfolio" });
    const { client, service } = makeClient({}, { store });
    expect(store.store.getItem).not.toHaveBeenCalled();
    expect(client.busy).toBe(false);
    expect(store.store.getItem).not.toHaveBeenCalled();
    expect(client.conversation).toEqual({ id: CONVERSATION_1, scope: "project:askfolio" });
    expect(store.store.getItem).toHaveBeenCalledWith(STORAGE_KEY);
    expect(client.session?.limits).toEqual(sessionBody().limits);
    expect(await client.connect()).toMatchObject({ ok: true });
    expect(service.calls).toHaveLength(0);
  });

  test("restored across two clients on one store: the second continues with the first's session", async () => {
    const store = memoryStore();
    const first = makeClient({ chat: () => answer("Hi.", CONVERSATION_1) }, { store });
    await first.client.sendMessage({ scope: "all", message: "Hi" });
    const second = makeClient({ chat: () => answer("Again.", CONVERSATION_1) }, { store });
    expect(second.client.session).toEqual(first.client.session);
    expect(second.client.conversation).toEqual({ id: CONVERSATION_1, scope: "all" });
    await second.client.sendMessage({ scope: "all", message: "Again" });
    expect(second.service.to("/v1/sessions")).toHaveLength(0);
    expect(second.getToken).not.toHaveBeenCalled();
    const call = second.service.to("/v1/chat")[0];
    expect(call?.body).toEqual({ scope: "all", message: "Again", conversationId: CONVERSATION_1 });
    expect(call?.headers.get("Authorization")).toBe(`Bearer ${sessionBody().token}`);
  });

  test("the entry holds exactly v, token, expiresAt, limits and conversation, under a key with the service URL", async () => {
    const { client, store } = makeClient({ chat: () => answer() });
    await client.sendMessage({ scope: "all", message: "Hi" });
    expect([...store.map.keys()]).toEqual([`askfolio:session:${SERVICE_URL}`]);
    const entry = storedEntry(store.map);
    expect(Object.keys(entry ?? {}).sort()).toEqual(
      ["conversation", "expiresAt", "limits", "token", "v"].sort(),
    );
    expect(entry?.v).toBe(1);
  });

  test("an entry inside the 60 s margin, or past its expiry, is not restored and is removed", async () => {
    for (const inMs of [30_000, -60_000]) {
      const store = seeded({ id: CONVERSATION_1, scope: "all" }, inMs);
      const { client } = makeClient({}, { store });
      expect(client.session).toBeNull();
      expect(client.conversation).toBeNull();
      expect(store.store.removeItem).toHaveBeenCalledWith(STORAGE_KEY);
      expect(store.map.size).toBe(0);
    }
  });

  test("a malformed or unknown-version entry is removed", () => {
    const valid = { v: 1, ...sessionBody(), conversation: null };
    for (const text of [
      "not json",
      "null",
      JSON.stringify({ ...valid, v: 2 }),
      JSON.stringify({ ...valid, token: "" }),
      JSON.stringify({ ...valid, token: "x".repeat(257) }),
      JSON.stringify({ ...valid, expiresAt: "tomorrow" }),
      JSON.stringify({ ...valid, limits: { ...valid.limits, maxMessageChars: -1 } }),
      JSON.stringify({ ...valid, limits: { ...valid.limits, jobOfferMaxPdfBytes: 1.5 } }),
      JSON.stringify({ ...valid, conversation: { id: CONVERSATION_1, scope: "project:Bad" } }),
      JSON.stringify({ ...valid, conversation: { id: "", scope: "all" } }),
    ]) {
      const store = memoryStore({ [STORAGE_KEY]: text });
      const { client } = makeClient({}, { store });
      expect(client.session, text).toBeNull();
      expect(store.map.size, text).toBe(0);
    }
  });

  test("a store that throws on read: memory mode, one removal attempt, and the turn completes", async () => {
    const store = memoryStore();
    store.store.getItem.mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const { client } = makeClient({ chat: () => answer() }, { store });
    const result = await client.sendMessage({ scope: "all", message: "Hi" });
    expect(result.ok).toBe(true);
    expect(store.store.removeItem).toHaveBeenCalledTimes(1);
    expect(store.store.setItem).not.toHaveBeenCalled();
    expect(client.conversation?.id).toBe(CONVERSATION_1);
  });

  test("a store that refuses a write: memory mode for the rest of the page, the turns complete", async () => {
    const store = memoryStore();
    store.store.setItem.mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const { client } = makeClient(
      { chat: (_call, index) => answer("Hi.", index === 0 ? CONVERSATION_1 : CONVERSATION_2) },
      { store },
    );
    expect((await client.sendMessage({ scope: "all", message: "Hi" })).ok).toBe(true);
    expect((await client.sendMessage({ scope: "all", message: "Again" })).ok).toBe(true);
    expect(store.store.setItem).toHaveBeenCalledTimes(1);
    expect(store.store.removeItem).toHaveBeenCalledTimes(1);
    expect(client.conversation?.id).toBe(CONVERSATION_2);
  });

  test("a store whose removal throws too still leaves a working client", async () => {
    const store = memoryStore();
    for (const method of [store.store.getItem, store.store.setItem, store.store.removeItem]) {
      method.mockImplementation(() => {
        throw new Error("broken");
      });
    }
    const { client } = makeClient({ chat: () => answer() }, { store });
    expect((await client.sendMessage({ scope: "all", message: "Hi" })).ok).toBe(true);
    client.newConversation();
    client.forget();
    expect(client.session).toBeNull();
  });

  test('"session" uses the global sessionStorage; "memory" never touches it', async () => {
    const storage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    const store = memoryStore();
    vi.stubGlobal("sessionStorage", store.store);
    for (const choice of ["session", undefined, "memory"] as const) {
      store.map.clear();
      const service = fakeService({ chat: () => answer() });
      const client = new AskfolioClient({
        serviceUrl: SERVICE_URL,
        turnstile: { getToken: async () => "token" },
        fetch: service.fetch,
        ...(choice === undefined ? {} : { storage: choice }),
      });
      expect((await client.sendMessage({ scope: "all", message: "Hi" })).ok).toBe(true);
      expect(client.conversation?.id).toBe(CONVERSATION_1);
      expect(store.map.has(STORAGE_KEY), String(choice)).toBe(choice !== "memory");
    }
    vi.unstubAllGlobals();
    expect((globalThis as { sessionStorage?: Storage }).sessionStorage).toBe(storage);
  });

  test("a sessionStorage that is absent, or throws when read, leaves a working client in memory", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    const variants: PropertyDescriptor[] = [
      { value: undefined, configurable: true },
      {
        get() {
          throw new DOMException("denied", "SecurityError");
        },
        configurable: true,
      },
    ];
    try {
      for (const variant of variants) {
        Object.defineProperty(globalThis, "sessionStorage", variant);
        const service = fakeService({ chat: () => answer() });
        const client = new AskfolioClient({
          serviceUrl: SERVICE_URL,
          turnstile: { getToken: async () => "token" },
          fetch: service.fetch,
        });
        expect(client.session).toBeNull();
        expect((await client.sendMessage({ scope: "all", message: "Hi" })).ok).toBe(true);
        expect(client.conversation?.id).toBe(CONVERSATION_1);
      }
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, "sessionStorage");
      else Object.defineProperty(globalThis, "sessionStorage", descriptor);
    }
  });

  test("another scope starts a new conversation and drops the stored one", async () => {
    const store = seeded({ id: CONVERSATION_1, scope: "all" });
    const { client, service } = makeClient({ chat: () => never() }, { store });
    void client.sendMessage({ scope: "profile", message: "Hi" });
    await settle();
    expect(service.to("/v1/chat")[0]?.body).toEqual({ scope: "profile", message: "Hi" });
    expect(storedEntry(store.map)?.conversation).toBeNull();
    client.stop();
  });

  test("newConversation() forgets the id in memory and in storage, and keeps the session", async () => {
    const store = seeded({ id: CONVERSATION_1, scope: "all" });
    const { client, service } = makeClient(
      { chat: () => answer("Hi.", CONVERSATION_2) },
      { store },
    );
    client.newConversation();
    expect(client.conversation).toBeNull();
    expect(storedEntry(store.map)).toMatchObject({ token: "af1.restored", conversation: null });
    await client.sendMessage({ scope: "all", message: "Hi" });
    expect(service.to("/v1/chat")[0]?.body).toEqual({ scope: "all", message: "Hi" });
  });

  test("forget() removes the entry and the session; the next send needs Turnstile again", async () => {
    const store = seeded({ id: CONVERSATION_1, scope: "all" });
    const { client, getToken } = makeClient({ chat: () => answer() }, { store });
    expect(client.session).not.toBeNull();
    client.forget();
    expect(store.map.size).toBe(0);
    expect(client.session).toBeNull();
    expect(client.conversation).toBeNull();
    await client.sendMessage({ scope: "all", message: "Hi" });
    expect(getToken).toHaveBeenCalledTimes(1);
  });
});

describe("one turn at a time, stop(), destroy()", () => {
  test("a send during a turn is busy, with no request; so is a job offer", async () => {
    const { client, service } = makeClient({ chat: () => never() });
    const first = client.sendMessage({ scope: "all", message: "First" });
    expect(client.busy).toBe(true);
    expect(await client.sendMessage({ scope: "all", message: "Second" })).toEqual({
      ok: false,
      error: { kind: "busy" },
    });
    expect(await client.sendOffer({ text: OFFER_TEXT })).toEqual({
      ok: false,
      error: { kind: "busy" },
    });
    await settle();
    expect(service.to("/v1/chat")).toHaveLength(1);
    expect(service.to("/v1/job-offer")).toHaveLength(0);
    client.stop();
    expect(await first).toEqual({ ok: false, error: { kind: "aborted" } });
  });

  test("stop() during the stream: aborted, the request's signal aborts, and the next send is accepted", async () => {
    const texts: string[] = [];
    const { client, service } = makeClient({
      chat: (_call, index) =>
        index === 0
          ? sseResponse([": open\n\n", frame("delta", { text: "Partial" })], true)
          : answer(),
    });
    const first = client.sendMessage({
      scope: "all",
      message: "First",
      onText: (text) => texts.push(text),
    });
    await vi.waitFor(() => expect(texts).toEqual(["Partial"]));
    client.stop();
    expect(await first).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(service.to("/v1/chat")[0]?.signal?.aborted).toBe(true);
    expect(client.busy).toBe(false);
    expect(client.conversation).toBeNull();
    expect((await client.sendMessage({ scope: "all", message: "Again" })).ok).toBe(true);
  });

  test("stop() without a turn does nothing", () => {
    const { client } = makeClient();
    expect(() => client.stop()).not.toThrow();
  });

  test("stop() while the session is created: aborted at once; the session is kept for the next send", async () => {
    const token = deferred<string>();
    const { client, service, getToken } = makeClient({ chat: () => answer() });
    getToken.mockImplementationOnce(() => token.promise);
    const first = client.sendMessage({ scope: "all", message: "First" });
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledTimes(1));
    client.stop();
    expect(await first).toEqual({ ok: false, error: { kind: "aborted" } });
    token.resolve("token");
    await vi.waitFor(() => expect(client.session).not.toBeNull());
    expect(service.to("/v1/chat")).toHaveLength(0);
    expect((await client.sendMessage({ scope: "all", message: "Again" })).ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  test("connect() and a send share one session attempt; concurrent connect() calls too", async () => {
    const { client, service, getToken } = makeClient({ chat: () => answer() });
    const [a, b, c] = await Promise.all([
      client.connect(),
      client.connect(),
      client.sendMessage({ scope: "all", message: "Hi" }),
    ]);
    expect(a.ok && b.ok && c.ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(service.to("/v1/health")).toHaveLength(1);
    expect(service.to("/v1/sessions")).toHaveLength(1);
    expect(a).toEqual({ ok: true, value: client.session });
  });

  test("destroy() during a turn: aborted; afterwards every method answers without a request", async () => {
    const store = memoryStore();
    const { client, service } = makeClient(
      { chat: (_call, index) => (index === 0 ? answer() : never()) },
      { store },
    );
    await client.sendMessage({ scope: "all", message: "Hi" });
    const session = client.session;
    const conversation = client.conversation;
    const limits = client.limits;
    const pending = client.sendMessage({ scope: "all", message: "Again" });
    await settle();
    client.destroy();
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    const before = service.calls.length;
    expect(await client.connect()).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "aborted" },
    });
    expect(await client.sendOffer({ text: OFFER_TEXT })).toEqual({
      ok: false,
      error: { kind: "aborted" },
    });
    expect(await client.health()).toMatchObject({ status: "unavailable", retryAt: null });
    expect(service.calls).toHaveLength(before);
    expect(await client.checkOffer({ text: "short" })).toEqual({
      kind: "input",
      code: "offer_text_too_short",
      limit: limits.jobOfferMinTextChars,
    });
    expect(client.session).toEqual(session);
    expect(client.conversation).toEqual(conversation);
    expect(client.limits).toEqual(limits);
    expect(client.busy).toBe(false);
    // Storage is kept for the next page.
    expect(storedEntry(store.map)?.conversation).toEqual(conversation);
    client.destroy();
    client.forget();
    client.newConversation();
    expect(storedEntry(store.map)?.conversation).toEqual(conversation);
  });

  test("destroy() while getToken runs: aborted, its signal aborts, no session request", async () => {
    const { client, service, getToken } = makeClient();
    let signal: AbortSignal | undefined;
    getToken.mockImplementationOnce((_key, given) => {
      signal = given;
      return never() as unknown as Promise<string>;
    });
    const pending = client.connect();
    await vi.waitFor(() => expect(signal).toBeDefined());
    client.destroy();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(service.to("/v1/sessions")).toHaveLength(0);
  });

  test("forget() during a turn stops it", async () => {
    const { client } = makeClient({ chat: () => never() });
    const pending = client.sendMessage({ scope: "all", message: "Hi" });
    await settle();
    client.forget();
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
  });
});

describe("Turnstile through getToken, and health", () => {
  test("getToken receives the site key from health; a null token is a challenge failure, retried next time", async () => {
    const { client, getToken, service } = makeClient();
    getToken.mockResolvedValueOnce(null as unknown as string);
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "challenge" },
    });
    expect(getToken.mock.calls[0]?.[0]).toBe(TEST_SITE_KEY);
    expect(service.to("/v1/sessions")).toHaveLength(0);
    expect((await client.connect()).ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(2);
    // Health was called once: the site key is kept.
    expect(service.to("/v1/health")).toHaveLength(1);
  });

  test("a getToken that throws is a challenge failure, logged", async () => {
    const { client, getToken } = makeClient();
    getToken.mockRejectedValueOnce(new Error("widget crashed"));
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "challenge" },
    });
    expect(errors).toHaveBeenCalled();
  });

  test("the service refusing the token is turnstile/rejected", async () => {
    const { client } = makeClient({ sessions: () => errorResponse(403, "turnstile_failed") });
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "rejected" },
    });
  });

  test("no usable turnstile option: turnstile/container, logged", async () => {
    const service = fakeService();
    const client = new AskfolioClient({
      serviceUrl: SERVICE_URL,
      turnstile: {} as never,
      fetch: service.fetch,
    });
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "turnstile", reason: "container" },
    });
    expect(errors).toHaveBeenCalled();
  });

  test("health: available, budget exhausted until the next 00:00 UTC, unavailable with a reason", async () => {
    const answers = [
      () => jsonResponse(200, HEALTH_OK),
      () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }),
      () => jsonResponse(200, { ...HEALTH_OK, snapshot: null }),
      () => jsonResponse(500, {}),
      () => Promise.reject(new TypeError("offline")),
    ];
    const { client } = makeClient({
      health: (_call, index) => answers[index]?.() ?? jsonResponse(200, HEALTH_OK),
    });
    expect(await client.health()).toMatchObject({
      status: "available",
      retryAt: null,
      reason: null,
    });
    const exhausted = await client.health();
    const midnight = new Date(exhausted.checkedAt);
    midnight.setUTCHours(24, 0, 0, 0);
    expect(exhausted).toMatchObject({ status: "budget_exhausted", retryAt: midnight.getTime() });
    expect(await client.health()).toMatchObject({ status: "unavailable", reason: "no_snapshot" });
    expect(await client.health()).toMatchObject({ status: "unavailable", reason: "http_status" });
    expect(await client.health()).toMatchObject({ status: "unavailable", reason: "network" });
  });

  test("a session needed while health says unavailable or exhausted: `unavailable`, nothing else sent", async () => {
    for (const [body, status] of [
      [{ ...HEALTH_OK, snapshot: null }, "unavailable"],
      [{ ...HEALTH_OK, budget: "exhausted" }, "budget_exhausted"],
    ] as const) {
      const { client, service, getToken } = makeClient({ health: () => jsonResponse(200, body) });
      expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
        ok: false,
        error: { kind: "unavailable", status },
      });
      expect(getToken).not.toHaveBeenCalled();
      expect(service.calls.map((call) => call.path)).toEqual(["/v1/health"]);
    }
  });

  test("an invalid serviceUrl: constructs, logs once, health says invalid_service_url, no request", async () => {
    const service = fakeService();
    const client = new AskfolioClient({
      serviceUrl: "https://askfolio.test/?q=1",
      turnstile: { getToken: async () => "token" },
      fetch: service.fetch,
    });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(await client.health()).toMatchObject({
      status: "unavailable",
      reason: "invalid_service_url",
    });
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "unavailable", status: "unavailable" },
    });
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "unavailable", status: "unavailable" },
    });
    expect(client.session).toBeNull();
    expect(client.limits).toEqual(DEFAULT_LIMITS);
    expect(service.calls).toHaveLength(0);
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe("input checks", () => {
  test("messages: invalid scope, empty after normalisation, too long; nothing is sent", async () => {
    const { client, service } = makeClient();
    expect(await client.sendMessage({ scope: "project:Nope" as "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "input", code: "invalid_scope", limit: null },
    });
    expect(await client.sendMessage({ scope: "all", message: " \n\t " })).toEqual({
      ok: false,
      error: { kind: "input", code: "message_empty", limit: null },
    });
    const max = DEFAULT_LIMITS.maxMessageChars;
    expect(await client.sendMessage({ scope: "all", message: "é".repeat(max + 1) })).toEqual({
      ok: false,
      error: { kind: "input", code: "message_too_long", limit: max },
    });
    expect(service.calls).toHaveLength(0);
    expect(messageLength("  héllo  ")).toBe(5);
    expect(messageLength("😀")).toBe(1);
  });

  test("the session's limits apply once there is one", async () => {
    const store = memoryStore({
      [STORAGE_KEY]: JSON.stringify({
        v: 1,
        ...sessionBody(),
        limits: { ...sessionBody().limits, maxMessageChars: 10 },
        conversation: null,
      }),
    });
    const { client } = makeClient({}, { store });
    expect(client.limits.maxMessageChars).toBe(10);
    expect(await client.sendMessage({ scope: "all", message: "x".repeat(11) })).toEqual({
      ok: false,
      error: { kind: "input", code: "message_too_long", limit: 10 },
    });
  });

  test("job offers: every client check, through checkOffer and sendOffer, with no request", async () => {
    const { client, service } = makeClient();
    const limits = DEFAULT_LIMITS;
    const big = new Blob([new Uint8Array(limits.jobOfferMaxPdfBytes + 1)], {
      type: "application/pdf",
    });
    const cases: [Parameters<typeof client.checkOffer>[0], string, number | null][] = [
      [{ text: "" }, "offer_text_too_short", limits.jobOfferMinTextChars],
      [{ text: "short" }, "offer_text_too_short", limits.jobOfferMinTextChars],
      [
        { text: "x".repeat(limits.jobOfferMaxTextChars + 1) },
        "offer_text_too_long",
        limits.jobOfferMaxTextChars,
      ],
      [{ pdf: new Blob(["%PDF-1.7"], { type: "text/plain" }) }, "offer_pdf_type", null],
      [{ pdf: new Blob(["no signature"], { type: "application/pdf" }) }, "offer_pdf_type", null],
      [{ pdf: "not a blob" as unknown as Blob }, "offer_pdf_type", null],
      [{ pdf: big }, "offer_pdf_too_large", limits.jobOfferMaxPdfBytes],
    ];
    for (const [input, code, limit] of cases) {
      expect(await client.checkOffer(input), code).toEqual({ kind: "input", code, limit });
      expect(await client.sendOffer(input), code).toEqual({
        ok: false,
        error: { kind: "input", code, limit },
      });
    }
    expect(await client.checkOffer({ text: OFFER_TEXT })).toBeNull();
    expect(await client.checkOffer({ pdf: new File(["%PDF-1.4"], "cv.PDF") })).toBeNull();
    expect(service.calls).toHaveLength(0);
    expect(client.busy).toBe(false);
    expect(offerTextLength("  a\r\nb  ")).toBe(offerTextLength("a\nb"));
  });

  test("a pasted offer is sent normalised as JSON { text }", async () => {
    const { client, service } = makeClient({ jobOffer: () => report() });
    await client.sendOffer({ text: `  ${OFFER_TEXT}\r\n` });
    const call = service.to("/v1/job-offer")[0];
    expect(call?.headers.get("Content-Type")).toBe("application/json");
    expect(call?.body).toEqual({ text: OFFER_TEXT.trim() });
  });
});

describe("job offers", () => {
  test("the service's refusals are http errors with their code", async () => {
    for (const [status, code] of [
      [413, "payload_too_large"],
      [415, "unsupported_media_type"],
      [422, "document_unreadable"],
    ] as const) {
      const { client, service } = makeClient({ jobOffer: () => errorResponse(status, code) });
      const result = await client.sendOffer({
        pdf: new File(["%PDF-1.7"], "offer.pdf", { type: "application/pdf" }),
      });
      expect(result).toEqual({
        ok: false,
        error: { kind: "http", code, status, retryAfter: null },
      });
      expect(service.to("/v1/job-offer")).toHaveLength(1);
    }
  });

  test("a refused analysis is a refusal to show as text, never a report", async () => {
    const refusal = "I cannot analyse this offer.";
    const { client } = makeClient({
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("progress", { stage: "verifying" }),
          frame("message", { text: refusal, mode: "buffered", validation: "refused" }),
          frame("sources", { files: [] }),
          frame("done", { turnId: "t_cmVmdXNlZFR1cm5JZDAwMDAw", status: "refused" }),
        ]),
    });
    expect(await client.sendOffer({ text: OFFER_TEXT })).toEqual({
      ok: true,
      value: { kind: "refused", text: refusal, sources: [], turnId: "t_cmVmdXNlZFR1cm5JZDAwMDAw" },
    });
  });

  test("a stream with neither a report nor a refusal is a stream error", async () => {
    const { client } = makeClient({
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          frame("done", { turnId: "t_ZW1wdHlUdXJuSWQwMDAwMDAw", status: "ok" }),
        ]),
    });
    expect(await client.sendOffer({ text: OFFER_TEXT })).toEqual({
      ok: false,
      error: { kind: "stream", code: "internal_error" },
    });
  });
});

describe("rule 1: nothing throws or rejects", () => {
  test("a network failure is `network`, for health, the session and the turn", async () => {
    const { client } = makeClient({ chat: () => Promise.reject(new TypeError("Failed to fetch")) });
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "network" },
    });
    const broken = makeClient({ sessions: () => Promise.reject(new TypeError("Failed to fetch")) });
    expect(await broken.client.connect()).toEqual({ ok: false, error: { kind: "network" } });
  });

  test("a fetch option that throws synchronously is `network`", async () => {
    const client = new AskfolioClient({
      serviceUrl: SERVICE_URL,
      turnstile: { getToken: async () => "token" },
      fetch: (() => {
        throw new Error("sync");
      }) as typeof fetch,
    });
    expect(await client.health()).toMatchObject({ status: "unavailable", reason: "network" });
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "unavailable", status: "unavailable" },
    });
  });

  test("callbacks that throw or reject are logged, and the turn still resolves", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const store = seeded({ id: CONVERSATION_1, scope: "all" });
      const { client } = makeClient(
        {
          chat: (_call, index) =>
            index === 0
              ? errorResponse(404, "not_found")
              : sseResponse([
                  ": open\n\n",
                  frame("progress", { stage: "exploring", tool: "read_file", path: "index.md" }),
                  frame("delta", { text: "Hi" }),
                  frame("message", { text: "Hi", mode: "streamed", validation: "not_required" }),
                  frame("done", {
                    turnId: "t_dHVybklkMDAwMDAwMDAwMDAw",
                    conversationId: CONVERSATION_2,
                    status: "ok",
                  }),
                ]),
        },
        { store },
      );
      const result = await client.sendMessage({
        scope: "all",
        message: "Hi",
        onText: () => {
          throw new Error("render failed");
        },
        onProgress: async () => {
          throw new Error("async failure");
        },
        onConversationExpired: () => {
          throw new Error("notice failed");
        },
      });
      expect(result.ok && result.value.text).toBe("Hi");
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
      expect(errors.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  test("callbacks returning a rejected promise of another realm, or a hostile thenable, are logged", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const rejectOther = runInNewContext(
        '() => Promise.reject(new Error("rejected in another realm"))',
      ) as () => unknown;
      const probe = rejectOther() as Promise<unknown>;
      probe.catch(() => undefined);
      expect(probe instanceof Promise).toBe(false);
      const store = seeded({ id: CONVERSATION_1, scope: "all" });
      const { client } = makeClient(
        {
          chat: (_call, index) =>
            index === 0
              ? errorResponse(404, "not_found")
              : sseResponse([
                  ": open\n\n",
                  frame("progress", { stage: "exploring" }),
                  frame("delta", { text: "Hi" }),
                  frame("message", { text: "Hi", mode: "streamed", validation: "not_required" }),
                  frame("done", { turnId: "t_dHVybklkMDAwMDAwMDAwMDAw", status: "ok" }),
                ]),
        },
        { store },
      );
      const result = await client.sendMessage({
        scope: "all",
        message: "Hi",
        onText: rejectOther,
        onProgress: rejectOther,
        onConversationExpired: rejectOther,
      });
      expect(result.ok && result.value.text).toBe("Hi");
      const hostile = [
        {
          // biome-ignore lint/suspicious/noThenProperty: hostile thenables, on purpose.
          get then() {
            throw new Error("then getter");
          },
        },
        {
          // biome-ignore lint/suspicious/noThenProperty: hostile thenables, on purpose.
          then() {
            throw new Error("then threw");
          },
        },
        // biome-ignore lint/suspicious/noThenProperty: hostile thenables, on purpose.
        { then: 42 },
      ];
      for (const value of hostile) {
        const again = await client.sendMessage({
          scope: "all",
          message: "Again",
          onText: () => value,
        });
        expect(again.ok).toBe(true);
      }
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
      expect(
        errors.mock.calls.filter((call: unknown[]) =>
          String(call[0]).includes("a callback rejected"),
        ),
      ).toHaveLength(4);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  test("garbage options and arguments: every call resolves, none throws", async () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("hostile getter");
        },
      },
    );
    for (const options of [undefined, null, 42, {}, { serviceUrl: 5 }, hostile]) {
      const client = new AskfolioClient(options as never);
      expect(await client.health()).toMatchObject({ status: "unavailable" });
      expect((await client.connect()).ok).toBe(false);
      expect((await client.sendMessage(undefined as never)).ok).toBe(false);
      expect((await client.sendMessage(hostile as never)).ok).toBe(false);
      expect((await client.sendOffer(null as never)).ok).toBe(false);
      expect(await client.checkOffer(42 as never)).toMatchObject({ kind: "input" });
      expect(client.session).toBeNull();
      expect(client.conversation).toBeNull();
      expect(client.limits).toEqual(DEFAULT_LIMITS);
      client.stop();
      client.newConversation();
      client.forget();
      client.destroy();
    }
  });
});

describe("forget() and the session being created", () => {
  test("forget() during the initial health check: the attempt keeps nothing, in memory or storage", async () => {
    const health = deferred<Response>();
    const store = memoryStore();
    const { client, service, getToken } = makeClient(
      { health: (_call, index) => (index === 0 ? health.promise : jsonResponse(200, HEALTH_OK)) },
      { store },
    );
    const pending = client.connect();
    await vi.waitFor(() => expect(service.to("/v1/health")).toHaveLength(1));
    client.forget();
    health.resolve(jsonResponse(200, HEALTH_OK));
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    await settle();
    expect(client.session).toBeNull();
    expect(store.map.has(STORAGE_KEY)).toBe(false);
    expect(getToken).not.toHaveBeenCalled();
    expect(service.to("/v1/sessions")).toHaveLength(0);
  });

  test("forget() while getToken never settles: its signal aborts, connect() is aborted, the next send starts a new attempt at once", async () => {
    const { client, service, getToken } = makeClient({ chat: () => answer() });
    let signal: AbortSignal | undefined;
    getToken.mockImplementationOnce((_key, given) => {
      signal = given;
      return new Promise<string>(() => undefined);
    });
    const pending = client.connect();
    await vi.waitFor(() => expect(signal).toBeDefined());
    client.forget();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    const result = await client.sendMessage({ scope: "all", message: "Hi" });
    expect(result.ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(client.busy).toBe(false);
    expect(service.to("/v1/sessions")).toHaveLength(1);
    expect(client.session).not.toBeNull();
  });

  test("forget() while getToken is pending, which settles late: its token is ignored, the next send uses a new one", async () => {
    const late = deferred<string>();
    const store = memoryStore();
    const { client, service, getToken } = makeClient(
      {
        chat: () => answer(),
        sessions: (_call, index) =>
          jsonResponse(201, sessionBody(undefined, `af1.session${index}`)),
      },
      { store },
    );
    getToken.mockImplementationOnce(() => late.promise);
    getToken.mockImplementationOnce(async () => "token-2");
    const pending = client.connect();
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledTimes(1));
    client.forget();
    const sent = client.sendMessage({ scope: "all", message: "Hi" });
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledTimes(2));
    late.resolve("token-1");
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    expect((await sent).ok).toBe(true);
    await settle();
    expect(service.to("/v1/sessions").map((call) => call.body)).toEqual([
      { turnstileToken: "token-2" },
    ]);
    expect(service.to("/v1/chat")[0]?.headers.get("Authorization")).toBe("Bearer af1.session0");
    expect(storedEntry(store.map)?.token).toBe("af1.session0");
  });

  test("forget() while POST /v1/sessions is in flight: the request aborts, nothing is kept, the next connect() starts over", async () => {
    const store = memoryStore();
    const { client, service, getToken } = makeClient(
      { sessions: (_call, index) => (index === 0 ? never() : jsonResponse(201, sessionBody())) },
      { store },
    );
    const pending = client.connect();
    await vi.waitFor(() => expect(service.to("/v1/sessions")).toHaveLength(1));
    client.forget();
    expect(service.to("/v1/sessions")[0]?.signal?.aborted).toBe(true);
    expect(await pending).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(client.session).toBeNull();
    expect(store.map.has(STORAGE_KEY)).toBe(false);
    expect((await client.connect()).ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(store.map.has(STORAGE_KEY)).toBe(true);
  });

  test("stop() still keeps a session being created; destroy() aborts one begun after forget()", async () => {
    const token = deferred<string>();
    const { client, getToken } = makeClient({ chat: () => never() });
    getToken.mockImplementationOnce(() => token.promise);
    const sent = client.sendMessage({ scope: "all", message: "Hi" });
    const connecting = client.connect();
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledTimes(1));
    client.stop();
    expect(await sent).toEqual({ ok: false, error: { kind: "aborted" } });
    token.resolve("token");
    expect((await connecting).ok).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(1);

    const other = makeClient();
    const signals: AbortSignal[] = [];
    other.getToken.mockImplementation((_key, given) => {
      signals.push(given);
      return new Promise<string>(() => undefined);
    });
    const first = other.client.connect();
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    other.client.forget();
    expect(await first).toEqual({ ok: false, error: { kind: "aborted" } });
    const second = other.client.connect();
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1]?.aborted).toBe(false);
    other.client.destroy();
    expect(signals[1]?.aborted).toBe(true);
    expect(await second).toEqual({ ok: false, error: { kind: "aborted" } });
    expect(other.service.to("/v1/sessions")).toHaveLength(0);
  });
});

describe("failures right after a step: storage, session expiry, a done with status error", () => {
  test("a storage write that fails right after a turn completes: the answer is returned, the client continues in memory", async () => {
    const store = memoryStore();
    const { client, service } = makeClient(
      { chat: (_call, index) => answer("Hi.", index === 0 ? CONVERSATION_1 : CONVERSATION_2) },
      { store },
    );
    expect((await client.connect()).ok).toBe(true);
    expect(store.store.setItem).toHaveBeenCalledTimes(1);
    store.store.setItem.mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const result = await client.sendMessage({ scope: "all", message: "Hi" });
    expect(result).toMatchObject({
      ok: true,
      value: { text: "Hi.", conversationId: CONVERSATION_1 },
    });
    expect(client.conversation?.id).toBe(CONVERSATION_1);
    expect(store.map.has(STORAGE_KEY)).toBe(false);
    expect((await client.sendMessage({ scope: "all", message: "Again" })).ok).toBe(true);
    expect(service.to("/v1/chat")[1]?.body).toEqual({
      scope: "all",
      message: "Again",
      conversationId: CONVERSATION_1,
    });
    expect(client.conversation?.id).toBe(CONVERSATION_2);
    expect(store.store.setItem).toHaveBeenCalledTimes(2);
  });

  test("a session response whose expiresAt cannot be parsed: http/internal_error, nothing kept", async () => {
    const store = memoryStore();
    const { client, service } = makeClient(
      { sessions: () => jsonResponse(201, { ...sessionBody(), expiresAt: "tomorrow" }) },
      { store },
    );
    expect(await client.connect()).toEqual({
      ok: false,
      error: { kind: "http", code: "internal_error", status: 201, retryAfter: null },
    });
    expect(client.session).toBeNull();
    expect(store.map.has(STORAGE_KEY)).toBe(false);
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toMatchObject({
      ok: false,
      error: { kind: "http", code: "internal_error" },
    });
    expect(service.to("/v1/chat")).toHaveLength(0);
  });

  test("a stream whose done has status error, with no error event before it: stream/internal_error", async () => {
    const { client } = makeClient({
      chat: () =>
        sseResponse([
          ": open\n\n",
          frame("message", { text: "Hi", mode: "streamed", validation: "not_required" }),
          frame("done", {
            turnId: "t_dHVybklkMDAwMDAwMDAwMDAw",
            conversationId: CONVERSATION_1,
            status: "error",
          }),
        ]),
    });
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toEqual({
      ok: false,
      error: { kind: "stream", code: "internal_error" },
    });
    expect(client.conversation).toBeNull();
    expect(client.busy).toBe(false);
  });
});

describe("texts", () => {
  test("AI_DISCLOSURE is panel.disclosure and the text of docs/08 §8 and docs/06 §10 item 1", () => {
    expect(AI_DISCLOSURE.en).toBe(COPY.en["panel.disclosure"]);
    expect(AI_DISCLOSURE.fr).toBe(COPY.fr["panel.disclosure"]);
    const widgetDoc = readDoc("08-widget.md");
    const securityDoc = readDoc("06-security-and-abuse.md");
    for (const text of [AI_DISCLOSURE.en, AI_DISCLOSURE.fr]) {
      expect(widgetDoc).toContain(text);
      expect(securityDoc).toContain(`"${text}"`);
    }
    expect(Object.isFrozen(AI_DISCLOSURE)).toBe(true);
  });

  test("OFFER_DISCLAIMER and TURNSTILE_ACTION", () => {
    expect(OFFER_DISCLAIMER.en).toMatch(/^This analysis was generated by an AI assistant/);
    expect(OFFER_DISCLAIMER.fr).toMatch(/^Cette analyse a été générée par un assistant IA/);
    expect(TURNSTILE_ACTION).toBe("askfolio_session");
  });

  test("OFFER_NOTICE: the texts the owner approved, in the future tense", () => {
    expect(OFFER_NOTICE).toEqual({
      en: "The analysis will be generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview.",
      fr: "L'analyse sera générée par un assistant IA à partir du contenu de ce portfolio. Elle peut être incomplète ou erronée et doit être relue par un humain. Elle ne constitue pas une évaluation du candidat et ne remplace pas un entretien.",
    });
    expect(Object.isFrozen(OFFER_NOTICE)).toBe(true);
    expect(OFFER_NOTICE).not.toEqual(OFFER_DISCLAIMER);
  });
});

describe("a budget this version does not know is read as ok (docs/03 §1, docs/14)", () => {
  function turn(budget: string): Response {
    return sseResponse([
      ": open\n\n",
      frame("message", { text: "Fine.", mode: "streamed", validation: "not_required" }),
      frame("sources", { files: [] }),
      frame("done", { turnId: "t_dHVybklkMDAwMDAwMDAwMDAw", status: "ok", budget }),
    ]);
  }

  test("in health, in the session response and in a done", async () => {
    const first = makeClient({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "paused" }),
    });
    expect(await first.client.health()).toMatchObject({ status: "available", budget: "ok" });
    expect(first.client.usage.budget).toBe("ok");

    const { client } = makeClient({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "near_limit" }),
      sessions: () => jsonResponse(201, { ...sessionBody(), budget: "paused" }),
      chat: (_call, index) => turn(index === 0 ? "near_limit" : "paused"),
    });
    expect(await client.connect()).toMatchObject({ ok: true });
    expect(client.usage.budget).toBe("ok");
    expect(await client.sendMessage({ scope: "all", message: "Hi" })).toMatchObject({ ok: true });
    expect(client.usage.budget).toBe("near_limit");
    expect(await client.sendMessage({ scope: "all", message: "Again" })).toMatchObject({
      ok: true,
    });
    expect(client.usage.budget).toBe("ok");
  });
});
