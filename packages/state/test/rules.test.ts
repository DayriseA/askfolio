// The pure rules of src/rules/, on their own, and the boundaries that let them run inside Convex.
import { readdirSync, readFileSync } from "node:fs";
import {
  type AdmitTurnInput,
  CONVERSATION_IDLE_RETENTION_MS,
  COUNTER_KEY_PATTERN,
  RATE_COUNTER_RETENTION_MS,
  SESSION_RETENTION_AFTER_EXPIRY_MS,
  SPEND_LEDGER_RETENTION_DAYS,
} from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  addSpend,
  budgetRefuses,
  budgetStateOf,
  budgetStateRefuses,
  conversationExpired,
  counterExpired,
  counterIdentity,
  counterKeys,
  dailySpendExpired,
  dayStart,
  decideSessionCreation,
  decideTurnAdmission,
  hourStart,
  isPlaceholderSession,
  ledgerExpired,
  messageSeqs,
  nextUtcMidnight,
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
  test("refuses at total + reserved >= budget, and once tripped", () => {
    const row = { day: "2026-10-20", total_usd: 1.5, exhausted_at: null };
    expect(budgetRefuses(row, 2, 0.25)).toBe(false);
    expect(budgetRefuses(row, 2, 0.5)).toBe(true);
    expect(budgetRefuses(null, 0, 0)).toBe(true);
    expect(budgetRefuses(null, 2, 0)).toBe(false);
    expect(budgetRefuses({ ...row, total_usd: 0, exhausted_at: T0 }, 2, 0)).toBe(true);
    // The same rule on a BudgetState (the service's health mirror).
    const day = "2026-10-22";
    expect(budgetStateRefuses({ day, totalUsd: 1.75, exhausted: false }, 2, 0.25)).toBe(true);
    expect(budgetStateRefuses({ day, totalUsd: 1.7, exhausted: false }, 2, 0)).toBe(false);
    expect(budgetStateRefuses({ day, totalUsd: 0, exhausted: true }, 2, 0)).toBe(true);
    expect(budgetStateRefuses({ day, totalUsd: 0, exhausted: false }, 0, 0)).toBe(true);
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

describe("boundaries (task 05 criterion 7)", () => {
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
