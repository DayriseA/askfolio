// Phase answers that end with `stop` but do not parse as one JSON object (docs/09
// §4.3), in two shapes: a valid object followed by more text that holds a `}` (prose, or a second
// object that does not pass the schema), which an extraction from the first `{` to the last `}`
// would turn into a parse failure; and a syntax error inside the object, mostly a double quote
// that is not escaped. The first is accepted (docs/09: text around the object is ignored; two
// objects that both pass are refused), the second gets a repair message that names the likely
// mistake and the field. Every call is a ledger row
// (rule 12), and the log carries classes, counts and schema key names, never a character of the
// offer or the answer (rule 9). Over the scripted mock model and a `MemoryStateStore`.
import {
  JOB_OFFER_PHASE_MAX_CALLS,
  JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS,
  JobOfferReportDraftSchema,
  JobOfferReportSchema,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  INCOMPLETE_REPAIR_NOTE,
  PhaseASchema,
  parseModelJson,
  TWO_OBJECTS_ISSUE,
  topLevelObjects,
} from "../../src/job-offer/phases.js";
import { useAgentSnapshot } from "../agent/helpers.js";
import { eventOf, shapeOf } from "../chat/helpers.js";
import { draft, jobOfferHarness, phaseA, phaseC, postText, TEXT_MARKER } from "./helpers.js";

const snapshot = useAgentSnapshot();

const CAP = JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS;

/** A marker inside the model's answers: it must never reach a log line or a repair message. */
const ANSWER_MARKER = "PANGOLINSHALE8810";

const REPAIR = /^\[Runtime\] Your previous answer is not a valid JSON object/;

const RESULT_SHAPE = [
  "progress:exploring",
  "progress:exploring",
  "progress:writing",
  "result",
  "sources",
  "done",
];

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

/**
 * A phase C answer whose first requirement holds one double quote that is not escaped, the live
 * shape: the quote flips the parity of every later quote, so no object closes for a brace count.
 */
function strayQuote(): string {
  return phaseC({ summary: `A backend role (${ANSWER_MARKER}).` }).replace(
    '"requirement":"Five years',
    `"requirement":"Five "${ANSWER_MARKER} years`,
  );
}

/** A phase C answer whose first requirement holds a pair of double quotes that are not escaped. */
function unescapedQuote(): string {
  return phaseC({ summary: `A backend role (${ANSWER_MARKER}).` }).replace(
    '"requirement":"Five years',
    `"requirement":"Five "${ANSWER_MARKER}" years`,
  );
}

const PHASE_A_VALUE = {
  language: "en",
  summary: "Role.",
  requirements: [{ requirement: "Go", importance: "must" }],
};

describe("extracting the object of an answer", () => {
  it("finds the top-level objects, skipping braces inside strings; prose braces make candidates too", () => {
    const text = `Note "a {b}" first. {"a":"}{","b":{"c":1}} then {"d":"\\"}"} and {"open":`;
    const spans = topLevelObjects(text).map((span) => text.slice(span.start, span.end));
    expect(spans).toEqual(["{b}", '{"a":"}{","b":{"c":1}}', '{"d":"\\"}"}']);
  });

  it("accepts a valid object followed by text that holds braces, and says what it ignored", () => {
    const answer = `${phaseC()}\n\nNotes: the offer asks {${ANSWER_MARKER}} and more {"x": 1}.`;
    const parsed = parseModelJson(answer, JobOfferReportDraftSchema);
    expect(parsed).toEqual({
      ok: true,
      value: draft(),
      extraction: {
        fenced: false,
        before: 0,
        after: answer.length - phaseC().length,
        objects: 3,
        chosen: 0,
      },
    });
  });

  it("takes the one object that passes when another object comes with it", () => {
    // The phase A object written again before the report: the report passes, the other does not.
    const answer = `${JSON.stringify(PHASE_A_VALUE)}\n${phaseC()}`;
    const parsed = parseModelJson(answer, JobOfferReportDraftSchema);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.extraction).toMatchObject({ objects: 2, chosen: 1 });
    // A plain answer reports no extraction.
    expect(parseModelJson(phaseC(), JobOfferReportDraftSchema)).toEqual({
      ok: true,
      value: draft(),
    });
  });

  it("refuses two objects that both pass: the model answers again with one", () => {
    const parsed = parseModelJson(
      `${phaseC()}
${phaseC({ summary: "Another." })}`,
      JobOfferReportDraftSchema,
    );
    expect(parsed).toEqual({ ok: false, issues: [TWO_OBJECTS_ISSUE], incomplete: false });
  });

  it("gives the schema issues of the first object that parses when none passes", () => {
    const answer = `{"language":"${ANSWER_MARKER}"} {"summary":1}`;
    const parsed = parseModelJson(answer, PhaseASchema);
    expect(parsed.ok).toBe(false);
    const issues = parsed.ok ? [] : parsed.issues;
    expect(issues[0]).toMatch(/^language: /);
    expect(issues.join("\n")).not.toContain(ANSWER_MARKER);
  });
});

