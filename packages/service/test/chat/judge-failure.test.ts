// A validation that cannot conclude ends a chat turn as a failed turn (D8; docs/03 §8.3; docs/05 §5.5, §5.6; AGENTS.md rules 5, 6, 7, 12): a judge that
// fails after its retry, no judge, or a rewrite whose model call fails give `error`
// `service_unavailable` then `done { status: "error" }`, with no `message` and no `sources`, and
// nothing saved; the spend of the calls made and the question-log row are recorded. The fixed
// refusal keeps the one case it describes, and a round where one call fails while another rejects
// is rewritten. Mock model and fake judge only.

import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { REFUSAL_TEXTS } from "../../src/validation/index.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  type ChatHarness,
  type ChatHarnessOptions,
  chatHarness,
  eventOf,
  PRIVATE_FILE,
  postChat,
  readFile,
  shapeOf,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

const CANDIDATE = "The invoicing logic adds each line in cents. MARKER-CANDIDATE";
const REWRITE = "Each total is a sum of lines, in cents. MARKER-REWRITE";
const MESSAGE = "How are invoice totals computed?";
const FAILED_SEQUENCE = [
  "progress:exploring",
  "progress:writing",
  "progress:verifying",
  "error",
  "done",
];

async function failedTurn(options: Partial<ChatHarnessOptions>) {
  const harness = await chatHarness(snapshot(), {
    steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: CANDIDATE }],
    rewrites: [REWRITE],
    ...options,
  });
  const response = await postChat(harness, { scope: "project:demo-private", message: MESSAGE });
  expect(response.status).toBe(200);
  return { harness, ...response };
}

/** What a failed turn leaves: no conversation, its spend, and one question-log row. */
async function expectNothingSaved(harness: ChatHarness) {
  const tables = await harness.tables();
  expect(tables.conversations).toEqual([]);
  expect(tables.conversation_messages).toEqual([]);
  expect(tables.question_log).toHaveLength(1);
  const total = tables.spend_ledger.reduce((sum, row) => sum + row.cost_usd, 0);
  expect(tables.daily_spend[0]?.total_usd).toBeCloseTo(total, 12);
  expect(tables.question_log[0]?.cost_usd).toBeCloseTo(total, 12);
  return tables;
}

