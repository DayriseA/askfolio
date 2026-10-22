// @vitest-environment edge-runtime
// The retention job and its cron (task 06 criterion 4, docs/05 §8.4): batches of at most 500
// documents, rescheduled through the scheduler until nothing is left, documents at the
// threshold untouched; the conversation sweep across pages; the hourly registration at minute 7.
// The rules themselves are covered by the conformance suite (test/conformance/retention.ts).

import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "../../convex/_generated/api.js";
import crons from "../../convex/crons.js";
import { DAY_MS, HOUR_MS } from "../../src/rules/index.js";
import { conversationId, ipHash, questionLogRow, sessionId } from "../conformance/harness.js";
import { makeConvex, runRetention, type TestConvex } from "./harness.js";

/** The run: 2026-10-22T00:00:00Z. */
const R = Date.UTC(2026, 9, 22);
const THRESHOLD = R - 30 * DAY_MS;

afterEach(() => {
  vi.useRealTimers();
});

async function count(t: TestConvex, table: "question_log" | "conversations" | "sessions") {
  return t.run(async (ctx) => (await ctx.db.query(table).collect()).length);
}

async function scheduledRuns(t: TestConvex) {
  return t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === "retention:run",
    ),
  );
}

/** Runs the batches one at a time under a fake clock at `R`. */
async function step(t: TestConvex, first: boolean): Promise<void> {
  if (first) {
    await t.mutation(internal.retention.run, {});
  } else {
    vi.runOnlyPendingTimers();
    await t.finishInProgressScheduledFunctions();
  }
}

describe("retention batches", () => {
  test("1,200 expired rows go in three batches; rows at the threshold stay", async () => {
    const t = makeConvex();
    await t.run(async (ctx) => {
      for (let index = 0; index < 1200; index += 1) {
        await ctx.db.insert("question_log", questionLogRow(THRESHOLD - 1 - index));
      }
      await ctx.db.insert("question_log", questionLogRow(THRESHOLD));
      await ctx.db.insert("question_log", questionLogRow(THRESHOLD + DAY_MS));
    });
    vi.useFakeTimers({ now: R, toFake: ["Date", "setTimeout", "clearTimeout"] });

    const remaining: number[] = [];
    for (let batch = 0; batch < 4; batch += 1) {
      await step(t, batch === 0);
      remaining.push(await count(t, "question_log"));
    }
    expect(remaining).toEqual([702, 202, 2, 2]);
    const runs = await scheduledRuns(t);
    // Two rescheduled batches after the first one; the third found nothing more to do.
    expect(runs.map((job) => job.state.kind)).toEqual(["success", "success"]);
    const left = await t.run(async (ctx) => ctx.db.query("question_log").collect());
    expect(left.map((row) => row.at).sort()).toEqual([THRESHOLD, THRESHOLD + DAY_MS]);
  });

  test("the conversation sweep crosses pages and keeps live conversations", async () => {
    const t = makeConvex();
    // 600 conversations of a session that expired an hour before the run (not yet purged),
    // interleaved with 20 of a live session; each with two messages.
    await t.run(async (ctx) => {
      const session = (n: number, expiresAt: number) => ({
        session_id: sessionId(n),
        created_at: R - 2 * HOUR_MS,
        expires_at: expiresAt,
        ip_hash: ipHash(1),
        revoked: false,
        messages: 0,
        job_offers: 0,
      });
      await ctx.db.insert("sessions", session(1, R - HOUR_MS));
      await ctx.db.insert("sessions", session(2, R + HOUR_MS));
      for (let index = 0; index < 620; index += 1) {
        const live = index % 31 === 0;
        const id = conversationId(index);
        await ctx.db.insert("conversations", {
          conversation_id: id,
          session_id: sessionId(live ? 2 : 1),
          scope: "all",
          created_at: R - HOUR_MS,
          updated_at: R - HOUR_MS,
          turns: 1,
        });
        for (const [seq, role] of [
          [0, "user"],
          [1, "assistant"],
        ] as const) {
          await ctx.db.insert("conversation_messages", {
            conversation_id: id,
            seq,
            role,
            content: "m",
            created_at: R - HOUR_MS,
          });
        }
      }
    });
    await runRetention(t, R);
    const conversations = await t.run(async (ctx) => ctx.db.query("conversations").collect());
    expect(conversations.length).toBe(20);
    expect(conversations.every((doc) => doc.session_id === sessionId(2))).toBe(true);
    const messages = await t.run(async (ctx) => ctx.db.query("conversation_messages").collect());
    expect(messages.length).toBe(40);
    expect(await count(t, "sessions")).toBe(2);
    // 1,800 deletions: at least four batches of 500.
    expect((await scheduledRuns(t)).length).toBeGreaterThanOrEqual(3);
  });

  test("a purged session takes its counters, across batches", async () => {
    const t = makeConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("sessions", {
        session_id: sessionId(1),
        created_at: R - 3 * DAY_MS,
        expires_at: R - 2 * DAY_MS,
        ip_hash: ipHash(1),
        revoked: false,
        messages: 0,
        job_offers: 0,
      });
      // More counters than one batch: only `session:<id>:*` keys go with the session.
      for (let index = 0; index < 700; index += 1) {
        await ctx.db.insert("rate_counters", {
          key: `session:${sessionId(1)}:msg`,
          window: "hour",
          window_start: R + index * HOUR_MS,
          count: 1,
        });
      }
      await ctx.db.insert("rate_counters", {
        key: `session:${sessionId(10)}:msg`,
        window: "life",
        window_start: 0,
        count: 1,
      });
    });
    await runRetention(t, R);
    expect(await count(t, "sessions")).toBe(0);
    const counters = await t.run(async (ctx) => ctx.db.query("rate_counters").collect());
    expect(counters.map((doc) => doc.key)).toEqual([`session:${sessionId(10)}:msg`]);
  });

  test("an invalid Convex environment fails the run and deletes nothing", async () => {
    const t = makeConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("question_log", questionLogRow(THRESHOLD - 1));
    });
    vi.stubEnv("ASKFOLIO_LOG_RETENTION_DAYS", "0");
    await expect(runRetention(t, R)).rejects.toThrow(/invalid Convex environment/);
    expect(await count(t, "question_log")).toBe(1);
  });

  test("ASKFOLIO_LOG_RETENTION_DAYS applies to the question log", async () => {
    const t = makeConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("question_log", questionLogRow(R - 7 * DAY_MS - 1));
      await ctx.db.insert("question_log", questionLogRow(R - 7 * DAY_MS));
    });
    vi.stubEnv("ASKFOLIO_LOG_RETENTION_DAYS", "7");
    await runRetention(t, R);
    expect(await count(t, "question_log")).toBe(1);
  });
});

describe("cron", () => {
  test("one job: retention, hourly at minute 7 UTC, running the internal mutation", () => {
    const jobs = (crons as unknown as { crons: Record<string, unknown> }).crons;
    expect(Object.keys(jobs)).toEqual(["retention"]);
    expect(jobs.retention).toEqual({
      name: "retention:run",
      args: [{}],
      schedule: { type: "hourly", minuteUTC: 7 },
    });
  });
});
