// The development option that logs rejected candidates (docs/05 §5.5, docs/06 §9,
// docs/10 §2.8; AGENTS.md rules 5, 6, 7, 9, 11). What it proves: (1) off, no log line holds a
// candidate's text; (2) on in development, each rejected candidate of a chat turn has its line with
// its cause, a delivered candidate and a job-offer turn have none; (3) the configuration refuses it
// in production (config.test.ts and config-startup.test.ts); (4) the outcome of a turn is the same
// on and off. The judge is the in-memory fake, the model the scripted mock: no network.
import type { Scope } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { createLogger, REDACTED } from "../../src/logger.js";
import { createValidationLayer, REFUSAL_TEXTS } from "../../src/validation/index.js";
import { asAgentModel } from "../agent/helpers.js";
import { chatHarness, eventOf, postChat } from "../chat/helpers.js";
import { devConfig, LogCapture } from "../helpers.js";
import {
  evidenceSteps,
  jobOfferHarness,
  PRIVATE_FILE as OFFER_PRIVATE_FILE,
  OFFER_TEXT,
  phaseA,
  phaseC,
  postText,
  TEXT_MARKER,
} from "../job-offer/helpers.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  fakeJudge,
  type JudgeAnswer,
  layerOf,
  PRIVATE_FILE,
  type RewriteScript,
  runTurn,
  turnAndRewriteModel,
  validateInputOf,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