describe("a judge that cannot give a verdict ends the turn with an error (D8)", () => {
  it("a judge failure after its retry: error, done error, no message or sources, nothing saved", async () => {
    const { harness, events, raw } = await failedTurn({
      judge: [{ failure: "http_error", status: 503 }],
    });
    expect(shapeOf(events)).toEqual(FAILED_SEQUENCE);
    expect(eventOf(events, "error").data).toEqual({
      code: "service_unavailable",
      message: "The answer could not be completed. Please try again.",
    });
    // No conversation id: the turn was not saved.
    expect(eventOf(events, "done").data).toEqual({
      turnId: expect.any(String),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
    // Neither the candidate nor the refusal reaches the stream.
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(raw).not.toContain(REFUSAL_TEXTS.en);
    expect(harness.generateCalls).toHaveLength(0);

    const tables = await expectNothingSaved(harness);
    // The two tool-loop steps and the judge call are in the ledger.
    expect(tables.spend_ledger.map((row) => row.kind).sort()).toEqual(["agent", "agent", "judge"]);
    // The row records a failed validation: no answer, finish `error`.
    expect(tables.question_log[0]).toMatchObject({
      kind: "chat",
      question: MESSAGE,
      answer_chars: 0,
      touched_private: true,
      judge_verdict: "error_refused",
      judge_probability: null,
      rewrites: 0,
      precheck_flags: null,
      finish: "error",
      rubric_version: "rubric-v4",
    });
    // The outcome line: an error, validation `refused`, not saved.
    expect(harness.log.events("chat_turn")[0]).toMatchObject({
      finish: "error",
      validation: "refused",
      saved: false,
    });
  });

  it("no judge configured: the same failed turn, with no judge call", async () => {
    const { harness, events, raw } = await failedTurn({ judge: null });
    expect(shapeOf(events)).toEqual(FAILED_SEQUENCE);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(events, "done").data.status).toBe("error");
    expect(raw).not.toContain("MARKER-CANDIDATE");
    const tables = await expectNothingSaved(harness);
    expect(tables.spend_ledger.map((row) => row.kind)).toEqual(["agent", "agent"]);
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "error_refused",
      answer_chars: 0,
      finish: "error",
    });
  });

  it("no judge and a hard-flagged candidate: the same failed turn, with no rewrite", async () => {
    const { harness, events, raw } = await failedTurn({
      judge: null,
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "MARKER-CANDIDATE\n```ts\nx\n```" }],
    });
    expect(shapeOf(events)).toEqual(FAILED_SEQUENCE);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(raw).not.toContain(REFUSAL_TEXTS.en);
    expect(harness.generateCalls).toHaveLength(0);
    const tables = await expectNothingSaved(harness);
    expect(tables.spend_ledger.map((row) => row.kind)).toEqual(["agent", "agent"]);
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "error_refused",
      rewrites: 0,
      precheck_flags: "fenced_code",
      answer_chars: 0,
      finish: "error",
    });
  });

  it("a judge failure after a rewrite: the rewrite and both judge calls are recorded", async () => {
    const { harness, events, raw } = await failedTurn({
      judge: [0.9, { failure: "timeout" }],
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "progress:verifying",
      "error",
      "done",
    ]);
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(raw).not.toContain("MARKER-REWRITE");
    const tables = await expectNothingSaved(harness);
    expect(tables.spend_ledger.map((row) => row.kind).sort()).toEqual([
      "agent",
      "agent",
      "judge",
      "judge",
      "rewrite",
    ]);
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "error_refused",
      judge_probability: 0.9,
      rewrites: 1,
      answer_chars: 0,
      finish: "error",
    });
  });

  it("a rewrite whose model call fails: error, done error, nothing saved", async () => {
    const { harness, events, raw } = await failedTurn({
      judge: [0.95],
      rewrites: [{ throws: new Error("provider down") }],
    });
    expect(shapeOf(events)).toEqual(FAILED_SEQUENCE);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(events, "done").data).toEqual({
      turnId: expect.any(String),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(raw).not.toContain(REFUSAL_TEXTS.en);
    expect(harness.generateCalls).toHaveLength(1);
    const tables = await expectNothingSaved(harness);
    expect(tables.spend_ledger.map((row) => row.kind).sort()).toEqual([
      "agent",
      "agent",
      "judge",
      "rewrite",
    ]);
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "error_refused",
      judge_probability: 0.95,
      rewrites: 1,
      answer_chars: 0,
      finish: "error",
    });
  });

  it("lets the visitor ask again: the next turn is judged and delivered", async () => {
    const { harness } = await failedTurn({
      steps: [
        { toolCalls: [readFile(PRIVATE_FILE)] },
        { text: CANDIDATE },
        { toolCalls: [readFile(PRIVATE_FILE)] },
        { text: CANDIDATE },
      ],
      judge: [{ failure: "connection_error" }, 0.01],
    });
    const again = await postChat(harness, { scope: "project:demo-private", message: MESSAGE });
    expect(eventOf(again.events, "message").data).toEqual({
      text: CANDIDATE,
      mode: "buffered",
      validation: "passed",
    });
    expect(eventOf(again.events, "done").data.status).toBe("ok");
  });
});

describe("what gives the refusal or a rewrite (D8)", () => {
  it("every candidate rejected: the fixed refusal, saved", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: CANDIDATE }],
      judge: [0.9],
      rewrites: [REWRITE, REWRITE],
    });
    const { events, raw } = await postChat(harness, {
      scope: "project:demo-private",
      message: MESSAGE,
    });
    expect(shapeOf(events).slice(-3)).toEqual(["message", "sources", "done"]);
    expect(eventOf(events, "message").data).toEqual({
      text: REFUSAL_TEXTS.en,
      mode: "buffered",
      validation: "refused",
    });
    expect(eventOf(events, "sources").data.files).toEqual([]);
    expect(eventOf(events, "done").data.status).toBe("refused");
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(raw).not.toContain("MARKER-REWRITE");
    const tables = await harness.tables();
    expect(tables.conversation_messages).toHaveLength(2);
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "refused",
      rewrites: 2,
      answer_chars: REFUSAL_TEXTS.en.length,
      finish: "ok",
    });
  });

  it("a round where one call fails and another rejects: the candidate is rewritten", async () => {
    const twoParagraphs = "The totals are kept in cents.\n\nMARKER-CANDIDATE paragraph.";
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: twoParagraphs }],
      // The whole fails, the second paragraph is rejected, the rewrite passes.
      judge: (text) =>
        text === "MARKER-CANDIDATE paragraph."
          ? 0.9
          : text === REWRITE
            ? 0.01
            : { failure: "http_error", status: 500 },
      rewrites: [REWRITE],
    });
    const { events, raw } = await postChat(harness, {
      scope: "project:demo-private",
      message: MESSAGE,
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "progress:verifying",
      "message",
      "sources",
      "done",
    ]);
    expect(eventOf(events, "message").data).toEqual({
      text: REWRITE,
      mode: "buffered",
      validation: "rewritten",
    });
    expect(raw).not.toContain("MARKER-CANDIDATE");
    expect(harness.generateCalls).toHaveLength(1);
    expect((await harness.tables()).question_log[0]).toMatchObject({
      judge_verdict: "rewritten_pass",
      rewrites: 1,
    });
  });
});
