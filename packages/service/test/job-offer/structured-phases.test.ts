// Phases A and C at their output cap, and what the log says when a phase needs more than one call
// (task 25a; docs/09-job-offer-analysis.md §4.3; S83 (b), (k)): an answer cut at the cap that does
// not parse, empty or truncated, is a length failure retried once at
// `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS` without the repair note, from the first call or from
// the repair, once per phase; a complete answer of the wrong shape gets the repair note. Every call
// is a ledger row (rule 12), and the log lines carry finish reasons, counts and issue paths, never
// the offer or the answer (rule 9). Over the scripted mock model and a `MemoryStateStore`.
import {
  JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
  JOB_OFFER_LOGGED_ISSUE_MAX_CHARS,
  JOB_OFFER_LOGGED_ISSUES_MAX,
  JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  loggedIssues,
  PHASE_C_NOTE,
  PhaseASchema,
  parseErrorOffset,
  parseModelJson,
} from "../../src/job-offer/phases.js";
import { useAgentSnapshot } from "../agent/helpers.js";
import { eventOf, shapeOf } from "../chat/helpers.js";
import {
  evidenceSteps,
  jobOfferHarness,
  PRIVATE_FILE,
  phaseA,
  phaseC,
  postText,
  TEXT_MARKER,
} from "./helpers.js";

const snapshot = useAgentSnapshot();

const CAP = JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS;
const LARGER = JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS;

/** A marker inside the model's answers: it must never reach a log line. */
const ANSWER_MARKER = "MARMOTQUARTZ5150";

/** A phase C answer cut at the cap: the start of a valid report, not parseable. */
function truncated(): { text: string; finishReason: "length" } {
  const full = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
  return { text: full.slice(0, Math.floor(full.length * 0.6)), finishReason: "length" };
}

/** The user-role texts of a recorded `doGenerate` call. */
function userTexts(prompt: unknown): string[] {
  const texts: string[] = [];
  for (const message of prompt as { role: string; content: unknown }[]) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of message.content as { type: string; text?: string }[]) {
      if (part.type === "text" && part.text !== undefined) texts.push(part.text);
    }
  }
  return texts;
}

const REPAIR = /^\[Runtime\] Your previous answer is not a valid JSON object/;

type LoggedAttempt = {
  kind: string;
  maxOutputTokens: number;
  finishReason: string | null;
  outputTokens: number;
  issues?: string[];
};

function attemptsOf(record: Record<string, unknown> | undefined): LoggedAttempt[] {
  return (record?.attempts ?? []) as LoggedAttempt[];
}

const RESULT_SHAPE = [
  "progress:exploring",
  "progress:exploring",
  "progress:writing",
  "result",
  "sources",
  "done",
];

