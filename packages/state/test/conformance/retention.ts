// Retention (docs/05 §8.4; S48). Every rule deletes what is strictly older than its threshold:
// fixtures sit one millisecond (or one window) past it, exactly at it, and inside it. A run at
// `R` deletes the first and keeps the others; a run one millisecond later deletes those exactly
// at the threshold, so nothing at the threshold, or younger, goes early.
import { DAILY_SALT_BYTES, utcDayOf } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  admitInput,
  conversationId,
  createSessionInput,
  DAY,
  finishInput,
  HOUR,
  ipHash,
  type MakeHarness,
  read,
  sessionId,
  spendRow,
} from "./harness.js";

/** The retention run: 2026-10-22T00:00:00Z, so hour and day windows align with the thresholds. */
const R = Date.UTC(2026, 9, 22);
const LOG_RETENTION_DAYS = 30;

export function retentionScenarios(make: MakeHarness): void {
  describe("retention", () => {
    test("question_log rows older than ASKFOLIO_LOG_RETENTION_DAYS", async () => {
      const harness = await make();
      const threshold = R - LOG_RETENTION_DAYS * DAY;
      for (const at of [threshold - 1, threshold, threshold + DAY]) {
        await harness.store.finishTurn(finishInput({ now: at }));
      }
      await harness.runRetention(R);
      expect((await read(harness)).question_log.map((row) => row.at)).toEqual([
        threshold,
        threshold + DAY,
      ]);
      await harness.runRetention(R + 1);
      expect((await read(harness)).question_log.map((row) => row.at)).toEqual([threshold + DAY]);
    });

    test("conversations idle for 24 hours or whose session expired, with their messages", async () => {
      const harness = await make();
      const messages = { user: "q", assistant: "a" };
      // Session 1 lives on; session 2 expires at R; session 3 one millisecond after R.
      await harness.store.createSession(
        createSessionInput({ now: R - 2 * DAY, session: 1, ttl: 3 * DAY }),
      );
      await harness.store.createSession(
        createSessionInput({ now: R - HOUR, session: 2, ttl: HOUR }),
      );
      await harness.store.createSession(
        createSessionInput({ now: R - HOUR, session: 3, ttl: HOUR + 1 }),
      );
      const save = (now: number, session: number, conversation: number) =>
        harness.store.finishTurn(finishInput({ now, session, conversation, messages }));
      await save(R - DAY - 1, 1, 1); // idle past 24 hours
      await save(R - DAY, 1, 2); // idle exactly 24 hours
      await save(R - 1800_000, 2, 3); // session expired at R
      await save(R - 1800_000, 3, 4); // session expires at R + 1
      await save(R - 1, 9, 5); // session without a record

      const before = await read(harness);
      await harness.runRetention(R);
      let tables = await read(harness);
      expect(tables.conversations.map((doc) => doc.conversation_id)).toEqual([
        conversationId(2),
        conversationId(4),
      ]);
      expect(
        tables.conversation_messages.map((doc) => `${doc.conversation_id}:${doc.seq}`),
      ).toEqual([
        `${conversationId(2)}:0`,
        `${conversationId(2)}:1`,
        `${conversationId(4)}:0`,
        `${conversationId(4)}:1`,
      ]);
      expect(tables.sessions).toEqual(before.sessions);
      expect(tables.question_log).toEqual(before.question_log);

      await harness.runRetention(R + 1);
      tables = await read(harness);
      expect(tables.conversations).toEqual([]);
      expect(tables.conversation_messages).toEqual([]);
    });

    test("sessions expired more than 24 hours ago, with all their counters (S48)", async () => {
      const harness = await make();
      const created = R - 26 * HOUR;
      // Session 1 expired 24 hours and 1 ms before R; session 2 exactly 24 hours before R.
      await harness.store.createSession(
        createSessionInput({ now: created, session: 1, ttl: 2 * HOUR - 1 }),
      );
      await harness.store.createSession(
        createSessionInput({ now: created, session: 2, ttl: 2 * HOUR }),
      );
      for (const session of [1, 2]) {
        await harness.store.admitTurn(admitInput({ now: created + 1, session }));
        await harness.store.admitTurn(admitInput({ now: created + 2, session, kind: "job_offer" }));
        await harness.store.finishTurn(finishInput({ now: created + 3, session, offTopic: true }));
      }
      const sessionKeys = (tables: Awaited<ReturnType<typeof read>>, session: number) =>
        tables.rate_counters.filter((doc) => doc.key.startsWith(`session:${sessionId(session)}:`));
      const before = await read(harness);
      expect(sessionKeys(before, 1)).toHaveLength(4); // msg life and hour, job, off_topic
      const ipCounters = before.rate_counters.filter((doc) => doc.key.startsWith("ip:"));

      await harness.runRetention(R);
      let tables = await read(harness);
      expect(tables.sessions.map((doc) => doc.session_id)).toEqual([sessionId(2)]);
      expect(sessionKeys(tables, 1)).toEqual([]);
      expect(sessionKeys(tables, 2)).toEqual(sessionKeys(before, 2));
      expect(tables.rate_counters.filter((doc) => doc.key.startsWith("ip:"))).toEqual(ipCounters);

      await harness.runRetention(R + 1);
      tables = await read(harness);
      expect(tables.sessions).toEqual([]);
      expect(sessionKeys(tables, 2)).toEqual([]);
    });

    test("rate_counters whose window started more than 2 days ago, except life", async () => {
      const harness = await make();
      const key = `ip:${ipHash(1)}:msg`;
      const lifeKey = `session:${sessionId(1)}:msg`;
      await harness.store.replayDegraded({
        now: R - HOUR,
        spend: [],
        counters: [
          { key, window: "hour", windowStart: R - 2 * DAY - HOUR, count: 1 },
          { key, window: "hour", windowStart: R - 2 * DAY, count: 2 },
          { key, window: "day", windowStart: R - 3 * DAY, count: 3 },
          { key, window: "day", windowStart: R - 2 * DAY, count: 4 },
          { key: lifeKey, window: "life", windowStart: 0, count: 5 },
        ],
        revokedSessions: [],
      });
      await harness.runRetention(R);
      const counts = async () => (await read(harness)).rate_counters.map((doc) => doc.count).sort();
      expect(await counts()).toEqual([2, 4, 5]);
      await harness.runRetention(R + 1);
      expect(await counts()).toEqual([5]);
    });

    test("daily_salts of any day before today", async () => {
      const harness = await make();
      const salt = new Uint8Array(DAILY_SALT_BYTES).fill(7);
      const days = [R - 2 * DAY, R - DAY, R, R + DAY].map(utcDayOf);
      for (const day of days) await harness.store.dailySalt(day, salt);
      await harness.runRetention(R - 1);
      expect((await read(harness)).daily_salts.map((doc) => doc.day)).toEqual(days.slice(1));
      await harness.runRetention(R);
      expect((await read(harness)).daily_salts.map((doc) => doc.day)).toEqual(days.slice(2));
    });

    test("spend_ledger rows older than 400 days, and daily_spend rows of the same age", async () => {
      const harness = await make();
      const threshold = R - 400 * DAY;
      const rows = [
        spendRow(threshold - 1, 0.25),
        spendRow(threshold, 0.5),
        spendRow(threshold + DAY, 1),
      ];
      await harness.store.recordSpend({ now: R, rows });
      const days = rows.map((row) => row.day);
      expect(days).toEqual([
        utcDayOf(threshold - DAY),
        utcDayOf(threshold),
        utcDayOf(threshold + DAY),
      ]);

      await harness.runRetention(R);
      let tables = await read(harness);
      expect(tables.spend_ledger).toEqual(rows.slice(1));
      expect(tables.daily_spend.map((doc) => doc.day)).toEqual(days.slice(1));

      await harness.runRetention(R + 1);
      tables = await read(harness);
      expect(tables.spend_ledger).toEqual(rows.slice(2));
      // The day of the threshold still holds younger time: its row goes once that day is past.
      expect(tables.daily_spend.map((doc) => doc.day)).toEqual(days.slice(1));
      await harness.runRetention(R + DAY);
      expect((await read(harness)).daily_spend.map((doc) => doc.day)).toEqual(days.slice(2));
    });

    test("a run with nothing to delete changes nothing", async () => {
      const harness = await make();
      await harness.store.createSession(createSessionInput({ now: R - HOUR }));
      await harness.store.finishTurn(
        finishInput({ now: R - HOUR, conversation: 1, messages: { user: "q", assistant: "a" } }),
      );
      await harness.store.recordSpend({ now: R - HOUR, rows: [spendRow(R - HOUR, 0.25)] });
      await harness.store.dailySalt(utcDayOf(R), new Uint8Array(DAILY_SALT_BYTES));
      const before = await read(harness);
      await harness.runRetention(R);
      expect(await read(harness)).toEqual(before);
    });
  });
}
