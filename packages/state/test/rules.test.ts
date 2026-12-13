// The pure rules of src/rules/, on their own, and the boundaries that let them run inside Convex.
import { readdirSync, readFileSync } from "node:fs";
import {
  type AdmitTurnInput,
  CONCURRENCY_RETRY_AFTER_SECONDS,
  CONVERSATION_IDLE_RETENTION_MS,
  COUNTER_KEY_PATTERN,
  nextUtcMidnight,
  RATE_COUNTER_RETENTION_MS,
  RESERVATION_RETRY_AFTER_SECONDS,
  SESSION_RETENTION_AFTER_EXPIRY_MS,
  SPEND_LEDGER_RETENTION_DAYS,
  spendMicroUsd,
  TURN_RESERVATION_USD,
} from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  addSpend,
  budgetStateCloses,
  budgetStateOf,
  budgetStateRefuses,
  conversationExpired,
  counterExpired,
  counterIdentity,
  counterKeys,
  type DailySpendDoc,
  dailySpendExpired,
  dayStart,
  decideSessionCreation,
  decideTurnAdmission,
  hourStart,
  isPlaceholderSession,
  ledgerExpired,
  messageSeqs,
  offTopicRevokes,
  PLACEHOLDER_SESSION_TTL_MS,
  placeholderSession,
  questionLogExpired,
  raisedCount,
  retentionCutoffs,
  retryAfterSeconds,
  type SessionDoc,
  saltExpired,
  sessionExpiryOf,
  sessionFieldOfCounter,
  sessionIdOfKey,
  sessionKeyPrefix,
  sessionPurged,
  turnQuotas,
  wellFormed,
  windowEndOf,
  windowStartOf,
} from "../src/rules/index.js";
import {
  admitInput,
  createSessionInput,
  DAY,
  HOUR,
  ipHash,
  SECOND,
  sessionId,
  T0,
  T0_DAY,
  T0_HOUR,
} from "./conformance/harness.js";

const zero = () => 0;

describe("windows", () => {
  test("UTC hour and day starts, ends and the next midnight", () => {
    expect(hourStart(T0)).toBe(T0_HOUR);
    expect(dayStart(T0)).toBe(T0_DAY);
    expect(hourStart(T0_HOUR)).toBe(T0_HOUR);
    expect(windowStartOf("hour", T0)).toBe(T0_HOUR);
    expect(windowStartOf("day", T0)).toBe(T0_DAY);
    expect(windowStartOf("life", T0)).toBe(0);
    expect(windowEndOf("hour", T0)).toBe(T0_HOUR + HOUR);
    expect(windowEndOf("day", T0)).toBe(T0_DAY + DAY);
    expect(windowEndOf("life", T0)).toBeNull();
    expect(nextUtcMidnight(T0)).toBe(Date.UTC(2026, 9, 21));
    expect(nextUtcMidnight(T0_DAY)).toBe(T0_DAY + DAY);
  });

  test("Retry-After rounds up to whole seconds, at least 1", () => {
    expect(retryAfterSeconds(T0 + 1, T0)).toBe(1);
    expect(retryAfterSeconds(T0 + 1000, T0)).toBe(1);
    expect(retryAfterSeconds(T0 + 1001, T0)).toBe(2);
    expect(retryAfterSeconds(T0, T0)).toBe(1);
    expect(retryAfterSeconds(T0 - 5000, T0)).toBe(1);
  });
});

describe("counter keys", () => {
  test("every key has the documented form and matches the shared pattern", () => {
    const id = sessionId(1);
    const hash = ipHash(1);
    expect(counterKeys.sessionMessages(id)).toBe(`session:${id}:msg`);
    expect(counterKeys.sessionJobOffers(id)).toBe(`session:${id}:job`);
    expect(counterKeys.sessionOffTopic(id)).toBe(`session:${id}:off_topic`);
    expect(counterKeys.ipMessages(hash)).toBe(`ip:${hash}:msg`);
    expect(counterKeys.ipSessions(hash)).toBe(`ip:${hash}:sessions`);
    expect(counterKeys.ipJobOffers(hash)).toBe(`ip:${hash}:job`);
    for (const key of [
      counterKeys.sessionMessages(id),
      counterKeys.sessionJobOffers(id),
      counterKeys.sessionOffTopic(id),
      counterKeys.ipMessages(hash),
      counterKeys.ipSessions(hash),
      counterKeys.ipJobOffers(hash),
    ]) {
      expect(key).toMatch(COUNTER_KEY_PATTERN);
    }
  });

  test("session prefixes, identities and the mirrored session fields", () => {
    const id = sessionId(1);
    expect(counterKeys.sessionOffTopic(id).startsWith(sessionKeyPrefix(id))).toBe(true);
    expect(counterKeys.ipMessages(ipHash(1)).startsWith(sessionKeyPrefix(id))).toBe(false);
    expect(counterIdentity("k", "hour", 5)).not.toBe(counterIdentity("k", "day", 5));
    expect(sessionIdOfKey(counterKeys.sessionJobOffers(id))).toBe(id);
    expect(sessionIdOfKey(counterKeys.ipJobOffers(ipHash(1)))).toBeNull();
    expect(sessionFieldOfCounter(counterKeys.sessionMessages(id), "life")).toEqual({
      sessionId: id,
      field: "messages",
    });
    expect(sessionFieldOfCounter(counterKeys.sessionJobOffers(id), "life")).toEqual({
      sessionId: id,
      field: "job_offers",
    });
    expect(sessionFieldOfCounter(counterKeys.sessionMessages(id), "hour")).toBeNull();
    expect(sessionFieldOfCounter(counterKeys.sessionOffTopic(id), "life")).toBeNull();
  });
});

