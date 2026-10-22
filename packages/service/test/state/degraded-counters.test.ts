// Degraded mode, counters never get more permissive (docs/05 §8.5, docs/06 §4.4, D20; task 16
// criterion 3). Memory starts from the counters and revocations last seen from Convex, recovery
// raises the Convex counters to the memory values and replays revocations, and cycling the store
// (a flapping deployment) never resets a quota.
import type { CounterValue } from "@askfolio/shared";
import { counterKeys, MemoryStateStore } from "@askfolio/state";
import { admitInput, finishInput, ipHash, sessionId, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { CounterCache } from "../../src/state/counter-cache.js";
import { T0 } from "../helpers.js";
import { degradedSetup } from "./degraded-harness.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0_HOUR = T0 - (T0 % HOUR);
const T0_DAY = T0 - (T0 % DAY);

/** Admits one turn and finishes it at once (not saved); the admission's code, or `ok`. */
async function turn(
  holder: ReturnType<typeof degradedSetup>["state"]["holder"],
  options: Parameters<typeof admitInput>[0],
  finish: Partial<Parameters<typeof finishInput>[0]> = {},
): Promise<string> {
  const { admission, turn: lease } = await holder.admitTurn(admitInput(options));
  if (!admission.ok) return admission.code;
  await lease?.finish(finishInput({ now: options.now, session: options.session, ...finish }));
  return "ok";
}

describe("memory starts from the last counters seen (criterion 3)", () => {
  it("a session one message under its quota before the switch is refused after one more", async () => {
    const { net, state, health } = degradedSetup();
    const limits = { sessionMaxMessages: 3 };
    expect(await turn(state.holder, { now: T0, limits })).toBe("ok");
    expect(await turn(state.holder, { now: T0 + 1, limits })).toBe("ok");
    net.down();
    expect(await turn(state.holder, { now: T0 + 2, limits })).toBe("ok");
    expect(state.holder.degraded).toBe(true);
    expect(await turn(state.holder, { now: T0 + 3, limits })).toBe("rate_limited");
    expect(await health()).toMatchObject({ state: "degraded" });
  });

  it("the hourly session quota and the per-IP quotas carry over too", async () => {
    const { net, state } = degradedSetup();
    const limits = { rateSessionPerHour: 100, rateIpPerHour: 2 };
    expect(await turn(state.holder, { now: T0, session: 1, ip: 7, limits })).toBe("ok");
    net.down("http503");
    expect(await turn(state.holder, { now: T0 + 1, session: 2, ip: 7, limits })).toBe("ok");
    expect(await turn(state.holder, { now: T0 + 2, session: 3, ip: 7, limits })).toBe(
      "rate_limited",
    );
    expect(await turn(state.holder, { now: T0 + 3, session: 4, ip: 8, limits })).toBe("ok");
  });

  it("the daily salt is kept across the switch, so per-IP counters keep their keys", async () => {
    const { net, state, postSession } = degradedSetup({
      ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR: "2",
    });
    const before = await state.ipHasher.hash("203.0.113.7");
    expect((await postSession()).status).toBe(201);
    net.down();
    expect((await postSession()).status).toBe(201);
    expect(state.holder.degraded).toBe(true);
    expect(await state.ipHasher.hash("203.0.113.7")).toBe(before);
    const refused = await postSession();
    expect(refused.status).toBe(429);
    expect((await postSession("198.51.100.1")).status).toBe(201);
  });

  it("a revocation seen from Convex (off-topic past the limit) is refused in memory", async () => {
    const { net, state } = degradedSetup();
    expect(
      await turn(
        state.holder,
        { now: T0 },
        { offTopic: true, maxOffTopicPerSession: 1, questionLog: { answer_chars: 10 } },
      ),
    ).toBe("ok");
    expect((await net.tables()).sessions[0]?.revoked).toBe(true);
    net.down();
    expect(await turn(state.holder, { now: T0 + 1 })).toBe("unauthorized");
    expect(state.holder.degraded).toBe(true);
  });

  it("an unauthorized refusal of an unexpired token is cached as a revocation", async () => {
    const { net, state } = degradedSetup();
    await turn(state.holder, { now: T0 }, { offTopic: true, maxOffTopicPerSession: 1 });
    // A fresh process would learn the revocation from this refusal alone.
    expect(await turn(state.holder, { now: T0 + 1 })).toBe("unauthorized");
    expect(state.holder.counterCache.isRevoked(sessionId(1))).toBe(true);
    net.down();
    expect(await turn(state.holder, { now: T0 + 2 })).toBe("unauthorized");
  });

  it("a Convex admission that completes after the switch raises the memory counters", async () => {
    const { net, state } = degradedSetup();
    const limits = { sessionMaxMessages: 2 };
    expect(await turn(state.holder, { now: T0, limits })).toBe("ok");
    const release = net.hold("admitTurn");
    const late = state.holder.admitTurn(admitInput({ now: T0 + 1, limits }));
    net.failNext("ping", "connection");
    await state.holder.ping();
    expect(state.holder.degraded).toBe(true);
    release();
    const { admission, turn: lease } = await late;
    expect(admission.ok).toBe(true);
    expect(lease?.kind).toBe("convex");
    net.down();
    // Memory was seeded with 1; the late Convex admission raised it to 2: the quota holds.
    expect(await turn(state.holder, { now: T0 + 2, limits })).toBe("rate_limited");
    await lease?.finish(finishInput({ now: T0 + 3 }));
  });

  it("a process that starts degraded counts from zero (the degraded budget bounds it)", async () => {
    const { net, state } = degradedSetup();
    net.down();
    await state.holder.budgetState("2026-10-22");
    expect(state.holder.degraded).toBe(true);
    expect(state.holder.counterCache.seed(T0).counters).toEqual([]);
    expect(state.holder.degradedAllowanceFor("2026-10-22")).toBe(0.5);
  });
});

describe("recovery raises Convex to the memory values (criterion 3)", () => {
  it("raises the session and IP counters and replays memory revocations", async () => {
    const { net, state } = degradedSetup();
    const limits = { sessionMaxMessages: 3 };
    expect(await turn(state.holder, { now: T0, limits })).toBe("ok");
    net.down();
    expect(await turn(state.holder, { now: T0 + 1, limits })).toBe("ok");
    expect(await turn(state.holder, { now: T0 + 2, limits })).toBe("ok");
    // Session 2 is revoked in memory by its off-topic answer.
    expect(
      await turn(
        state.holder,
        { now: T0 + 3, session: 2 },
        { offTopic: true, maxOffTopicPerSession: 1 },
      ),
    ).toBe("ok");
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    const counters = (await net.tables()).rate_counters;
    const count = (key: string, window: string, windowStart: number) =>
      counters.find((c) => c.key === key && c.window === window && c.window_start === windowStart)
        ?.count;
    expect(count(counterKeys.sessionMessages(sessionId(1)), "life", 0)).toBe(3);
    expect(count(counterKeys.sessionMessages(sessionId(1)), "hour", T0_HOUR)).toBe(3);
    expect(count(counterKeys.ipMessages(ipHash(1)), "hour", T0_HOUR)).toBe(4);
    expect(count(counterKeys.ipMessages(ipHash(1)), "day", T0_DAY)).toBe(4);
    const sessions = (await net.tables()).sessions;
    expect(sessions.find((s) => s.session_id === sessionId(2))?.revoked).toBe(true);
    expect(await turn(state.holder, { now: T0 + 4, limits })).toBe("rate_limited");
    expect(await turn(state.holder, { now: T0 + 5, session: 2 })).toBe("unauthorized");
    expect(state.holder.kind).toBe("convex");
  });

  it("a flapping store never resets a quota: every cycle counts", async () => {
    const { net, state } = degradedSetup();
    const limits = { sessionMaxMessages: 6 };
    let now = T0;
    const results: string[] = [];
    for (let cycle = 0; cycle < 4; cycle += 1) {
      results.push(await turn(state.holder, { now: now++, limits }));
      net.down(cycle % 2 === 0 ? "timeout" : "unauthorized");
      results.push(await turn(state.holder, { now: now++, limits }));
      net.up();
      expect(await state.holder.probe()).toBe("recovered");
    }
    expect(results).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "rate_limited", "rate_limited"]);
    const life = (await net.tables()).rate_counters.find(
      (c) => c.key === counterKeys.sessionMessages(sessionId(1)) && c.window === "life",
    );
    expect(life?.count).toBe(6);
  });

  it("a stale outage of a call sent before the recovery is retried on Convex, without switching", async () => {
    const { net, state, log } = degradedSetup();
    const limits = { sessionMaxMessages: 3 };
    const { turn: lease } = await state.holder.admitTurn(admitInput({ now: T0, limits }));
    const release = net.hold("finishTurn");
    net.failNext("finishTurn", "connection");
    const finishing = lease?.finish(finishInput({ now: T0, spend: [spendRow(T0, 0.25)] }));
    net.down();
    await state.holder.ping();
    expect(await turn(state.holder, { now: T0 + 1, limits })).toBe("ok");
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    // The finish sent before the recovery fails as an outage that is already over.
    release();
    await finishing;
    expect(state.holder.degraded).toBe(false);
    expect(log.events("state_degraded")).toHaveLength(1);
    expect(log.events("state_stale_outage_retried")).toMatchObject([{ operation: "finishTurn" }]);
    expect((await net.tables()).spend_ledger.map((row) => row.cost_usd)).toEqual([0.25]);
    expect(await turn(state.holder, { now: T0 + 2, limits })).toBe("ok");
    expect(await turn(state.holder, { now: T0 + 3, limits })).toBe("rate_limited");
  });

  it("a stale outage whose retry fails again switches, seeded with the merged counters", async () => {
    const { net, state } = degradedSetup();
    const limits = { sessionMaxMessages: 3 };
    const { turn: lease } = await state.holder.admitTurn(admitInput({ now: T0, limits }));
    const release = net.hold("finishTurn");
    net.failNext("finishTurn", "connection");
    net.failNext("finishTurn", "timeout");
    const finishing = lease?.finish(finishInput({ now: T0, spend: [] }));
    net.down();
    await state.holder.ping();
    expect(await turn(state.holder, { now: T0 + 1, limits })).toBe("ok");
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    release();
    await finishing;
    expect(state.holder.degraded).toBe(true);
    net.down();
    expect(await turn(state.holder, { now: T0 + 2, limits })).toBe("ok");
    expect(await turn(state.holder, { now: T0 + 3, limits })).toBe("rate_limited");
  });

  it("a bad cache entry never stops the switch: it is dropped, counted in the log, the rest kept", async () => {
    const { net, state, log } = degradedSetup();
    const limits = { sessionMaxMessages: 1 };
    expect(await turn(state.holder, { now: T0, limits })).toBe("ok");
    state.holder.counterCache.observeCounters(
      [{ key: "ip:not-a-hash:msg", window: "hour", windowStart: T0 - (T0 % HOUR), count: 3 }],
      T0,
    );
    state.holder.counterCache.observeRevocation("not a session id", T0);
    net.down();
    expect(await turn(state.holder, { now: T0 + 1, limits })).toBe("rate_limited");
    expect(state.holder.degraded).toBe(true);
    expect(log.events("state_seed_entries_dropped")).toMatchObject([{ level: "warn", dropped: 2 }]);
    expect(log.text()).not.toContain("not-a-hash");
  });
});