describe("a phase C answer cut at its output cap", () => {
  it("is a length failure when it is truncated, not empty: retried at the larger cap, without the repair note", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), truncated(), phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(eventOf(response.events, "done").data.status).toBe("ok");
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, CAP, LARGER]);
    // The retry sends the same messages again: phase C's note, no assistant answer, no repair.
    const retry = harness.generateCalls[2]?.prompt as { role: string }[];
    expect(userTexts(retry).at(-1)).toBe(PHASE_C_NOTE);
    expect(retry).toHaveLength(
      (harness.generateCalls[1]?.prompt as unknown[] | undefined)?.length ?? -1,
    );
    expect(userTexts(retry).some((text) => REPAIR.test(text))).toBe(false);
    // Phase A, the two phase B steps, the two phase C calls: one ledger row each.
    expect(harness.tables().spend_ledger).toHaveLength(5);
    expect(harness.log.events("job_offer_failed")).toEqual([]);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(retried).toMatchObject({ phase: "report", ok: true, failure: null });
    expect(attemptsOf(retried)).toEqual([
      expect.objectContaining({
        kind: "first",
        maxOutputTokens: CAP,
        finishReason: "length",
        issues: [
          expect.stringMatching(
            /^the JSON does not parse at character \d+ of \d+ \(in requirements\.0\): the object is not complete/,
          ),
        ],
      }),
      expect.objectContaining({
        kind: "length_retry",
        maxOutputTokens: LARGER,
        finishReason: "stop",
      }),
    ]);
    expect(attemptsOf(retried)[1]).not.toHaveProperty("issues");
  });

  it("from the repair escalates too: the repair is sent again at the larger cap", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), "This is not JSON.", truncated(), phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([
      4000,
      CAP,
      CAP,
      LARGER,
    ]);
    expect(userTexts(harness.generateCalls[2]?.prompt).at(-1)).toMatch(REPAIR);
    // The length retry of the repair: the repair's messages, unchanged.
    expect(harness.generateCalls[3]?.prompt).toEqual(harness.generateCalls[2]?.prompt);
    expect(harness.tables().spend_ledger).toHaveLength(6);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(attemptsOf(retried).map((attempt) => [attempt.kind, attempt.finishReason])).toEqual([
      ["first", "stop"],
      ["repair", "length"],
      ["length_retry", "stop"],
    ]);
  });

  it("is a length failure again after the larger cap: service_unavailable, every call a ledger row", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), truncated(), truncated()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual([
      "progress:exploring",
      "progress:exploring",
      "progress:writing",
      "error",
      "done",
    ]);
    expect(eventOf(response.events, "error").data.code).toBe("service_unavailable");
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, CAP, LARGER]);
    expect(harness.tables().spend_ledger).toHaveLength(5);
    expect(harness.tables().question_log[0]).toMatchObject({ finish: "error", steps: 5 });
    const [failed] = harness.log.events("job_offer_failed");
    expect(failed).toMatchObject({
      phase: "report",
      failure: "length",
      errorClass: null,
      finishReason: "length",
      issues: [
        expect.stringMatching(
          /^the JSON does not parse at character \d+ of \d+ \(in requirements\.0\): the object is not complete/,
        ),
      ],
    });
    expect(attemptsOf(failed).map((attempt) => attempt.kind)).toEqual(["first", "length_retry"]);
    // The phase that stopped the analysis is logged once, as `job_offer_failed`.
    expect(harness.log.events("job_offer_phase_retried")).toEqual([]);
  });

  it("escalates once per phase: a repair cut after a length retry ends the phase as length", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), truncated(), "This is not JSON.", truncated()],
    });
    const response = await postText(harness);
    expect(eventOf(response.events, "error").data.code).toBe("service_unavailable");
    // The repair keeps the larger cap the length retry reached.
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([
      4000,
      CAP,
      LARGER,
      LARGER,
    ]);
    expect(userTexts(harness.generateCalls[3]?.prompt).at(-1)).toMatch(REPAIR);
    expect(harness.tables().spend_ledger).toHaveLength(6);
    const [failed] = harness.log.events("job_offer_failed");
    expect(failed).toMatchObject({ phase: "report", failure: "length", finishReason: "length" });
    expect(attemptsOf(failed).map((attempt) => attempt.kind)).toEqual([
      "first",
      "length_retry",
      "repair",
    ]);
  });

  it("is accepted when it still passes its schema", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), { text: phaseC(), finishReason: "length" }],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(harness.generateCalls).toHaveLength(2);
    expect(harness.log.events("job_offer_phase_retried")).toEqual([]);
  });
});

describe("a phase C answer of the wrong shape", () => {
  it("gets the repair note at the same cap; the log lists issue paths and rules, never the answer or the offer", async () => {
    const tooLong = phaseC({ summary: `${ANSWER_MARKER} ${"x".repeat(900)}` });
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), tooLong, JSON.stringify({ language: ANSWER_MARKER })],
    });
    const response = await postText(harness);
    expect(eventOf(response.events, "error").data.code).toBe("internal_error");
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, CAP, CAP]);
    expect(userTexts(harness.generateCalls[2]?.prompt).at(-1)).toMatch(REPAIR);
    expect(harness.tables().spend_ledger).toHaveLength(5);
    const [failed] = harness.log.events("job_offer_failed");
    expect(failed).toMatchObject({ phase: "report", failure: "schema", finishReason: "stop" });
    const attempts = attemptsOf(failed);
    expect(attempts.map((attempt) => attempt.kind)).toEqual(["first", "repair"]);
    expect(attempts[0]?.issues).toEqual([
      "summary: Too big: expected string to have <=800 characters",
    ]);
    const paths = ((failed?.issues ?? []) as string[]).map((issue) => issue.split(":")[0]);
    expect(paths).toEqual(["language", "summary", "requirements", "gaps", "questionsForCandidate"]);
    expect(failed?.issues).toEqual(attempts[1]?.issues);
    const logged = harness.log.text();
    expect(logged).not.toContain(ANSWER_MARKER);
    expect(logged).not.toContain(TEXT_MARKER);
    expect(logged).not.toContain("xxxxxxxxxx");
  });
});