describe("budget", () => {
  /** The `BudgetState` of a `daily_spend` row of the day (none yet: nothing spent). */
  const stateOf = (row: DailySpendDoc | null) => budgetStateOf("2026-10-20", row);

  test("refuses at total + reserved >= budget, and once tripped", () => {
    const row = { day: "2026-10-20", total_usd: 1.5, exhausted_at: null };
    expect(budgetStateRefuses(stateOf(row), 2, 0.25)).toBe(false);
    expect(budgetStateRefuses(stateOf(row), 2, 0.5)).toBe(true);
    expect(budgetStateRefuses(stateOf(null), 0, 0)).toBe(true);
    expect(budgetStateRefuses(stateOf(null), 2, 0)).toBe(false);
    expect(budgetStateRefuses(stateOf({ ...row, total_usd: 0, exhausted_at: T0 }), 2, 0)).toBe(
      true,
    );
    // The same rule on a BudgetState built directly (the service's health mirror).
    const day = "2026-10-22";
    expect(budgetStateRefuses({ day, totalUsd: 1.75, exhausted: false }, 2, 0.25)).toBe(true);
    expect(budgetStateRefuses({ day, totalUsd: 1.7, exhausted: false }, 2, 0)).toBe(false);
    expect(budgetStateRefuses({ day, totalUsd: 0, exhausted: true }, 2, 0)).toBe(true);
    expect(budgetStateRefuses({ day, totalUsd: 0, exhausted: false }, 0, 0)).toBe(true);
  });

  test("closes once one more turn cannot be admitted, or once tripped", () => {
    const R = TURN_RESERVATION_USD;
    expect(R).toBe(0.05);
    const row = { day: "2026-10-20", total_usd: 1.5, exhausted_at: null };
    expect(budgetStateCloses(stateOf(row), 2)).toBe(false);
    expect(budgetStateRefuses(stateOf(row), 2, 0.5)).toBe(true);
    expect(budgetStateCloses(stateOf({ ...row, total_usd: 1.94 }), 2)).toBe(false);
    // Exact boundary: 1.95 + 0.05 is exactly 2 in floating point, so the day closes.
    expect(1.95 + R).toBe(2);
    expect(budgetStateCloses(stateOf({ ...row, total_usd: 1.95 }), 2)).toBe(true);
    expect(budgetStateCloses(stateOf({ ...row, total_usd: 1.96 }), 2)).toBe(true);
    expect(budgetStateCloses(stateOf({ ...row, total_usd: 2 }), 2)).toBe(true);
    expect(budgetStateCloses(stateOf({ ...row, total_usd: 2.5 }), 2)).toBe(true);
    expect(budgetStateCloses(stateOf({ ...row, exhausted_at: T0 }), 2)).toBe(true);
    expect(budgetStateCloses(stateOf(null), 0)).toBe(true);
    // A budget at or below one reservation can never admit a turn: closed with nothing spent.
    expect(budgetStateCloses(stateOf(null), R)).toBe(true);
    expect(budgetStateCloses(stateOf(null), 0.0001)).toBe(true);
    expect(budgetStateCloses(stateOf(null), 0.06)).toBe(false);
    expect(budgetStateCloses(stateOf(null), 2)).toBe(false);
    const day = "2026-10-22";
    expect(budgetStateCloses({ day, totalUsd: 1.75, exhausted: false }, 2)).toBe(false);
    expect(budgetStateCloses({ day, totalUsd: 1.95, exhausted: false }, 2)).toBe(true);
    expect(budgetStateCloses({ day, totalUsd: 0, exhausted: true }, 2)).toBe(true);
  });

  test("budget state and spend accumulation", () => {
    expect(budgetStateOf("2026-10-20", null)).toEqual({
      day: "2026-10-20",
      totalUsd: 0,
      exhausted: false,
    });
    const row = addSpend("2026-10-20", addSpend("2026-10-20", null, 0.25), 0.5);
    expect(row).toEqual({ day: "2026-10-20", total_usd: 0.75, exhausted_at: null });
    expect(budgetStateOf("2026-10-20", { ...row, exhausted_at: T0 }).exhausted).toBe(true);
    expect(addSpend("2026-10-20", { ...row, exhausted_at: T0 }, 1).exhausted_at).toBe(T0);
  });
});

