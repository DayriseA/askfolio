// The session as a client module (task 44): it takes a token source and an optional fetcher,
// keeps `expiresAt`, and gives the headless client `snapshot`, `restore` and `onChange` to persist
// it. The response guard is the widget's: an unreadable expiry still gives a usable session, only
// one that is not persisted. The widget's own session behaviour is covered by session.test.ts.
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_LIMITS, Session, type SessionSnapshot } from "../src/session.js";
import type { TokenFailure } from "../src/turnstile.js";
import {
  errorResponse,
  jsonResponse,
  SERVICE_URL,
  SESSION_OK,
  SESSION_TOKEN,
  TEST_SITE_KEY,
  TEST_TURNSTILE_TOKEN,
} from "./helpers.js";

function tokens(outcome: string | TokenFailure = TEST_TURNSTILE_TOKEN) {
  return { token: vi.fn(async () => outcome), remove: vi.fn() };
}

function fetcherFor(response: () => Response) {
  return vi.fn((_url: unknown, _init?: RequestInit) => Promise.resolve(response()));
}

const SAVED: SessionSnapshot = {
  token: "af1.saved",
  expiresAt: "2026-11-16T23:00:00Z",
  limits: { ...SESSION_OK.limits, maxMessageChars: 1000 },
};

describe("Session", () => {
  test("create: the token source and the fetcher are used; snapshot and onChange", async () => {
    const source = tokens();
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    const signal = new AbortController().signal;
    const session = new Session(SERVICE_URL, signal, source, fetcher);
    const changes: (SessionSnapshot | null)[] = [];
    session.onChange = (snapshot) => changes.push(snapshot);
    expect(session.expiresAt).toBeNull();
    expect(session.snapshot()).toBeNull();

    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({ ok: true });
    expect(source.token).toHaveBeenCalledWith(TEST_SITE_KEY, signal);
    expect(source.remove).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${SERVICE_URL}/v1/sessions`);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ turnstileToken: TEST_TURNSTILE_TOKEN }),
    );
    const expected = {
      token: SESSION_TOKEN,
      expiresAt: SESSION_OK.expiresAt,
      limits: SESSION_OK.limits,
    };
    expect(session.expiresAt).toBe(SESSION_OK.expiresAt);
    expect(session.snapshot()).toEqual(expected);
    expect(changes).toEqual([expected]);

    session.discard();
    expect(session.ready).toBe(false);
    expect(session.snapshot()).toBeNull();
    expect(changes).toEqual([expected, null]);
  });

  test("an unreadable expiry: a usable session that is not persisted", async () => {
    const fetcher = fetcherFor(() => jsonResponse(201, { ...SESSION_OK, expiresAt: "soon" }));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    const changes: (SessionSnapshot | null)[] = [];
    session.onChange = (snapshot) => changes.push(snapshot);
    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({ ok: true });
    expect(session.bearer()).toBe(SESSION_TOKEN);
    expect(session.expiresAt).toBeNull();
    expect(session.snapshot()).toBeNull();
    expect(changes).toEqual([null]);
  });

  test("restore: ready with the saved token, expiry and limits, without a request", () => {
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    const onChange = vi.fn();
    session.onChange = onChange;
    session.restore(SAVED);
    expect(session.ready).toBe(true);
    expect(session.bearer()).toBe("af1.saved");
    expect(session.expiresAt).toBe(SAVED.expiresAt);
    expect(session.limits).toEqual(SAVED.limits);
    expect(Object.isFrozen(session.limits)).toBe(true);
    expect(session.snapshot()).toEqual(SAVED);
    expect(fetcher).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("destroy drops the session and removes the challenge, without onChange", () => {
    const source = tokens();
    const session = new Session(SERVICE_URL, new AbortController().signal, source);
    const onChange = vi.fn();
    session.onChange = onChange;
    session.restore(SAVED);
    session.destroy();
    expect(session.ready).toBe(false);
    expect(session.snapshot()).toBeNull();
    expect(source.remove).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a Turnstile failure keeps its reason and sends nothing", async () => {
    const fetcher = fetcherFor(() => jsonResponse(201, SESSION_OK));
    for (const reason of ["script", "challenge", "container"] as const) {
      const session = new Session(
        SERVICE_URL,
        new AbortController().signal,
        tokens({ reason }),
        fetcher,
      );
      expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({
        ok: false,
        failure: { kind: "turnstile", reason },
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("a refused token is an http failure; the limits stay the defaults", async () => {
    const fetcher = fetcherFor(() => errorResponse(403, "turnstile_failed"));
    const session = new Session(SERVICE_URL, new AbortController().signal, tokens(), fetcher);
    expect(await session.create(TEST_SITE_KEY, () => undefined)).toEqual({
      ok: false,
      failure: { kind: "http", status: 403, code: "turnstile_failed", retryAfter: null },
    });
    expect(session.limits).toBe(DEFAULT_LIMITS);
  });
});
