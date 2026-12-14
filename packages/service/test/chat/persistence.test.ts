// The end of a chat turn in the state store (docs/03 §5, docs/05 §8.1, §8.2, §9): `turns.finish` once per admitted turn, the conversation written only
// when `message` was fully sent, the ledger rows of every model and judge call, the question-log
// row with the documented columns; every validation ledger row reaches `turns.finish` even when
// validation throws (rule 12). The persistence tests run against `MemoryStateStore` and
// against `ConvexStateStore` over the convex-test deployment.

import { fixtureProjects } from "@askfolio/shared/node";
import { QUESTION_LOG_COLUMNS } from "@askfolio/state";
import { describe, expect, it } from "vitest";
import type { JudgeClient } from "../../src/validation/index.js";
import { scriptedModel } from "../agent/helpers.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  type ChatHarness,
  chatHarness,
  eventOf,
  namesOf,
  PRIVATE_FILE,
  PUBLIC_FILE,
  postChat,
  readFile,
  type StoreKind,
  sessionOf,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

describe.each<StoreKind>(["memory", "convex"])("persistence on the %s store", (kind) => {
  it("issues the conversation on the first turn and appends the next turn to it", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Jane writes TypeScript libraries." }],
      store: kind,
    });
    const session = sessionOf();
    const first = await postChat(
      harness,
      { scope: "profile", message: "  What does Jane write?  " },
      session.headers,
    );
    const conversationId = eventOf(first.events, "done").data.conversationId;
    expect(conversationId).toMatch(/^c_[A-Za-z0-9_-]{22}$/);

    const second = await postChat(
      harness,
      { scope: "profile", message: "And in which language?", conversationId },
      session.headers,
    );
    expect(eventOf(second.events, "done").data.conversationId).toBe(conversationId);
    // The second turn replays the first one to the model.
    const prompt = JSON.stringify(harness.streamCalls[1]?.prompt);
    expect(prompt).toContain("What does Jane write?");
    expect(prompt).toContain("Jane writes TypeScript libraries.");

    const tables = await harness.tables();
    expect(tables.conversations).toHaveLength(1);
    expect(tables.conversations[0]).toMatchObject({
      conversation_id: conversationId,
      session_id: session.sessionId,
      scope: "profile",
      turns: 2,
    });
    const messages = [...tables.conversation_messages].sort((a, b) => a.seq - b.seq);
    expect(messages.map((m) => [m.seq, m.role, m.content])).toEqual([
      [0, "user", "What does Jane write?"],
      [1, "assistant", "Jane writes TypeScript libraries."],
      [2, "user", "And in which language?"],
      [3, "assistant", "Jane writes TypeScript libraries."],
    ]);
  });

  it("writes the ledger rows and the question-log row of a turn, with the documented columns", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "```ts\ncode\n```" }],
      judge: [0.1],
      rewrites: ["The totals add each line, in cents."],
      store: kind,
    });
    const { events } = await postChat(harness, {
      scope: "project:demo-private",
      message: "Show me the code.",
    });
    expect(eventOf(events, "message").data.validation).toBe("rewritten");
    const tables = await harness.tables();
    const kinds = tables.spend_ledger.map((row) => row.kind);
    // Two tool-loop steps, one rewrite, and the judge calls of the rewrite (the first candidate
    // was refused by the pre-check without a judge call).
    expect(kinds.filter((k) => k === "agent")).toHaveLength(2);
    expect(kinds.filter((k) => k === "rewrite")).toHaveLength(1);
    expect(kinds.filter((k) => k === "judge").length).toBeGreaterThan(0);
    const total = tables.spend_ledger.reduce((sum, row) => sum + row.cost_usd, 0);
    expect(tables.daily_spend[0]?.total_usd).toBeCloseTo(total, 12);

    expect(tables.question_log).toHaveLength(1);
    const row = tables.question_log[0] as Record<string, unknown>;
    // Every column; `job_offer_prompt_version` is a job-offer column only.
    for (const column of QUESTION_LOG_COLUMNS) {
      if (column === "job_offer_prompt_version") expect(row).not.toHaveProperty(column);
      else expect(row).toHaveProperty(column);
    }
    expect(row).toMatchObject({
      kind: "chat",
      scope: "project:demo-private",
      question: "Show me the code.",
      answer_chars: "The totals add each line, in cents.".length,
      steps: 2,
      tool_calls: 1,
      touched_private: true,
      judge_verdict: "rewritten_pass",
      judge_probability: 0.1,
      rewrites: 1,
      precheck_flags: "fenced_code",
      finish: "ok",
      model: harness.config.llmModel,
      system_prompt_version: "system-v7",
      rubric_version: "rubric-v4",
      snapshot_version: snapshot().name,
    });
    expect(row.ip_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(row.cost_usd as number).toBeCloseTo(total, 12);
    // Rule 9: no raw IP anywhere in the store.
    expect(JSON.stringify(tables)).not.toContain("203.0.113.7");
  });

  it("writes no conversation for a turn that ends in error, but its spend and question log", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Half an answer ", error: new Error("upstream reset") }],
      store: kind,
    });
    const { events } = await postChat(harness, { scope: "profile", message: "Tell me more." });
    expect(eventOf(events, "done").data.conversationId).toBeUndefined();
    const tables = await harness.tables();
    // A failed first turn creates no conversation.
    expect(tables.conversations).toEqual([]);
    expect(tables.conversation_messages).toEqual([]);
    expect(tables.spend_ledger.length).toBeGreaterThan(0);
    expect(tables.question_log).toHaveLength(1);
    expect(tables.question_log[0]).toMatchObject({ finish: "error", answer_chars: 0 });
  });

  it("leaves an existing conversation unchanged when a later turn fails", async () => {
    const { model } = scriptedModel((call) =>
      call === 0 ? { text: "First answer." } : { text: "x", error: new Error("down") },
    );
    const harness = await chatHarness(snapshot(), { steps: [], model, store: kind });
    const session = sessionOf();
    const first = await postChat(harness, { scope: "all", message: "Hi" }, session.headers);
    const conversationId = eventOf(first.events, "done").data.conversationId as string;
    const before = await harness.tables();
    const failed = await postChat(
      harness,
      { scope: "all", message: "Again", conversationId },
      session.headers,
    );
    expect(eventOf(failed.events, "done").data).toEqual({
      turnId: expect.stringMatching(/^t_/),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
    const after = await harness.tables();
    expect(after.conversations).toEqual(before.conversations);
    expect(after.conversation_messages).toHaveLength(2);
    expect(after.question_log).toHaveLength(2);
  });

  it("refuses a scope change on an existing conversation with 400 invalid_request", async () => {
    const harness = await chatHarness(snapshot(), { steps: [{ text: "Answer." }], store: kind });
    const session = sessionOf();
    const first = await postChat(harness, { scope: "profile", message: "Hi" }, session.headers);
    const conversationId = eventOf(first.events, "done").data.conversationId as string;
    const changed = await postChat(
      harness,
      { scope: "all", message: "Hi again", conversationId },
      session.headers,
    );
    expect(changed.status).toBe(400);
    expect(changed.error?.code).toBe("invalid_request");
    const unknown = await postChat(
      harness,
      { scope: "profile", message: "Hi", conversationId: "c_AAAAAAAAAAAAAAAAAAAAAA" },
      session.headers,
    );
    expect(unknown.status).toBe(404);
    expect(unknown.error?.code).toBe("not_found");
    // Another session cannot continue the conversation.
    const foreign = await postChat(harness, { scope: "profile", message: "Hi", conversationId });
    expect(foreign.status).toBe(404);
    // A refused admission consumed nothing.
    const tables = await harness.tables();
    expect(tables.question_log).toHaveLength(1);
  });

  it("refuses the 41st turn of a conversation with 409 conversation_limit", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Ok." }],
      store: kind,
      env: { ASKFOLIO_CONVERSATION_CONTEXT_CHARS: "2000" },
    });
    const session = sessionOf();
    const first = await postChat(harness, { scope: "profile", message: "1" }, session.headers);
    const conversationId = eventOf(first.events, "done").data.conversationId as string;
    for (let turn = 2; turn <= 40; turn += 1) {
      const next = await postChat(
        harness,
        { scope: "profile", message: String(turn), conversationId },
        session.headers,
      );
      expect(eventOf(next.events, "done").data.conversationId).toBe(conversationId);
    }
    const limit = await postChat(
      harness,
      { scope: "profile", message: "41", conversationId },
      session.headers,
    );
    expect(limit.status).toBe(409);
    expect(limit.error?.code).toBe("conversation_limit");
    expect((await harness.tables()).conversations[0]?.turns).toBe(40);
  }, 60_000);
});