describe("admission", () => {
  const record = (overrides: Partial<SessionDoc> = {}): SessionDoc => ({
    session_id: sessionId(1),
    created_at: T0 - HOUR,
    expires_at: T0 + HOUR,
    ip_hash: ipHash(1),
    revoked: false,
    messages: 0,
    job_offers: 0,
    ...overrides,
  });
  const empty = { session: null, conversation: null, spend: null };
  /** The visitor's spend counter a decision returns, at `count` micro-dollars. */
  const visitorSpend = (count: number) => ({
    key: `ip:${ipHash(1)}:spend`,
    window: "day",
    windowStart: T0_DAY,
    count,
  });

  test("chat quotas: session life and hour, then IP hour and day", () => {
    const input = admitInput({ now: T0 });
    expect(turnQuotas(input, T0 + HOUR).map(({ key, window }) => `${key}/${window}`)).toEqual([
      `session:${sessionId(1)}:msg/life`,
      `session:${sessionId(1)}:msg/hour`,
      `ip:${ipHash(1)}:msg/hour`,
      `ip:${ipHash(1)}:msg/day`,
    ]);
    expect(turnQuotas(input, T0 + HOUR)[0]?.resetAt).toBe(T0 + HOUR);
  });

  test("job-offer quotas use their own keys", () => {
    const input = admitInput({ now: T0, kind: "job_offer" });
    expect(turnQuotas(input, T0 + HOUR).map(({ key, window }) => `${key}/${window}`)).toEqual([
      `session:${sessionId(1)}:job/life`,
      `ip:${ipHash(1)}:job/day`,
    ]);
  });

  test("a new session record takes the token's times and the request's IP hash", () => {
    const input = admitInput({ now: T0, createdAt: T0 - 5, expiresAt: T0 + 5, ip: 4 });
    const decision = decideTurnAdmission(input, empty, zero);
    expect(decision.ok && decision.writeSession).toEqual({
      session_id: sessionId(1),
      created_at: T0 - 5,
      expires_at: T0 + 5,
      ip_hash: ipHash(4),
      revoked: false,
      messages: 0,
      job_offers: 0,
    });
    const existing = decideTurnAdmission(input, { ...empty, session: record() }, zero);
    expect(existing.ok && existing.writeSession).toBeNull();
  });

  test("a placeholder record is completed from the token and the request, keeping its counts", () => {
    const input = admitInput({ now: T0, createdAt: T0 - 5, expiresAt: T0 + HOUR, ip: 4 });
    const placeholder = { ...placeholderSession(sessionId(1), T0 - 10), messages: 2 };
    const decision = decideTurnAdmission(input, { ...empty, session: placeholder }, zero);
    expect(decision.ok && decision.writeSession).toEqual({
      session_id: sessionId(1),
      created_at: T0 - 5,
      expires_at: T0 + HOUR,
      ip_hash: ipHash(4),
      revoked: false,
      messages: 2,
      job_offers: 0,
    });
    expect(sessionExpiryOf(input, placeholder)).toBe(T0 + HOUR);
    expect(sessionExpiryOf(input, record({ expires_at: T0 + 5 }))).toBe(T0 + 5);
    expect(isPlaceholderSession(placeholder)).toBe(true);
    expect(isPlaceholderSession(record())).toBe(false);
  });

  test("the record's expiry wins over the token's", () => {
    const input = admitInput({ now: T0, expiresAt: T0 + HOUR });
    const expired = decideTurnAdmission(
      input,
      { ...empty, session: record({ expires_at: T0 }) },
      zero,
    );
    expect(expired).toMatchObject({ ok: false, code: "unauthorized" });
  });

  test("Retry-After is the latest reset among the reached quotas", () => {
    const input = admitInput({
      now: T0,
      expiresAt: T0 + 5 * HOUR,
      limits: { rateSessionPerHour: 1, rateIpPerDay: 1 },
    });
    const decision = decideTurnAdmission(input, empty, () => 1);
    expect(decision).toEqual({
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: (T0_DAY + DAY - T0) / SECOND,
      tripsKillSwitch: false,
      visitorSpend: visitorSpend(1),
    });
  });

  test("the budget refusal trips the kill switch once", () => {
    const input: AdmitTurnInput = admitInput({ now: T0, budgetUsd: 1 });
    const spend = { day: "2026-10-20", total_usd: 1, exhausted_at: null };
    expect(decideTurnAdmission(input, { ...empty, spend }, zero)).toMatchObject({
      code: "budget_exhausted",
      tripsKillSwitch: true,
    });
    expect(
      decideTurnAdmission(input, { ...empty, spend: { ...spend, exhausted_at: T0 - 1 } }, zero),
    ).toMatchObject({ code: "budget_exhausted", tripsKillSwitch: false });
  });

  test("other turns in flight refuse with a temporary rate_limited, without the kill switch", () => {
    // Recorded spend 1.5: one more turn fits (1.55 < 2). Ten turns reserve 0.5: the sum reaches 2.
    const spend = { day: "2026-10-20", total_usd: 1.5, exhausted_at: null };
    const temporary = {
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
      tripsKillSwitch: false,
      visitorSpend: visitorSpend(0),
    };
    const input = (reservedUsd: number) => admitInput({ now: T0, budgetUsd: 2, reservedUsd });
    expect(decideTurnAdmission(input(0.5), { ...empty, spend }, zero)).toEqual(temporary);
    expect(decideTurnAdmission(input(0.75), { ...empty, spend }, zero)).toEqual(temporary);
    const job = admitInput({ now: T0, kind: "job_offer", budgetUsd: 2, reservedUsd: 0.5 });
    expect(decideTurnAdmission(job, { ...empty, spend }, zero)).toEqual(temporary);
    // A session creation counts one turn of its own on top of the turns in flight: 1.5 + 0.45
    // (nine turns) + 0.05 reaches 2.
    const creation = createSessionInput({ now: T0, budgetUsd: 2, reservedUsd: 0.45 });
    expect(decideSessionCreation(creation, zero, spend)).toEqual(temporary);
    // Once the turns in flight finished (less reserved) with a real cost that leaves budget.
    const after = { ...spend, total_usd: 1.8 };
    expect(decideTurnAdmission(input(0.05), { ...empty, spend: after }, zero).ok).toBe(true);
    const session = createSessionInput({ now: T0, budgetUsd: 2, reservedUsd: 0 });
    expect(decideSessionCreation(session, zero, after).ok).toBe(true);
    // The value: the concurrency caps', since a turn finishing clears both (docs/03 §10).
    expect(RESERVATION_RETRY_AFTER_SECONDS).toBe(CONCURRENCY_RETRY_AFTER_SECONDS);
    expect(RESERVATION_RETRY_AFTER_SECONDS).toBe(5);
  });

  test("no room for one more turn closes the day, other turns in flight or not", () => {
    const midnight = { retryAfterSeconds: (T0_DAY + DAY - T0) / SECOND };
    const closed = {
      ok: false,
      code: "budget_exhausted",
      ...midnight,
      tripsKillSwitch: true,
      visitorSpend: visitorSpend(0),
    };
    // 1.95 + 0.05 = 2 exactly, 1.96, the budget itself, above it.
    for (const total_usd of [1.95, 1.96, 2, 2.4]) {
      const spend = { day: "2026-10-20", total_usd, exhausted_at: null };
      for (const others of [0, 1, 10]) {
        const reservedUsd = TURN_RESERVATION_USD * (others + 1);
        for (const kind of ["chat", "job_offer"] as const) {
          const input = admitInput({ now: T0, kind, budgetUsd: 2, reservedUsd });
          expect(decideTurnAdmission(input, { ...empty, spend }, zero)).toEqual(closed);
        }
        const creation = createSessionInput({
          now: T0,
          budgetUsd: 2,
          reservedUsd: TURN_RESERVATION_USD * others,
        });
        expect(decideSessionCreation(creation, zero, spend)).toEqual(closed);
      }
    }
    // 1.94: one more turn fits, alone it is admitted.
    const room = { day: "2026-10-20", total_usd: 1.94, exhausted_at: null };
    const alone = admitInput({ now: T0, budgetUsd: 2, reservedUsd: TURN_RESERVATION_USD });
    expect(decideTurnAdmission(alone, { ...empty, spend: room }, zero).ok).toBe(true);
    expect(
      decideSessionCreation(createSessionInput({ now: T0, budgetUsd: 2 }), zero, room).ok,
    ).toBe(true);
  });

  test("a turn alone at total + 0.05 = budget closes the day, as decimal arithmetic says", () => {
    // Every cent from 0 to 4 USD with the budget one reservation above, written as a decimal.
    // Compared in whole micro-dollars, every such day is closed (a lone turn and a session
    // creation with nothing in flight: budget_exhausted, never rate_limited). The binary
    // comparison alone admits a lone turn where the binary sum falls a hair under the budget
    // (0.35 + 0.05 is 0.39999999999999997): exact arithmetic refuses those, a stricter refusal.
    const binaryAdmitted: string[] = [];
    for (let cents = 0; cents <= 400; cents += 1) {
      const total_usd = Number((cents / 100).toFixed(2));
      const budgetUsd = Number(((cents + 5) / 100).toFixed(2));
      const spend = { day: "2026-10-20", total_usd, exhausted_at: null };
      const turn = decideTurnAdmission(
        admitInput({ now: T0, budgetUsd, reservedUsd: TURN_RESERVATION_USD }),
        { ...empty, spend },
        zero,
      );
      const creation = decideSessionCreation(
        createSessionInput({ now: T0, budgetUsd, reservedUsd: 0 }),
        zero,
        spend,
      );
      for (const decision of [turn, creation]) {
        expect(decision).toMatchObject({ ok: false, code: "budget_exhausted" });
      }
      if (total_usd + TURN_RESERVATION_USD < budgetUsd)
        binaryAdmitted.push(`${total_usd}/${budgetUsd}`);
    }
    expect(binaryAdmitted).toContain("0.35/0.4");
    expect(binaryAdmitted).toContain("0.12/0.17");
    // One cent of room: admitted.
    const room = { day: "2026-10-20", total_usd: 0.34, exhausted_at: null };
    const alone = admitInput({ now: T0, budgetUsd: 0.4, reservedUsd: TURN_RESERVATION_USD });
    expect(decideTurnAdmission(alone, { ...empty, spend: room }, zero).ok).toBe(true);
  });

  test("spend rounds up to the micro-dollar, the budget down, then integers compare", () => {
    // A ledger total with more decimals than a micro-dollar rounds up: anything above
    // 1.949999 reaches the boundary and closes; 1.949999 itself leaves room.
    const budgetUsd = 2;
    const decide = (total_usd: number) =>
      decideTurnAdmission(
        admitInput({ now: T0, budgetUsd, reservedUsd: TURN_RESERVATION_USD }),
        { ...empty, spend: { day: "2026-10-20", total_usd, exhausted_at: null } },
        zero,
      );
    expect(decide(1.9500004)).toMatchObject({ code: "budget_exhausted" });
    expect(decide(1.9499996)).toMatchObject({ code: "budget_exhausted" });
    expect(decide(1.9499991)).toMatchObject({ code: "budget_exhausted" });
    expect(decide(1.949999).ok).toBe(true);
    // A reservation arrives as the service computes it, 0.05 × 6 = 0.30000000000000004: it is
    // exactly 300 000 micro-dollars, as six turns of 50 000, not 300 001.
    expect(0.05 * 6).not.toBe(0.3);
    expect(spendMicroUsd(0.05 * 6)).toBe(300_000);
  });

  test("amounts that are not whole micro-dollars", () => {
    const day = "2026-10-20";
    const R = TURN_RESERVATION_USD;
    const closed = { ok: false, code: "budget_exhausted", tripsKillSwitch: true };
    const turn = (budgetUsd: number, total_usd: number, turns: number) =>
      decideTurnAdmission(
        admitInput({ now: T0, budgetUsd, reservedUsd: R * turns }),
        { ...empty, spend: { day, total_usd, exhausted_at: null } },
        zero,
      );
    const creation = (budgetUsd: number, total_usd: number, others: number) =>
      decideSessionCreation(
        createSessionInput({ now: T0, budgetUsd, reservedUsd: R * others }),
        zero,
        { day, total_usd, exhausted_at: null },
      );
    // 1. A budget of 0.0501245 with 0.0001245 spent: the binary comparison refuses a lone turn
    // (the binary sum reaches the budget); a comparison in micro-dollars rounded to the nearest
    // would compute 124 + 50 000 < 50 125 and admit it. Refused, and the day is closed (health says exhausted).
    expect(0.0001245 + R >= 0.0501245).toBe(true);
    expect(turn(0.0501245, 0.0001245, 1)).toMatchObject(closed);
    expect(creation(0.0501245, 0.0001245, 0)).toMatchObject(closed);
    expect(budgetStateCloses({ day, totalUsd: 0.0001245, exhausted: false }, 0.0501245)).toBe(true);
    // The same with two reservations and a budget of 0.1001245: refused for a few seconds (one
    // turn alone fits).
    expect(0.0001245 + R * 2 >= 0.1001245).toBe(true);
    expect(turn(0.1001245, 0.0001245, 2)).toMatchObject({ ok: false, code: "rate_limited" });
    expect(creation(0.1001245, 0.0001245, 1)).toMatchObject({ ok: false, code: "rate_limited" });
    expect(turn(0.1001245, 0.0001245, 1).ok).toBe(true);
    // A budget too large for micro-dollar integers: the binary comparison alone.
    expect(100000000000.00017 + R >= 100000000000.05017).toBe(true);
    expect(turn(100000000000.05017, 100000000000.00017, 1)).toMatchObject(closed);
    expect(creation(100000000000.05017, 100000000000.00017, 0)).toMatchObject(closed);
    expect(
      budgetStateCloses(
        { day, totalUsd: 100000000000.00017, exhausted: false },
        100000000000.05017,
      ),
    ).toBe(true);
  });

  test("beyond whole cents: what the binary comparison refuses is refused, on every path alike (rule 12)", () => {
    // Budgets and totals with up to seven decimals, a budget too large for micro-dollar integers,
    // 0 to 8 other turns in flight, the tripped flag, a chat turn and a session creation.
    // The reference is the binary comparison: a turn refused when the binary sum
    // total + R × (others + 1) reaches the budget, a session creation when total + R × others does
    // (it counted no turn of its own), or once tripped.
    const R = TURN_RESERVATION_USD;
    const budgets = [
      0, 0.04, 0.05, 0.0501245, 0.06, 0.07, 0.1001245, 0.2000006, 0.33, 0.4, 0.5, 2,
      100000000000.05017,
    ];
    const steps = [-0.01, -0.000001, -0.0000005, -0.0000001, 0, 0.0000001, 0.0000005, 0.000001];
    let binaryRefused = 0;
    let differences = 0;
    for (const budgetUsd of budgets) {
      for (let others = 0; others <= 8; others += 1) {
        const totals = new Set<number>([0, 0.0001245, 0.0500004, budgetUsd]);
        for (const turns of [others, others + 1, 1]) {
          for (const step of steps) {
            const total = budgetUsd - R * turns + step;
            if (total >= 0) totals.add(budgetUsd > 1e9 ? total : Number(total.toFixed(7)));
          }
        }
        for (const total_usd of totals) {
          for (const exhausted_at of [null, T0 - 1]) {
            const spend = { day: "2026-10-20", total_usd, exhausted_at };
            const tripped = exhausted_at !== null;
            const reservedUsd = R * (others + 1);
            const binaryRefusesTurn = tripped || total_usd + reservedUsd >= budgetUsd;
            const binaryRefusesCreation = tripped || total_usd + R * others >= budgetUsd;
            const turn = decideTurnAdmission(
              admitInput({ now: T0, budgetUsd, reservedUsd }),
              { ...empty, spend },
              zero,
            );
            const creation = decideSessionCreation(
              createSessionInput({ now: T0, budgetUsd, reservedUsd: R * others }),
              zero,
              spend,
            );
            const where = `budget ${budgetUsd}, spent ${total_usd}, ${others} other(s)`;
            // Rule 12: every difference from the binary comparison is a refusal.
            if (binaryRefusesTurn) {
              binaryRefused += 1;
              expect(turn.ok, where).toBe(false);
            } else if (!turn.ok) differences += 1;
            if (binaryRefusesCreation) expect(creation.ok, where).toBe(false);
            // Path independence: a session is admitted exactly when its first turn would be, with
            // the same answer; the refusal closes the day exactly when the closing check says so,
            // so a lone turn is never refused for a few seconds by its own reservation.
            expect(creation, where).toEqual(turn.ok ? expect.objectContaining({ ok: true }) : turn);
            const state = budgetStateOf(spend.day, spend);
            const closes = budgetStateCloses(state, budgetUsd);
            expect(budgetStateRefuses(state, budgetUsd, reservedUsd), where).toBe(!turn.ok);
            if (!turn.ok) {
              expect(turn.code, where).toBe(closes ? "budget_exhausted" : "rate_limited");
              expect(turn.tripsKillSwitch, where).toBe(closes && !tripped);
              if (others === 0) expect(turn.code, where).toBe("budget_exhausted");
            } else expect(closes, where).toBe(false);
          }
        }
      }
    }
    expect(binaryRefused).toBeGreaterThan(0);
    expect(differences).toBeGreaterThan(0);
  });

  test("a session creation is admitted exactly when its first turn would be", () => {
    // Budget 0.33, 0.03 spent, five other turns in flight: in floating point the session's check
    // (0.03 + (5 × 0.05 + 0.05) = 0.32999999999999996) and its first turn's (0.03 + 6 × 0.05 =
    // 0.33000000000000007) fell on either side of the budget. In micro-dollars both are 330 000.
    const spend = { day: "2026-10-20", total_usd: 0.03, exhausted_at: null };
    const creation = decideSessionCreation(
      createSessionInput({ now: T0, budgetUsd: 0.33, reservedUsd: TURN_RESERVATION_USD * 5 }),
      zero,
      spend,
    );
    const firstTurn = decideTurnAdmission(
      admitInput({ now: T0, budgetUsd: 0.33, reservedUsd: TURN_RESERVATION_USD * 6 }),
      { ...empty, spend },
      zero,
    );
    expect(creation).toMatchObject({ ok: false, code: "rate_limited" });
    expect(firstTurn).toEqual(creation);
    // The same for every budget, spend and count of other turns.
    for (const budgetCents of [0, 5, 7, 33, 40, 50, 200]) {
      for (let cents = 0; cents <= budgetCents + 5; cents += 1) {
        for (let others = 0; others <= 8; others += 1) {
          const day = { day: "2026-10-20", total_usd: cents / 100, exhausted_at: null };
          const budgetUsd = budgetCents / 100;
          const session = decideSessionCreation(
            createSessionInput({ now: T0, budgetUsd, reservedUsd: TURN_RESERVATION_USD * others }),
            zero,
            day,
          );
          const turn = decideTurnAdmission(
            admitInput({ now: T0, budgetUsd, reservedUsd: TURN_RESERVATION_USD * (others + 1) }),
            { ...empty, spend: day },
            zero,
          );
          expect(session.ok).toBe(turn.ok);
          if (!session.ok && !turn.ok) expect(session.code).toBe(turn.code);
        }
      }
    }
  });

  test("no request refused by total + reserved >= budget is admitted (AGENTS.md rule 12)", () => {
    // Every combination of awkward budgets, totals in cents around each boundary, 0 to 8 other
    // turns in flight, and the tripped flag. The reference is the exact decimal rule, in integer
    // cents: a turn (its reservation holds its own turn, R × (others + 1), as the service computes
    // it) and a session creation (R × others, plus its first turn) are refused exactly when
    // total + reserved >= budget in exact arithmetic, or the day is tripped. Only closed days (no
    // room for one more turn, or tripped) answer budget_exhausted, and the kill switch trips only
    // on a closed day not yet tripped. The binary comparison alone never refuses what the exact
    // one admits; they differ only where a binary sum falls a hair under the budget, which the
    // binary comparison admits and exact arithmetic refuses (listed below).
    const R_CENTS = 5;
    const binaryDiffers: string[] = [];
    for (const budgetCents of [0, 4, 5, 6, 7, 33, 40, 50, 200]) {
      const budgetUsd = budgetCents / 100;
      for (let cents = 0; cents <= budgetCents + 6; cents += 1) {
        const total_usd = cents / 100;
        for (let others = 0; others <= 8; others += 1) {
          for (const exhausted_at of [null, T0 - 1]) {
            const spend = { day: "2026-10-20", total_usd, exhausted_at };
            const tripped = exhausted_at !== null;
            const exactRefused = tripped || cents + R_CENTS * (others + 1) >= budgetCents;
            const closed = tripped || cents + R_CENTS >= budgetCents;
            const reservedUsd = TURN_RESERVATION_USD * (others + 1);
            const binaryRefused = tripped || total_usd + reservedUsd >= budgetUsd;
            const turn = decideTurnAdmission(
              admitInput({ now: T0, budgetUsd, reservedUsd }),
              { ...empty, spend },
              zero,
            );
            const creation = decideSessionCreation(
              createSessionInput({
                now: T0,
                budgetUsd,
                reservedUsd: TURN_RESERVATION_USD * others,
              }),
              zero,
              spend,
            );
            expect(turn.ok).toBe(!exactRefused);
            expect(creation.ok).toBe(!exactRefused);
            // Rule 12: what the binary comparison refuses is refused.
            if (binaryRefused) expect(turn.ok).toBe(false);
            if (binaryRefused !== exactRefused) {
              expect(binaryRefused).toBe(false);
              binaryDiffers.push(`${total_usd}+${others + 1}x0.05/${budgetUsd}`);
            }
            for (const decision of [turn, creation]) {
              if (decision.ok) continue;
              expect(decision.code).toBe(closed ? "budget_exhausted" : "rate_limited");
              expect(decision.tripsKillSwitch).toBe(closed && !tripped);
            }
          }
        }
      }
    }
    // Among them: 0.35 spent and one turn in flight against a budget of 0.4.
    expect(binaryDiffers).toContain("0.35+1x0.05/0.4");
    expect(binaryDiffers.length).toBeGreaterThan(0);
  });

  test("a session creation refused on the budget trips the kill switch once", () => {
    const input = createSessionInput({ now: T0, budgetUsd: 0 });
    expect(decideSessionCreation(input, zero, null)).toMatchObject({
      ok: false,
      code: "budget_exhausted",
      tripsKillSwitch: true,
    });
    const tripped = { day: "2026-10-20", total_usd: 0, exhausted_at: T0 - 1 };
    expect(decideSessionCreation(input, zero, tripped)).toMatchObject({ tripsKillSwitch: false });
    const ok = decideSessionCreation(createSessionInput({ now: T0 }), () => 4, null);
    expect(ok.ok && ok.counters).toEqual([
      { key: `ip:${ipHash(1)}:sessions`, window: "hour", windowStart: T0_HOUR, count: 5 },
    ]);
  });
});