const ON = { ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true" } as const;
const MESSAGE = "How does the tariff engine work?";
const TURN = Object.freeze({
  requestId: "req-0b7e5c2a",
  turnId: "t_4f1d9a",
  conversationId: "c_8e2b71",
});
const EVENT = "validation_candidate_rejected";

// Invented answers about an invented private project; each carries a marker to look for.
const PROSE = "The tariff engine prices each meter reading by its band. MARKER-PROSE-71";
const FENCED =
  "Here it is:\n```ts\nexport function bandPrice(reading) { return 0; }\n```\nMARKER-FENCE-72";
const PARA_ONE = "The tariff engine reads the meter bands at startup. MARKER-PARA-ONE-73";
const PARA_TWO = "It calls `bandPrice(reading, tariff)` per reading. MARKER-PARA-TWO-74";
const TWO_PARAGRAPHS = `${PARA_ONE}\n\n${PARA_TWO}`;
const TOO_MANY = Array.from({ length: 41 }, (_, i) => `Point ${i} MARKER-CAP-75.`).join("\n\n");
const REWRITE_1 = "The engine groups readings by band and prices them. MARKER-REWRITE-76";
const REWRITE_2 = "Readings are priced per band, then summed. MARKER-REWRITE-77";
const MARKERS = /MARKER-(PROSE|FENCE|PARA-ONE|PARA-TWO|CAP|REWRITE)-\d+/;

async function turnWith(options: {
  readonly candidate: string;
  readonly rewrites?: readonly RewriteScript[];
  readonly scope?: Scope;
}) {
  const models = turnAndRewriteModel(
    [
      { toolCalls: [{ toolName: "read_file", input: { path: PRIVATE_FILE } }] },
      { text: options.candidate },
    ],
    options.rewrites ?? [REWRITE_1],
  );
  const run = await runTurn(models.model, snapshot(), options.scope ?? "all", MESSAGE);
  return {
    ...models,
    input: validateInputOf(run, MESSAGE, { rejectedCandidateLog: TURN }),
  };
}

/** One validation of a fresh turn, with the option on or off. */
async function validated(
  scenario: {
    readonly candidate: string;
    readonly judge: readonly JudgeAnswer[] | ((text: string, n: number) => JudgeAnswer);
    readonly rewrites?: readonly RewriteScript[];
  },
  env: Record<string, string> = {},
) {
  const turn = await turnWith(scenario);
  const judge = fakeJudge(scenario.judge);
  const { layer, logs } = layerOf(turn.model, judge.client, env);
  const outcome = await layer.validate(turn.input);
  return { outcome, logs, judge, turn };
}

/** The `validation_finished` line without its timestamp. */
function finishedLine(logs: LogCapture): Record<string, unknown> {
  const [line] = logs.events("validation_finished");
  const { time: _time, ...rest } = line ?? {};
  return rest;
}

describe("off (the default)", () => {
  it("is off by default", () => {
    expect(devConfig().debugLogRejectedCandidates).toBe(false);
  });

  it("logs no candidate text on a turn rejected by the judge, rewritten and delivered", async () => {
    const { outcome, logs } = await validated({
      candidate: TWO_PARAGRAPHS,
      judge: (text) => (text === PARA_TWO ? 0.9 : 0.05),
    });
    expect(outcome).toMatchObject({ text: REWRITE_1, validation: "rewritten", rewrites: 1 });
    expect(logs.events(EVENT)).toEqual([]);
    expect(logs.events("validation_finished")).toHaveLength(1);
    for (const line of logs.lines) expect(line).not.toMatch(MARKERS);
  });

  it("logs no candidate text on a hard flag, nor on the refusal after the paragraph cap", async () => {
    const fenced = await validated({ candidate: FENCED, judge: [0.05] });
    expect(fenced.outcome.validation).toBe("rewritten");
    const capped = await validated({
      candidate: TOO_MANY,
      judge: [0.9],
      rewrites: [REWRITE_1, REWRITE_2],
    });
    expect(capped.outcome.validation).toBe("refused");
    for (const { logs } of [fenced, capped]) {
      expect(logs.events(EVENT)).toEqual([]);
      for (const line of logs.lines) expect(line).not.toMatch(MARKERS);
    }
  });
});

describe("on, in development", () => {
  it("logs a hard-flag rejection with its flags and the text; the delivered rewrite has no line", async () => {
    const { outcome, logs, judge } = await validated({ candidate: FENCED, judge: [0.05] }, ON);
    expect(outcome).toMatchObject({ text: REWRITE_1, validation: "rewritten" });
    // The hard flag skipped the judge: only the rewrite was judged.
    expect(judge.texts).toEqual([REWRITE_1]);
    const lines = logs.events(EVENT);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatchObject({
      level: "info",
      ...TURN,
      candidate: 0,
      cause: "hard_flags",
      candidateText: FENCED,
    });
    expect(line?.hardFlags).toContain("fenced_code");
    expect(line?.softFlags).toEqual(expect.any(Array));
    expect(line).not.toHaveProperty("judgeRejected");
    expect(line).not.toHaveProperty("judgeProbability");
    expect(logs.text()).not.toContain("MARKER-REWRITE-76");
  });

  it("logs a judge rejection of the whole candidate with the probability that rejected", async () => {
    const { outcome, logs } = await validated(
      { candidate: PROSE, judge: (text) => (text === PROSE ? 0.83 : 0.05) },
      ON,
    );
    expect(outcome.validation).toBe("rewritten");
    expect(logs.events(EVENT)).toEqual([
      expect.objectContaining({
        ...TURN,
        candidate: 0,
        cause: "judge",
        hardFlags: [],
        softFlags: [],
        judgeProbability: 0.83,
        judgeRejected: { part: "whole", probability: 0.83 },
        candidateText: PROSE,
      }),
    ]);
  });

  it("logs a judge rejection of one paragraph: its index, its text, its probability, and the soft flags", async () => {
    const { outcome, logs } = await validated(
      { candidate: TWO_PARAGRAPHS, judge: (text) => (text === PARA_TWO ? 0.91 : 0.05) },
      ON,
    );
    expect(outcome.validation).toBe("rewritten");
    expect(logs.events(EVENT)).toEqual([
      expect.objectContaining({
        candidate: 0,
        cause: "judge",
        hardFlags: [],
        softFlags: ["inline_code_punctuation"],
        judgeProbability: 0.91,
        judgeRejected: { part: "paragraph", paragraph: 1, probability: 0.91, text: PARA_TWO },
        candidateText: TWO_PARAGRAPHS,
      }),
    ]);
  });

  it("logs a candidate over the paragraph cap, judged by no call", async () => {
    const { outcome, logs, judge } = await validated({ candidate: TOO_MANY, judge: [0.05] }, ON);
    expect(outcome.validation).toBe("rewritten");
    expect(judge.texts).toEqual([REWRITE_1]);
    const [line] = logs.events(EVENT);
    expect(line).toMatchObject({
      candidate: 0,
      cause: "paragraph_cap",
      paragraphs: 41,
      candidateText: TOO_MANY,
    });
    expect(line).not.toHaveProperty("judgeRejected");
  });

  it("logs each of the three candidates of a refused turn, indexed 0, 1 and 2", async () => {
    const { outcome, logs } = await validated(
      { candidate: PROSE, judge: [0.9, 0.8, 0.7], rewrites: [REWRITE_1, REWRITE_2] },
      ON,
    );
    expect(outcome).toMatchObject({ text: REFUSAL_TEXTS.en, validation: "refused", rewrites: 2 });
    const lines = logs.events(EVENT);
    expect(
      lines.map((line) => [line.candidate, line.judgeProbability, line.candidateText]),
    ).toEqual([
      [0, 0.9, PROSE],
      [1, 0.8, REWRITE_1],
      [2, 0.7, REWRITE_2],
    ]);
    // The lines come before the turn's `validation_finished`, which holds no text.
    const events = logs.records().map((record) => record.event);
    expect(events.lastIndexOf(EVENT)).toBeLessThan(events.indexOf("validation_finished"));
    expect(JSON.stringify(logs.events("validation_finished"))).not.toMatch(MARKERS);
  });

  it("logs nothing for a candidate delivered at once, nor on a judge failure", async () => {
    const passed = await validated({ candidate: PROSE, judge: [0.05] }, ON);
    expect(passed.outcome.validation).toBe("passed");
    const failed = await validated({ candidate: PROSE, judge: [{ failure: "timeout" }] }, ON);
    expect(failed.outcome.judgeVerdict).toBe("error_refused");
    for (const { logs } of [passed, failed]) {
      expect(logs.events(EVENT)).toEqual([]);
      for (const line of logs.lines) expect(line).not.toMatch(MARKERS);
    }
  });

  it("logs nothing when the caller names no turn (null or absent)", async () => {
    for (const rejectedCandidateLog of [null, undefined]) {
      const turn = await turnWith({ candidate: FENCED });
      const { layer, logs } = layerOf(turn.model, fakeJudge([0.05]).client, ON);
      const { rejectedCandidateLog: _named, ...unnamed } = turn.input;
      const outcome = await layer.validate(
        rejectedCandidateLog === null ? { ...unnamed, rejectedCandidateLog } : unnamed,
      );
      expect(outcome.validation).toBe("rewritten");
      expect(logs.events(EVENT)).toEqual([]);
      for (const line of logs.lines) expect(line).not.toMatch(MARKERS);
    }
  });

  it("logs nothing when the configuration says production, even with the option set", async () => {
    const turn = await turnWith({ candidate: FENCED });
    const logs = new LogCapture();
    const layer = createValidationLayer({
      // The configuration refuses this pair; the layer checks the environment again.
      config: { ...devConfig(ON), env: "production" },
      model: asAgentModel(turn.model),
      judge: fakeJudge([0.05]).client,
      clock: () => 0,
      logger: createLogger("debug", logs),
    });
    expect((await layer.validate(turn.input)).validation).toBe("rewritten");
    expect(logs.events(EVENT)).toEqual([]);
  });
});

describe("the outcome is the same on and off", () => {
  const scenarios = {
    "passed at once": { candidate: PROSE, judge: [0.05] },
    "a hard flag, then the rewrite": { candidate: FENCED, judge: [0.05] },
    "a paragraph rejected, then the rewrite": {
      candidate: TWO_PARAGRAPHS,
      judge: (text: string) => (text === PARA_TWO ? 0.91 : 0.05),
    },
    "the paragraph cap, then the rewrite": { candidate: TOO_MANY, judge: [0.05] },
    "three rejections, then the refusal": {
      candidate: PROSE,
      judge: [0.9, 0.8, 0.7],
      rewrites: [REWRITE_1, REWRITE_2],
    },
    "a judge failure": { candidate: PROSE, judge: [{ failure: "http_error", status: 500 }] },
  } satisfies Record<string, Parameters<typeof validated>[0]>;

  for (const [name, scenario] of Object.entries(scenarios)) {
    it(name, async () => {
      const off = await validated(scenario);
      const on = await validated(scenario, ON);
      expect(on.outcome).toEqual(off.outcome);
      expect(on.judge.texts).toEqual(off.judge.texts);
      expect(on.turn.generateCalls.map((call) => call.prompt)).toEqual(
        off.turn.generateCalls.map((call) => call.prompt),
      );
      expect(finishedLine(on.logs)).toEqual(finishedLine(off.logs));
      // Off, the only difference: no rejected-candidate line.
      const rest = on.logs.records().filter((record) => record.event !== EVENT);
      expect(rest.map((record) => record.event)).toEqual(
        off.logs.records().map((record) => record.event),
      );
    });
  }
});

describe("the logger", () => {
  it("keeps the candidate's text and still redacts what it redacts", () => {
    const logs = new LogCapture();
    const logger = createLogger("info", logs);
    logger.info(
      {
        event: EVENT,
        candidateText: "const secret = 1; MARKER-PROSE-71",
        judgeRejected: { part: "paragraph", text: "token = 2 MARKER-PARA-TWO-74", token: "tok-1" },
        apiKey: "sk-invented-0001",
        nested: { authorization: "Bearer invented" },
      },
      "a rejected candidate",
    );
    const [line] = logs.records();
    expect(line?.candidateText).toBe("const secret = 1; MARKER-PROSE-71");
    expect(line?.judgeRejected).toEqual({
      part: "paragraph",
      text: "token = 2 MARKER-PARA-TWO-74",
      token: REDACTED,
    });
    expect(line?.apiKey).toBe(REDACTED);
    expect(line?.nested).toEqual({ authorization: REDACTED });
  });
});

describe("the chat route", () => {
  const steps = [{ text: PROSE }];

  it("writes one line per rejection, matched to the turn, and the text nowhere else", async () => {
    const harness = await chatHarness(snapshot(), {
      steps,
      judge: (text) => (text === PROSE ? 0.9 : 0.05),
      rewrites: [REWRITE_1],
      env: ON,
      logValidation: true,
    });
    const response = await postChat(harness, { scope: "project:demo-private", message: MESSAGE });
    expect(eventOf(response.events, "message").data).toMatchObject({
      text: REWRITE_1,
      validation: "rewritten",
    });
    const done = eventOf(response.events, "done").data;
    const [request] = harness.log.events("request");
    const [chatTurn] = harness.log.events("chat_turn");
    expect(harness.log.events(EVENT)).toEqual([
      expect.objectContaining({
        requestId: request?.requestId,
        turnId: done.turnId,
        conversationId: done.conversationId,
        candidate: 0,
        cause: "judge",
        judgeProbability: 0.9,
        candidateText: PROSE,
      }),
    ]);
    expect(chatTurn).toMatchObject({ requestId: request?.requestId, turnId: done.turnId });
    // Only that line holds the rejected candidate: not the stream, the store, or another line.
    expect(response.raw).not.toContain("MARKER-PROSE-71");
    expect(JSON.stringify(await harness.tables())).not.toContain("MARKER-PROSE-71");
    const others = harness.log.records().filter((record) => record.event !== EVENT);
    expect(JSON.stringify(others)).not.toContain("MARKER-PROSE-71");
  });

  it("writes no line for a candidate delivered at once", async () => {
    const harness = await chatHarness(snapshot(), {
      steps,
      judge: [0.05],
      env: ON,
      logValidation: true,
    });
    const response = await postChat(harness, { scope: "project:demo-private", message: MESSAGE });
    expect(eventOf(response.events, "message").data.validation).toBe("passed");
    expect(harness.log.events("validation_finished")).toHaveLength(1);
    expect(harness.log.events(EVENT)).toEqual([]);
  });

  it("writes no candidate text with the option off", async () => {
    const harness = await chatHarness(snapshot(), {
      steps,
      judge: (text) => (text === PROSE ? 0.9 : 0.05),
      rewrites: [REWRITE_1],
      logValidation: true,
    });
    const response = await postChat(harness, { scope: "project:demo-private", message: MESSAGE });
    expect(eventOf(response.events, "message").data.validation).toBe("rewritten");
    expect(harness.log.events("validation_finished")).toHaveLength(1);
    expect(harness.log.events(EVENT)).toEqual([]);
    expect(harness.log.text()).not.toMatch(MARKERS);
  });
});

describe("the job-offer route", () => {
  const privateDraft = () =>
    phaseC({
      requirements: [
        {
          requirement: "Five years of Node.js and TypeScript",
          importance: "must",
          match: "strong",
          evidence: [
            {
              projectId: "demo-private",
              description: "The billing engine computes invoice totals.",
              files: [OFFER_PRIVATE_FILE],
            },
          ],
        },
      ],
    });

  it("writes no line for a rejected report, even with the option on (rule 9)", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      steps: evidenceSteps(OFFER_PRIVATE_FILE),
      generations: [phaseA(), privateDraft(), privateDraft(), privateDraft()],
      judge: [0.95],
      env: ON,
      logValidation: true,
    });
    const response = await postText(harness, OFFER_TEXT);
    expect(eventOf(response.events, "message").data).toMatchObject({ validation: "refused" });
    // The validation layer logged the turn, and wrote no candidate.
    expect(harness.log.events("validation_finished")).toEqual([
      expect.objectContaining({ judgeVerdict: "refused", rewrites: 2 }),
    ]);
    expect(harness.log.events(EVENT)).toEqual([]);
    expect(harness.log.text()).not.toContain("billing engine computes invoice totals");
    expect(harness.log.text()).not.toContain(TEXT_MARKER);
  });
});
