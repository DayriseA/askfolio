// State store errors on the chat route (docs/05 §8.5; docs/06 §13 "Input to the store"): a function error never switches to degraded mode; a forced validator
// error from `turns.finish` still writes the turn's ledger rows through `spend.record` (the
// lease's fallback); one from `turns.admit` is a pre-stream `500 internal_error`; a lone
// surrogate in the message reaches the store as U+FFFD. Over `ConvexStateStore` and the convex-test
// deployment, through the fault-injecting caller of the degraded-mode tests.

import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { scriptedModel } from "../agent/helpers.js";
import { TEST_SESSION_SECRET, testApp } from "../helpers.js";
import { degradedSetup } from "../state/degraded-harness.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import { fakeJudge } from "../validation/helpers.js";
import { chatEngineOf, eventOf, namesOf, postChat, sessionOf } from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

async function setup() {
  const degraded = degradedSetup({ ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET });
  const { model } = scriptedModel([{ text: "Jane builds tools." }]);
  const { app } = testApp({
    config: degraded.config,
    serviceState: degraded.state,
    snapshot: snapshot(),
    log: degraded.log,
    chat: await chatEngineOf(degraded.config, model, fakeJudge([0.1]).client, degraded.clock),
  });
  return { ...degraded, app };
}

describe("state store errors on the chat route", () => {
  it("a validator error from turns.finish never switches, and the ledger rows reach spend.record", async () => {
    const { app, net, state, log } = await setup();
    net.failNext("finishTurn", "validator");
    const { events } = await postChat({ app }, { scope: "profile", message: "Who is Jane?" });
    // The message was sent; the failed finish gives error, then done without a conversation.
    expect(namesOf(events)).toEqual([
      "delta",
      "delta",
      "delta",
      "message",
      "sources",
      "error",
      "done",
    ]);
    expect(eventOf(events, "error").data.code).toBe("internal_error");
    expect(eventOf(events, "done").data).toEqual({
      turnId: expect.stringMatching(/^t_/),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
    expect(state.holder.degraded).toBe(false);
    expect(log.events("state_degraded")).toEqual([]);
    expect(net.calls).toContain("recordSpend");
    const tables = await net.tables();
    expect(tables.spend_ledger).toHaveLength(1);
    expect(tables.spend_ledger[0]?.kind).toBe("agent");
    expect(tables.conversations).toEqual([]);
    expect(log.events("turn_spend_recorded_alone")).toHaveLength(1);
  });

  it("a validator error from turns.admit is a pre-stream 500 internal_error", async () => {
    const { app, net, state } = await setup();
    net.failNext("admitTurn", "validator");
    const response = await postChat({ app }, { scope: "profile", message: "Who is Jane?" });
    expect(response.status).toBe(500);
    expect(response.error?.code).toBe("internal_error");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(state.holder.degraded).toBe(false);
    expect(state.slots.inFlight()).toBe(0);
  });

  it("stores a lone surrogate of the message as U+FFFD", async () => {
    const { app, net } = await setup();
    const session = sessionOf();
    const raw = '{"scope":"profile","message":"caf\\uD800 menu"}';
    const { events } = await postChat({ app }, raw, session.headers);
    expect(eventOf(events, "done").data.conversationId).toBeDefined();
    const tables = await net.tables();
    const user = tables.conversation_messages.find((message) => message.role === "user");
    expect(user?.content).toBe("caf� menu");
    expect(tables.question_log[0]?.question).toBe("caf� menu");
  });
});