describe("end of turn and replay", () => {
  test("message seqs, off-topic revocation at the limit, raised counts", () => {
    expect(messageSeqs(0)).toEqual({ user: 0, assistant: 1 });
    expect(messageSeqs(3)).toEqual({ user: 6, assistant: 7 });
    expect(offTopicRevokes(9, 10)).toBe(false);
    expect(offTopicRevokes(10, 10)).toBe(true);
    expect(raisedCount(null, 3)).toBe(3);
    expect(raisedCount(5, 3)).toBe(5);
    expect(raisedCount(2, 3)).toBe(3);
  });

  test("a placeholder session expires after the longest session TTL", () => {
    expect(PLACEHOLDER_SESSION_TTL_MS).toBe(86_400_000);
    expect(placeholderSession(sessionId(2), T0)).toEqual({
      session_id: sessionId(2),
      created_at: T0,
      expires_at: T0 + DAY,
      ip_hash: "",
      revoked: false,
      messages: 0,
      job_offers: 0,
    });
  });
});

describe("retention cut-offs (docs/05 §8.4)", () => {
  const R = Date.UTC(2026, 9, 22);
  const cutoffs = retentionCutoffs(R, 30);

  test("use the named constants of @askfolio/shared", () => {
    expect(CONVERSATION_IDLE_RETENTION_MS).toBe(DAY);
    expect(SESSION_RETENTION_AFTER_EXPIRY_MS).toBe(DAY);
    expect(RATE_COUNTER_RETENTION_MS).toBe(2 * DAY);
    expect(SPEND_LEDGER_RETENTION_DAYS).toBe(400);
    expect(cutoffs).toEqual({
      now: R,
      questionLogAtBefore: R - 30 * DAY,
      conversationUpdatedBefore: R - DAY,
      sessionExpiresBefore: R - DAY,
      counterWindowStartBefore: R - 2 * DAY,
      saltDayBefore: "2026-10-22",
      ledgerAtBefore: R - 400 * DAY,
      dailySpendDayBefore: "2025-09-17",
    });
  });

  test("each rule deletes strictly older documents, never one at its threshold", () => {
    expect(questionLogExpired(R - 30 * DAY - 1, cutoffs)).toBe(true);
    expect(questionLogExpired(R - 30 * DAY, cutoffs)).toBe(false);
    expect(conversationExpired(R - DAY - 1, R + HOUR, cutoffs)).toBe(true);
    expect(conversationExpired(R - DAY, R + HOUR, cutoffs)).toBe(false);
    expect(conversationExpired(R - 1, R, cutoffs)).toBe(true);
    expect(conversationExpired(R - 1, R + 1, cutoffs)).toBe(false);
    expect(conversationExpired(R - 1, null, cutoffs)).toBe(true);
    expect(sessionPurged(R - DAY - 1, cutoffs)).toBe(true);
    expect(sessionPurged(R - DAY, cutoffs)).toBe(false);
    expect(counterExpired("hour", R - 2 * DAY - HOUR, cutoffs)).toBe(true);
    expect(counterExpired("hour", R - 2 * DAY, cutoffs)).toBe(false);
    expect(counterExpired("day", R - 3 * DAY, cutoffs)).toBe(true);
    expect(counterExpired("life", 0, cutoffs)).toBe(false);
    expect(saltExpired("2026-10-21", cutoffs)).toBe(true);
    expect(saltExpired("2026-10-22", cutoffs)).toBe(false);
    expect(ledgerExpired(R - 400 * DAY - 1, cutoffs)).toBe(true);
    expect(ledgerExpired(R - 400 * DAY, cutoffs)).toBe(false);
    expect(dailySpendExpired("2025-09-16", cutoffs)).toBe(true);
    expect(dailySpendExpired("2025-09-17", cutoffs)).toBe(false);
  });
});