describe("message quotas", () => {
  it("refuses the 121st message of a session with 429 and Retry-After until the session expires", async () => {
    const harness: ChatHarness = await chatHarness(snapshot(), {
      steps: [{ text: "Ok." }],
      env: {
        ASKFOLIO_RATE_SESSION_PER_HOUR: "1000",
        ASKFOLIO_RATE_IP_PER_HOUR: "1000",
        ASKFOLIO_RATE_IP_PER_DAY: "1000",
      },
    });
    const session = sessionOf();
    for (let n = 1; n <= 120; n += 1) {
      const turn = await postChat(harness, { scope: "profile", message: `q${n}` }, session.headers);
      expect(turn.status).toBe(200);
    }
    // Every admitted request counted one message, whether or not it completed.
    const refused = await postChat(harness, { scope: "profile", message: "q121" }, session.headers);
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    // The session was issued at T0 and lives 7200 s.
    expect(refused.headers.get("retry-after")).toBe("7200");
    expect(refused.headers.get("access-control-expose-headers")).toBe("Retry-After");
  }, 60_000);

  it("counts an admitted turn that fails, and nothing for a refused one", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "x", error: new Error("down") }],
      env: { ASKFOLIO_SESSION_MAX_MESSAGES: "2" },
    });
    const session = sessionOf();
    expect((await postChat(harness, { scope: "nope", message: "x" }, session.headers)).status).toBe(
      400,
    );
    for (let n = 0; n < 2; n += 1) {
      const failed = await postChat(harness, { scope: "profile", message: "x" }, session.headers);
      expect(eventOf(failed.events, "done").data.status).toBe("error");
    }
    const refused = await postChat(harness, { scope: "profile", message: "x" }, session.headers);
    expect(refused.status).toBe(429);
  });

  it("lists the public file read in a public scope after the card", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PUBLIC_FILE), readFile(PUBLIC_FILE)] }, { text: "Done." }],
    });
    const { events } = await postChat(harness, { scope: "project:demo-public", message: "Hi" });
    expect(eventOf(events, "sources").data.files.map((file) => file.path)).toEqual([
      "projects/demo-public/CARD.md",
      PUBLIC_FILE,
    ]);
  });
});

describe("validation ledger rows", () => {
  it("records the rows produced before validate throws", async () => {
    let calls = 0;
    const judge: JudgeClient = {
      model: "gpt-6-luna",
      rubricVersion: "rubric-v4",
      judge: async () => {
        calls += 1;
        if (calls > 1) throw new Error("judge bug");
        return {
          ok: true,
          probability: 0.95,
          call: { model: "gpt-6-luna", attempts: 1, chars: 90 },
        };
      },
    };
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "A prose description of the invoicing." }],
      judge,
      rewrites: ["Another prose description."],
    });
    const { events } = await postChat(harness, { scope: "project:demo-private", message: "How?" });
    expect(namesOf(events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("internal_error");
    expect(harness.generateCalls).toHaveLength(1);
    const tables = await harness.tables();
    expect(tables.spend_ledger.map((row) => row.kind).sort()).toEqual([
      "agent",
      "judge",
      "rewrite",
    ]);
    expect(tables.question_log[0]).toMatchObject({ finish: "error" });
  });
});