describe("the counter cache", () => {
  const msg = counterKeys.sessionMessages(sessionId(1));
  const ip = counterKeys.ipMessages(ipHash(1));
  const counter = (
    key: string,
    window: CounterValue["window"],
    windowStart: number,
    count: number,
  ) => ({ key, window, windowStart, count }) satisfies CounterValue;

  it("keeps the highest value of each counter", () => {
    const cache = new CounterCache();
    cache.observeCounters([counter(ip, "hour", T0_HOUR, 5)], T0);
    cache.observeCounters([counter(ip, "hour", T0_HOUR, 3)], T0);
    cache.merge({ counters: [counter(ip, "hour", T0_HOUR, 4)], revokedSessions: [] }, T0);
    expect(cache.countOf(ip, "hour", T0_HOUR)).toBe(5);
  });

  it("prunes hour and day counters when their window ends", () => {
    const cache = new CounterCache();
    cache.observeCounters([counter(ip, "hour", T0_HOUR, 1), counter(ip, "day", T0_DAY, 1)], T0);
    expect(cache.seed(T0_HOUR + HOUR - 1).counters).toHaveLength(2);
    expect(cache.seed(T0_HOUR + HOUR).counters).toEqual([counter(ip, "day", T0_DAY, 1)]);
    expect(cache.seed(T0_DAY + DAY).counters).toEqual([]);
    expect(cache.size()).toBe(0);
  });

  it("prunes life counters and revocations when their session expires", () => {
    const cache = new CounterCache();
    const expiresAt = T0 + 2 * HOUR;
    cache.observeCounters([counter(msg, "life", 0, 4)], T0, { sessionId: sessionId(1), expiresAt });
    cache.observeRevocation(sessionId(1), T0);
    expect(cache.seed(expiresAt - 1)).toMatchObject({
      counters: [counter(msg, "life", 0, 4)],
      revokedSessions: [sessionId(1)],
    });
    expect(cache.seed(expiresAt)).toMatchObject({ counters: [], revokedSessions: [] });
  });

  it("bounds a session of unknown expiry by the longest session TTL", () => {
    const cache = new CounterCache();
    cache.observeRevocation(sessionId(2), T0);
    expect(cache.seed(T0 + DAY - 1).revokedSessions).toEqual([sessionId(2)]);
    expect(cache.seed(T0 + DAY).revokedSessions).toEqual([]);
  });

  it("counts off-topic answers and revokes at the limit, as the store does", () => {
    const cache = new CounterCache();
    cache.observeOffTopic(sessionId(1), T0, 2);
    expect(cache.isRevoked(sessionId(1))).toBe(false);
    expect(cache.observeOffTopic(sessionId(1), T0, 2).count).toBe(2);
    expect(cache.isRevoked(sessionId(1))).toBe(true);
  });

  it("seeds a MemoryStateStore that refuses exactly where Convex would", async () => {
    const cache = new CounterCache();
    cache.observeCounters([counter(msg, "life", 0, 2)], T0, {
      sessionId: sessionId(1),
      expiresAt: T0 + 2 * HOUR,
    });
    const memory = new MemoryStateStore({ seed: cache.seed(T0) });
    const refused = await memory.admitTurn(
      admitInput({ now: T0, limits: { sessionMaxMessages: 2 } }),
    );
    expect(refused).toMatchObject({ ok: false, code: "rate_limited" });
    const admitted = await memory.admitTurn(
      admitInput({ now: T0, limits: { sessionMaxMessages: 3 } }),
    );
    expect(admitted.ok).toBe(true);
  });
});