describe("phase A at its output cap", () => {
  it("retries a truncated phase A answer at the larger cap too", async () => {
    const full = phaseA();
    const harness = await jobOfferHarness(snapshot(), {
      generations: [{ text: full.slice(0, 40), finishReason: "length" }, full, phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, LARGER, CAP]);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(retried).toMatchObject({ phase: "requirements", ok: true });
  });
});

describe("a repeated phase C after a rejection", () => {
  it("retries a cut answer at the larger cap and logs the rewrite's calls", async () => {
    const privateDraft = () =>
      phaseC({
        requirements: [
          {
            requirement: "Five years of Node.js and TypeScript",
            importance: "must",
            match: "strong",
            evidence: [
              { projectId: "demo-private", description: "The billing engine computes totals." },
            ],
          },
        ],
      });
    const harness = await jobOfferHarness(snapshot(), {
      steps: evidenceSteps(PRIVATE_FILE),
      generations: [
        phaseA(),
        privateDraft(),
        { text: privateDraft().slice(0, 80), finishReason: "length" },
        privateDraft(),
      ],
      judge: [0.95, 0.05],
    });
    const response = await postText(harness);
    expect(eventOf(response.events, "done").data.status).toBe("ok");
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([
      4000,
      CAP,
      CAP,
      LARGER,
    ]);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(retried).toMatchObject({ phase: "report_rewrite", ok: true });
    expect(harness.tables().spend_ledger.filter((row) => row.kind === "job_offer")).toHaveLength(6);
  });
});

describe("issues as the log lists them", () => {
  it("caps their number and length", () => {
    const issues = Array.from(
      { length: 14 },
      (_, i) => `requirements.${i}.evidence: ${"y".repeat(300)}`,
    );
    const logged = loggedIssues(issues);
    expect(logged).toHaveLength(JOB_OFFER_LOGGED_ISSUES_MAX);
    for (const issue of logged) {
      expect(issue.length).toBeLessThanOrEqual(JOB_OFFER_LOGGED_ISSUE_MAX_CHARS);
    }
    expect(loggedIssues(["summary: Required"])).toEqual(["summary: Required"]);
  });

  it("never quotes the answer's own keys or values", () => {
    const parsed = parseModelJson(
      JSON.stringify({ count: ANSWER_MARKER, [ANSWER_MARKER]: 1 }),
      z.strictObject({ count: z.number() }),
    );
    expect(parsed.ok).toBe(false);
    const issues = parsed.ok ? [] : parsed.issues;
    expect(issues).toEqual([
      "count: Invalid input: expected number, received string",
      "object: unrecognized keys",
    ]);
    expect(issues.join("\n")).not.toContain(ANSWER_MARKER);
  });

  it("locates a JSON that does not parse by offset only, also when the parser names no position", () => {
    const json = `{"language":"en","summary":${ANSWER_MARKER}}`;
    // V8's message for this input quotes it and names no position or line.
    let message = "";
    try {
      JSON.parse(json);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(ANSWER_MARKER.slice(0, 6));
    expect(message).not.toMatch(/position|line \d+ column/);
    const parsed = parseModelJson(json, PhaseASchema);
    expect(parsed).toMatchObject({
      ok: false,
      issues: [`the JSON does not parse at character 27 of ${json.length} (in summary)`],
    });
    expect(JSON.stringify(parsed)).not.toContain(ANSWER_MARKER.slice(0, 6));
    // A truncated literal and a stray character inside a nested array, by bisection too.
    expect(parseErrorOffset('{"a":[1,2,tru}', "Unexpected token")).toBe(13);
    expect(parseErrorOffset('{"a":[1,2,x]}', "Unexpected token")).toBe(10);
  });

  it("reads the position, or else the line and column, that a parser message names", () => {
    expect(parseErrorOffset('{"a":1,}', "Expected property name in JSON at position 7")).toBe(7);
    expect(parseErrorOffset('{\n"a":x}', "Unexpected token at line 2 column 5")).toBe(6);
    expect(parseErrorOffset('{"a":1}', "at position 999")).toBe(7);
  });
});

describe("the reasoning effort (D29)", () => {
  it("reaches every model call of an analysis: phases A and C, and phase B's tool loop", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), phaseC()],
      env: { ASKFOLIO_LLM_REASONING_EFFORT: "low" },
    });
    const response = await postText(harness);
    expect(eventOf(response.events, "done").data.status).toBe("ok");
    expect(harness.generateCalls).toHaveLength(2);
    expect(harness.streamCalls.length).toBeGreaterThan(0);
    for (const call of [...harness.generateCalls, ...harness.streamCalls]) {
      expect(call.providerOptions?.askfolio).toMatchObject({ reasoningEffort: "low" });
    }
  });

  it("sends none when ASKFOLIO_LLM_REASONING_EFFORT is unset", async () => {
    const harness = await jobOfferHarness(snapshot(), { generations: [phaseA(), phaseC()] });
    await postText(harness);
    for (const call of [...harness.generateCalls, ...harness.streamCalls]) {
      expect(call.providerOptions?.askfolio).not.toHaveProperty("reasoningEffort");
    }
  });
});