describe("a JSON that does not parse", () => {
  it("names an unescaped double quote and its field, by class and key name only", () => {
    const parsed = parseModelJson(unescapedQuote(), JobOfferReportDraftSchema);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.issues[0]).toMatch(
      /^the JSON does not parse at character \d+ of \d+ \(in requirements\.0\.requirement\): a string seems to end early, probably at a double quote that is not escaped/,
    );
    expect(parsed.diagnosis).toMatchObject({
      at: "letter",
      previous: "quote",
      inString: false,
      path: "requirements.0.requirement",
      rootEnd: null,
      fenced: false,
      before: 0,
      after: 0,
      objects: 1,
    });
    expect(JSON.stringify(parsed)).not.toContain(ANSWER_MARKER);
  });

  it("names a raw control character, an invalid escape and an object that is not complete", () => {
    const control = parseModelJson(
      `{"language":"en","summary":"Line one\u0001${ANSWER_MARKER}"}`,
      PhaseASchema,
    );
    expect(control.ok || control.diagnosis).toMatchObject({
      at: "control",
      inString: true,
      path: "summary",
    });
    expect(control.ok || control.issues[0]).toMatch(/\(in summary\): a string holds a raw line/);
    const newline = parseModelJson(`{"language":"en","summary":"One\nTwo"}`, PhaseASchema);
    expect(newline.ok || newline.issues[0]).toMatch(/raw line break or control character/);

    const badEscape = parseModelJson(
      `{"language":"en","summary":"C:\\${ANSWER_MARKER}"}`,
      PhaseASchema,
    );
    expect(badEscape.ok || badEscape.issues[0]).toMatch(
      /\(in summary\): a string holds an invalid escape/,
    );

    const open = parseModelJson(
      `{"language":"en","requirements":[{"requirement":"${ANSWER_MARKER}"}`,
      PhaseASchema,
    );
    expect(open.ok || open.diagnosis).toMatchObject({ at: "end", objects: 0 });
    expect(open.ok || open.issues[0]).toMatch(/: the object is not complete/);
    for (const result of [control, newline, badEscape, open]) {
      expect(JSON.stringify(result)).not.toContain(ANSWER_MARKER);
    }
  });

  it("never names a key the report does not have", () => {
    const parsed = parseModelJson(`{"${ANSWER_MARKER}":{"summary":"a"b"}}`, PhaseASchema);
    expect(parsed.ok || parsed.diagnosis?.path).toBe("?.summary");
    expect(JSON.stringify(parsed)).not.toContain(ANSWER_MARKER);
  });

  it("counts a fence and the text around an object that does not parse", () => {
    const parsed = parseModelJson(
      `\`\`\`json\nHere: {"language":"en",${ANSWER_MARKER}} done\n\`\`\``,
      PhaseASchema,
    );
    expect(parsed.ok || parsed.diagnosis).toMatchObject({
      fenced: true,
      before: 6,
      after: 5,
      objects: 1,
      at: "letter",
      previous: "comma",
    });
  });
});