describe("wellFormed", () => {
  test("replaces lone surrogates in strings, arrays, objects and keys, keeps pairs", () => {
    const salt = new Uint8Array([1, 2]);
    const value = {
      a: "x\uD800y",
      list: ["\uDFFF", "😀", 3],
      nested: { "k\uD800": null, salt },
    };
    const result = wellFormed(value);
    expect(result).toEqual({
      a: "x�y",
      list: ["�", "😀", 3],
      nested: { "k�": null, salt },
    });
    expect(result.nested.salt).toBe(salt);
    expect(value.a).toBe("x\uD800y");
  });
});

describe("boundaries", () => {
  const srcDir = new URL("../src/", import.meta.url);
  const rulesDir = new URL("rules/", srcDir);
  const specifiers = (text: string) =>
    [
      ...text.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
      ...text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g),
    ].map((match) => match[1] ?? "");

  test("the rules import only @askfolio/shared and each other, no Node built-in", () => {
    const files = readdirSync(rulesDir).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const name of files) {
      const text = readFileSync(new URL(name, rulesDir), "utf8");
      for (const specifier of specifiers(text)) {
        expect(
          specifier === "@askfolio/shared" || /^\.\/[a-z-]+\.js$/.test(specifier),
          `${name}: ${specifier}`,
        ).toBe(true);
      }
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(
        /\bprocess\.|\bBuffer\b|\brequire\(|\bDate\.now\(|setInterval|setTimeout/.test(code),
        name,
      ).toBe(false);
    }
  });

  test("the shared contract imports no Node module", () => {
    const text = readFileSync(new URL("../../shared/src/state-store.ts", import.meta.url), "utf8");
    expect(
      specifiers(text).every((specifier) => specifier === "zod" || specifier.startsWith("./")),
    ).toBe(true);
    expect(text).not.toMatch(/from "node:/);
  });

  test("@askfolio/state defines no StateStore shape of its own", () => {
    const names = [
      "StateStore",
      "BudgetState",
      "CounterValue",
      "Admission",
      "AdmittedTurn",
      "CreateSessionInput",
      "AdmitTurnInput",
      "FinishTurnInput",
      "SpendRow",
      "QuestionLogRow",
      "ReplayInput",
    ];
    const files = [
      ...readdirSync(srcDir).filter((name) => name.endsWith(".ts")),
      ...readdirSync(rulesDir)
        .filter((name) => name.endsWith(".ts"))
        .map((name) => `rules/${name}`),
    ];
    for (const name of files) {
      const text = readFileSync(new URL(name, srcDir), "utf8");
      for (const shape of names) {
        expect(text, `${name}: ${shape}`).not.toMatch(
          new RegExp(`(?:type|interface|const)\\s+${shape}(?:Schema)?\\b\\s*[=<{]`),
        );
      }
    }
  });
});
