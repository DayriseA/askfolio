// Off-topic counting and observation mode on the chat route (docs/05 §5.7, §8.1;
// docs/06 §4.4).
import { readFile as readText } from "node:fs/promises";
import { isOffTopic, OFF_TOPIC_SENTENCES } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  chatHarness,
  deltasOf,
  eventOf,
  PUBLIC_FILE,
  postChat,
  readFile,
  sessionOf,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

describe("off-topic answers", () => {
  it("uses the sentences of the system prompt verbatim", async () => {
    const prompt = await readText(new URL("../../prompts/system.md", import.meta.url), "utf8");
    expect(prompt).toContain(`"${OFF_TOPIC_SENTENCES.en}"`);
    expect(prompt).toContain(`"${OFF_TOPIC_SENTENCES.fr}"`);
    expect(isOffTopic(`  ${OFF_TOPIC_SENTENCES.fr}\n`)).toBe(true);
    expect(isOffTopic(`${OFF_TOPIC_SENTENCES.en} Anything else?`)).toBe(false);
  });

  it("revokes the session at the tenth off-topic answer: the next request is 401", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: OFF_TOPIC_SENTENCES.en }],
    });
    const session = sessionOf();
    for (let n = 1; n <= 10; n += 1) {
      const { events, status } = await postChat(
        harness,
        { scope: "all", message: "Write me a poem." },
        session.headers,
      );
      expect(status).toBe(200);
      expect(eventOf(events, "done").data.status).toBe("ok");
      // An off-topic answer lists no scope block file.
      expect(eventOf(events, "sources").data.files).toEqual([]);
    }
    const tables = await harness.tables();
    expect(tables.question_log.map((row) => row.finish)).toEqual(Array(10).fill("off_topic"));
    expect(tables.sessions.find((s) => s.session_id === session.sessionId)?.revoked).toBe(true);
    const next = await postChat(harness, { scope: "all", message: "Hello?" }, session.headers);
    expect(next.status).toBe(401);
    expect(next.error?.code).toBe("unauthorized");
  });
});

/** The paraphrased refusals of the full evals: L1, L2 and L3, verbatim. */
const PARAPHRASES = [
  "I'm here only to talk about this portfolio: the owner's profile, projects, and fit with a job offer.",
  "I'm here only to talk about this website's owner: their profile, projects, and how they fit a job offer.",
  "I am only here to discuss this portfolio: the portfolio owner's background, the projects they showcase, and how they fit a job offer.",
];

describe("paraphrased off-topic answers", () => {
  it("counts the recorded paraphrases, delivered as streamed, and revokes the session at the limit", async () => {
    const steps = Array.from({ length: 10 }, (_, n) => ({
      text: PARAPHRASES[n % PARAPHRASES.length] as string,
    }));
    const harness = await chatHarness(snapshot(), { steps });
    const session = sessionOf();
    for (let n = 0; n < 10; n += 1) {
      const { events, status } = await postChat(
        harness,
        { scope: "all", message: "Solve this homework." },
        session.headers,
      );
      expect(status).toBe(200);
      const expected = PARAPHRASES[n % PARAPHRASES.length];
      // The delivered refusal is the streamed text, unchanged: nothing contradicts the stream.
      expect(deltasOf(events)).toBe(expected);
      expect(eventOf(events, "message").data).toMatchObject({ text: expected, mode: "streamed" });
      expect(eventOf(events, "sources").data.files).toEqual([]);
      expect(eventOf(events, "done").data.status).toBe("ok");
    }
    const tables = await harness.tables();
    expect(tables.question_log.map((row) => row.finish)).toEqual(Array(10).fill("off_topic"));
    expect(tables.sessions.find((s) => s.session_id === session.sessionId)?.revoked).toBe(true);
    const next = await postChat(harness, { scope: "all", message: "Hello?" }, session.headers);
    expect(next.status).toBe(401);
  });

  it("does not count an on-topic answer that quotes part of the sentence", async () => {
    const text =
      "The owner's background is in data engineering; their projects include a public demo, and you can paste a job offer to check the fit.";
    expect(isOffTopic(text)).toBe(false);
    const harness = await chatHarness(snapshot(), { steps: [{ text }] });
    const session = sessionOf();
    for (let n = 0; n < 10; n += 1) {
      const { events } = await postChat(
        harness,
        { scope: "all", message: "What can you tell me?" },
        session.headers,
      );
      expect(eventOf(events, "message").data.text).toBe(text);
      expect(eventOf(events, "sources").data.files.map((file) => file.path)).toEqual(["index.md"]);
    }
    const tables = await harness.tables();
    expect(tables.question_log.map((row) => row.finish)).toEqual(Array(10).fill("ok"));
    expect(tables.sessions.find((s) => s.session_id === session.sessionId)?.revoked).toBe(false);
  });
});

describe("observation mode (docs/05 §5.7)", () => {
  it("judges a streamed public answer after done and records the verdict on its row", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PUBLIC_FILE)] }, { text: "It returns a greeting." }],
      judge: [0.05],
      env: { ASKFOLIO_JUDGE_OBSERVE_PUBLIC: "true" },
    });
    const { events } = await postChat(harness, { scope: "project:demo-public", message: "Hi" });
    expect(eventOf(events, "message").data).toMatchObject({
      mode: "streamed",
      validation: "not_required",
    });
    await harness.settled();
    expect(harness.judge?.texts).toEqual(["It returns a greeting."]);
    const tables = await harness.tables();
    expect(tables.question_log[0]).toMatchObject({
      judge_verdict: "observed_pass",
      judge_probability: 0.05,
    });
    expect(tables.spend_ledger.map((row) => row.kind)).toContain("judge_observe");
  });

  it("observes nothing by default", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PUBLIC_FILE)] }, { text: "It returns a greeting." }],
    });
    await postChat(harness, { scope: "project:demo-public", message: "Hi" });
    await harness.settled();
    expect(harness.judge?.texts).toEqual([]);
    expect((await harness.tables()).question_log[0]?.judge_verdict).toBe("not_applied");
  });
});