describe("a phase C answer that ends with stop and does not parse", () => {
  it("gets the repair, not the retry, for one stray quote: the parser names the mistake", async () => {
    const answer = strayQuote();
    const parsed = parseModelJson(answer, JobOfferReportDraftSchema);
    expect(parsed.ok || [parsed.incomplete, parsed.diagnosis?.objects]).toEqual([false, 0]);
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), answer, phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    const repair = userTexts(harness.generateCalls[2]?.prompt).at(-1) ?? "";
    expect(repair).toMatch(REPAIR);
    expect(repair).toContain("(in requirements.0.requirement)");
    expect(repair).toContain("a double quote that is not escaped");
    expect(repair).not.toContain(ANSWER_MARKER);
    expect(harness.tables().spend_ledger).toHaveLength(5);
    const [retried] = harness.log.events("job_offer_phase_retried");
    const attempts = (retried?.attempts ?? []) as Record<string, unknown>[];
    expect(attempts.map((attempt) => attempt.kind)).toEqual(["first", "repair"]);
    expect(attempts[0]).toMatchObject({
      parse: { at: "letter", previous: "quote", path: "requirements.0.requirement", objects: 0 },
    });
    expect(harness.log.text()).not.toContain(ANSWER_MARKER);
  });

  it("repairs an answer with two passing reports, naming the issue only", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [
        phaseA(),
        `${phaseC({ summary: `One (${ANSWER_MARKER}).` })}
${phaseC()}`,
        phaseC(),
      ],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    const repair = userTexts(harness.generateCalls[2]?.prompt).at(-1) ?? "";
    expect(repair).toMatch(REPAIR);
    expect(repair).toContain(TWO_OBJECTS_ISSUE);
    expect(harness.tables().spend_ledger).toHaveLength(5);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(retried?.attempts).toEqual([
      expect.objectContaining({ kind: "first", issues: [TWO_OBJECTS_ISSUE] }),
      expect.objectContaining({ kind: "repair" }),
    ]);
    expect(harness.log.text()).not.toContain(ANSWER_MARKER);
  });

  it("is accepted without a repair when a valid report is followed by more text", async () => {
    const answer = `${phaseC({ summary: `A backend role (${ANSWER_MARKER}).` })}\n\nI also noted {"${ANSWER_MARKER}": "x"} in the offer.`;
    const harness = await jobOfferHarness(snapshot(), { generations: [phaseA(), answer] });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(
      JobOfferReportSchema.safeParse(eventOf(response.events, "result").data.report).success,
    ).toBe(true);
    // Phase A, phase C: no repair call. Phase A, two phase B steps, phase C: one ledger row each.
    expect(harness.generateCalls).toHaveLength(2);
    expect(harness.tables().spend_ledger).toHaveLength(4);
    expect(harness.log.events("job_offer_failed")).toEqual([]);
    expect(harness.log.events("job_offer_phase_retried")).toEqual([]);
    expect(harness.log.events("job_offer_answer_extracted")).toEqual([
      expect.objectContaining({
        phase: "report",
        kind: "first",
        fenced: false,
        before: 0,
        objects: 2,
        chosen: 0,
      }),
    ]);
    const logged = harness.log.text();
    expect(logged).not.toContain(ANSWER_MARKER);
    expect(logged).not.toContain(TEXT_MARKER);
  });

  it("gets a repair that names the unescaped quote and its field; the repair passes", async () => {
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), unescapedQuote(), phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, CAP, CAP]);
    const repair = userTexts(harness.generateCalls[2]?.prompt).at(-1) ?? "";
    expect(repair).toMatch(REPAIR);
    expect(repair).toContain("(in requirements.0.requirement)");
    expect(repair).toContain('write a double quote as \\" or use single quotes');
    expect(repair).not.toContain(ANSWER_MARKER);
    expect(harness.tables().spend_ledger).toHaveLength(5);
    const [retried] = harness.log.events("job_offer_phase_retried");
    expect(retried).toMatchObject({ phase: "report", ok: true });
    const attempts = (retried?.attempts ?? []) as Record<string, unknown>[];
    expect(attempts[0]).toMatchObject({
      kind: "first",
      finishReason: "stop",
      parse: { at: "letter", previous: "quote", path: "requirements.0.requirement" },
    });
    expect(attempts[1]).not.toHaveProperty("parse");
    const logged = harness.log.text();
    expect(logged).not.toContain(ANSWER_MARKER);
    expect(logged).not.toContain(TEXT_MARKER);
  });

  it("retries an answer that stopped before its object closed: same messages, same cap, no repair", async () => {
    // The live shape: a reasoning model that ends with stop after its reasoning, with no
    // text, or in the middle of the object.
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    for (const first of ["", cut.slice(0, Math.floor(cut.length / 2))]) {
      const harness = await jobOfferHarness(snapshot(), {
        generations: [phaseA(), first, phaseC()],
      });
      const response = await postText(harness);
      expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
      expect(harness.generateCalls.map((call) => call.maxOutputTokens)).toEqual([4000, CAP, CAP]);
      const [firstCall, retry] = [harness.generateCalls[1], harness.generateCalls[2]];
      expect(retry?.prompt).toEqual(firstCall?.prompt);
      expect(userTexts(retry?.prompt).some((text) => REPAIR.test(text))).toBe(false);
      expect(harness.tables().spend_ledger).toHaveLength(5);
      const [retried] = harness.log.events("job_offer_phase_retried");
      const attempts = (retried?.attempts ?? []) as Record<string, unknown>[];
      expect(attempts.map((attempt) => attempt.kind)).toEqual(["first", "retry"]);
      expect(attempts[0]).toMatchObject({ finishReason: "stop" });
      expect(harness.log.text()).not.toContain(ANSWER_MARKER);
    }
  });

  it("repairs a second cut answer without sending it back; a third fails closed as internal_error", async () => {
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    const half = cut.slice(0, Math.floor(cut.length / 2));
    const passes = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), half, "", phaseC()],
    });
    expect(shapeOf((await postText(passes)).events)).toEqual(RESULT_SHAPE);
    const repair = passes.generateCalls[3]?.prompt as { role: string }[];
    expect(userTexts(repair).at(-1)).toBe(INCOMPLETE_REPAIR_NOTE);
    // The phase C messages and the note: no assistant answer was added.
    expect(repair).toHaveLength(
      ((passes.generateCalls[1]?.prompt as unknown[] | undefined)?.length ?? -1) + 1,
    );
    expect(JSON.stringify(repair)).not.toContain(ANSWER_MARKER);
    expect(passes.tables().spend_ledger).toHaveLength(6);

    const fails = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), half, "", half],
    });
    const response = await postText(fails);
    expect(shapeOf(response.events)).toEqual([
      "progress:exploring",
      "progress:exploring",
      "progress:writing",
      "error",
      "done",
    ]);
    expect(eventOf(response.events, "error").data.code).toBe("internal_error");
    // Phase A, two phase B steps, three phase C calls (JOB_OFFER_PHASE_MAX_CALLS): six rows.
    expect(fails.generateCalls).toHaveLength(1 + JOB_OFFER_PHASE_MAX_CALLS);
    expect(fails.tables().spend_ledger).toHaveLength(6);
    const [failed] = fails.log.events("job_offer_failed");
    expect(failed).toMatchObject({ phase: "report", failure: "schema", finishReason: "stop" });
    const attempts = (failed?.attempts ?? []) as Record<string, unknown>[];
    expect(attempts.map((attempt) => attempt.kind)).toEqual(["first", "retry", "repair"]);
    expect(attempts[0]).toMatchObject({ parse: { at: "end", objects: 0 } });
    expect(attempts[1]).toMatchObject({ issues: ["no JSON object"] });
    const logged = fails.log.text();
    expect(logged).not.toContain(ANSWER_MARKER);
    expect(logged).not.toContain(TEXT_MARKER);
  });

  it("retries a repair that stopped before its object closed, within the three calls of the phase", async () => {
    // A shape seen live: a first answer that does not parse, then a repair cut short with stop.
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    const harness = await jobOfferHarness(snapshot(), {
      generations: [phaseA(), unescapedQuote(), cut.slice(0, Math.floor(cut.length / 2)), phaseC()],
    });
    const response = await postText(harness);
    expect(shapeOf(response.events)).toEqual(RESULT_SHAPE);
    // The retry sends the repair's messages again.
    expect(harness.generateCalls[3]?.prompt).toEqual(harness.generateCalls[2]?.prompt);
    expect(harness.tables().spend_ledger).toHaveLength(6);
    const [retried] = harness.log.events("job_offer_phase_retried");
    const attempts = (retried?.attempts ?? []) as Record<string, unknown>[];
    expect(attempts.map((attempt) => attempt.kind)).toEqual(["first", "repair", "retry"]);
    expect(attempts[0]).toMatchObject({ parse: { at: "letter", previous: "quote" } });
    expect(attempts[1]).toMatchObject({ parse: { at: "end", objects: 0 } });
    expect(harness.log.text()).not.toContain(ANSWER_MARKER);
  });
});
