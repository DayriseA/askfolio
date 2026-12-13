// A structured phase of the job-offer analysis (docs/09-job-offer-analysis.md §4.3): the calls of
// `runStructuredPhase` over the scripted mock model, and how `parseModelJson` reads a phase answer.
//
// - An answer cut at its output cap that does not parse, empty or truncated, is a length failure
//   sent again once at `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS` without the repair note, from the
//   first call or from the repair, once per phase.
// - An answer that ends with `stop` before its object closed is sent again with the same messages;
//   a second one gets the repair without the answer.
// - Any other answer that does not pass gets the repair note, which names the likely mistake and
//   the field. A valid object followed by more text is accepted (docs/09: text around the object
//   is ignored); two objects that both pass are refused.
//
// Every call reaches `onCall`, the ledger row of rule 12, and what the attempts record holds
// classes, counts and schema key names, never a character of the answer (rule 9).
import {
  JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
  JOB_OFFER_LOGGED_ISSUE_MAX_CHARS,
  JOB_OFFER_LOGGED_ISSUES_MAX,
  JOB_OFFER_PHASE_MAX_CALLS,
  JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS,
  JobOfferReportDraftSchema,
} from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ModelCallRecord } from "../../src/agent/cost.js";
import { buildInstructions } from "../../src/agent/prompts.js";
import {
  INCOMPLETE_REPAIR_NOTE,
  loggedIssues,
  PHASE_C_NOTE,
  PhaseASchema,
  parseErrorOffset,
  parseModelJson,
  runStructuredPhase,
  TWO_OBJECTS_ISSUE,
  topLevelObjects,
} from "../../src/job-offer/phases.js";
import { devConfig } from "../helpers.js";
import { useFixtureSnapshot, viewOf } from "../tools/helpers.js";
import { type RewriteScript, turnAndRewriteModel } from "../validation/helpers.js";
import {
  ANSWER_MARKER,
  draft,
  phaseC,
  REPAIR,
  truncated,
  unescapedQuote,
  userTexts,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

const CAP = JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS;
const LARGER = JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS;

const INSTRUCTIONS = buildInstructions({ version: "v", text: "S1" }, "<scope>");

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

const PHASE_A_VALUE = {
  language: "en",
  summary: "Role.",
  requirements: [{ requirement: "Go", importance: "must" }],
};

/** Phase C run to its end over `generations`: its result, the model calls and the ledger records. */
async function reportPhase(generations: readonly RewriteScript[]) {
  const { model, generateCalls } = turnAndRewriteModel([], generations);
  const calls: ModelCallRecord[] = [];
  const result = await runStructuredPhase(
    { config: devConfig(), model },
    {
      view: viewOf(snapshot(), "all"),
      instructions: INSTRUCTIONS,
      messages: [{ role: "user", content: PHASE_C_NOTE }],
      maxOutputTokens: CAP,
      schema: JobOfferReportDraftSchema,
      remainingMs: () => 60_000,
      onCall: (call) => {
        calls.push(call);
      },
    },
  );
  return {
    result,
    calls,
    generateCalls,
    caps: generateCalls.map((call) => call.maxOutputTokens),
    kinds: result.attempts.map((attempt) => attempt.kind),
  };
}

describe("a phase answer cut at its output cap", () => {
  it("is a length failure when it is truncated or empty: sent again at the larger cap, without the repair note", async () => {
    for (const first of [truncated(), { text: "", finishReason: "length" as const }]) {
      const { result, calls, generateCalls, caps } = await reportPhase([first, phaseC()]);
      expect(result).toMatchObject({ ok: true, value: draft() });
      expect(caps).toEqual([CAP, LARGER]);
      // The retry sends the same messages again: the phase's note, no assistant answer, no repair.
      const retry = generateCalls[1]?.prompt;
      expect(userTexts(retry).at(-1)).toBe(PHASE_C_NOTE);
      expect(retry).toEqual(generateCalls[0]?.prompt);
      expect(userTexts(retry).some((text) => REPAIR.test(text))).toBe(false);
      expect(calls).toHaveLength(2);
      expect(result.attempts).toEqual([
        expect.objectContaining({ kind: "first", maxOutputTokens: CAP, finishReason: "length" }),
        expect.objectContaining({
          kind: "length_retry",
          maxOutputTokens: LARGER,
          finishReason: "stop",
        }),
      ]);
      expect(result.attempts[1]).not.toHaveProperty("issues");
    }
    const { result } = await reportPhase([truncated(), phaseC()]);
    expect(result.attempts[0]?.issues).toEqual([
      expect.stringMatching(
        /^the JSON does not parse at character \d+ of \d+ \(in requirements\.0\): the object is not complete/,
      ),
    ]);
  });

  it("from the repair escalates too: the repair is sent again at the larger cap", async () => {
    const { result, calls, generateCalls, caps } = await reportPhase([
      "This is not JSON.",
      truncated(),
      phaseC(),
    ]);
    expect(result.ok).toBe(true);
    expect(caps).toEqual([CAP, CAP, LARGER]);
    expect(userTexts(generateCalls[1]?.prompt).at(-1)).toMatch(REPAIR);
    // The length retry of the repair: the repair's messages, unchanged.
    expect(generateCalls[2]?.prompt).toEqual(generateCalls[1]?.prompt);
    expect(calls).toHaveLength(3);
    expect(result.attempts.map((attempt) => [attempt.kind, attempt.finishReason])).toEqual([
      ["first", "stop"],
      ["repair", "length"],
      ["length_retry", "stop"],
    ]);
  });

  it("is a length failure again after the larger cap: the phase ends as length", async () => {
    for (const answer of [truncated(), { text: "", finishReason: "length" as const }]) {
      const { result, calls, caps, kinds } = await reportPhase([answer, answer]);
      expect(result).toMatchObject({ ok: false, failure: "length" });
      expect(caps).toEqual([CAP, LARGER]);
      expect(calls).toHaveLength(2);
      expect(kinds).toEqual(["first", "length_retry"]);
    }
  });

  it("escalates once per phase: a repair cut after a length retry ends the phase as length", async () => {
    const { result, calls, generateCalls, caps, kinds } = await reportPhase([
      truncated(),
      "This is not JSON.",
      truncated(),
    ]);
    expect(result).toMatchObject({ ok: false, failure: "length" });
    // The repair keeps the larger cap the length retry reached.
    expect(caps).toEqual([CAP, LARGER, LARGER]);
    expect(userTexts(generateCalls[2]?.prompt).at(-1)).toMatch(REPAIR);
    expect(calls).toHaveLength(3);
    expect(kinds).toEqual(["first", "length_retry", "repair"]);
  });

  it("is accepted when it still passes its schema", async () => {
    const { result, calls } = await reportPhase([{ text: phaseC(), finishReason: "length" }]);
    expect(result).toMatchObject({ ok: true, value: draft() });
    expect(calls).toHaveLength(1);
    expect(result.attempts).toHaveLength(1);
  });
});

describe("a phase answer that ends with stop and does not parse", () => {
  it("gets the repair, not the retry, for one stray quote: the parser names the mistake", async () => {
    const answer = strayQuote();
    const parsed = parseModelJson(answer, JobOfferReportDraftSchema);
    expect(parsed.ok || [parsed.incomplete, parsed.diagnosis?.objects]).toEqual([false, 0]);
    const { result, calls, generateCalls, kinds } = await reportPhase([answer, phaseC()]);
    expect(result.ok).toBe(true);
    const repair = userTexts(generateCalls[1]?.prompt).at(-1) ?? "";
    expect(repair).toMatch(REPAIR);
    expect(repair).toContain("(in requirements.0.requirement)");
    expect(repair).toContain("a double quote that is not escaped");
    expect(repair).not.toContain(ANSWER_MARKER);
    expect(calls).toHaveLength(2);
    expect(kinds).toEqual(["first", "repair"]);
    expect(result.attempts[0]).toMatchObject({
      parse: { at: "letter", previous: "quote", path: "requirements.0.requirement", objects: 0 },
    });
    expect(JSON.stringify(result.attempts)).not.toContain(ANSWER_MARKER);
  });

  it("repairs an answer with two passing reports, naming the issue only", async () => {
    const { result, calls, generateCalls } = await reportPhase([
      `${phaseC({ summary: `One (${ANSWER_MARKER}).` })}
${phaseC()}`,
      phaseC(),
    ]);
    expect(result.ok).toBe(true);
    const repair = userTexts(generateCalls[1]?.prompt).at(-1) ?? "";
    expect(repair).toMatch(REPAIR);
    expect(repair).toContain(TWO_OBJECTS_ISSUE);
    expect(calls).toHaveLength(2);
    expect(result.attempts).toEqual([
      expect.objectContaining({ kind: "first", issues: [TWO_OBJECTS_ISSUE] }),
      expect.objectContaining({ kind: "repair" }),
    ]);
    expect(JSON.stringify(result.attempts)).not.toContain(ANSWER_MARKER);
  });

  it("retries an answer that stopped before its object closed: same messages, same cap, no repair", async () => {
    // The live shape: a reasoning model that ends with stop after its reasoning, with no
    // text, or in the middle of the object.
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    for (const first of ["", cut.slice(0, Math.floor(cut.length / 2))]) {
      const { result, calls, generateCalls, caps, kinds } = await reportPhase([first, phaseC()]);
      expect(result.ok).toBe(true);
      expect(caps).toEqual([CAP, CAP]);
      const [firstCall, retry] = [generateCalls[0], generateCalls[1]];
      expect(retry?.prompt).toEqual(firstCall?.prompt);
      expect(userTexts(retry?.prompt).some((text) => REPAIR.test(text))).toBe(false);
      expect(calls).toHaveLength(2);
      expect(kinds).toEqual(["first", "retry"]);
      expect(result.attempts[0]).toMatchObject({ finishReason: "stop" });
      expect(JSON.stringify(result.attempts)).not.toContain(ANSWER_MARKER);
    }
  });

  it("repairs a second cut answer without sending it back; a third ends the phase as schema", async () => {
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    const half = cut.slice(0, Math.floor(cut.length / 2));
    const passes = await reportPhase([half, "", phaseC()]);
    expect(passes.result.ok).toBe(true);
    const repair = passes.generateCalls[2]?.prompt as { role: string }[];
    expect(userTexts(repair).at(-1)).toBe(INCOMPLETE_REPAIR_NOTE);
    // The phase's messages and the note: no assistant answer was added.
    expect(repair).toHaveLength(
      ((passes.generateCalls[0]?.prompt as unknown[] | undefined)?.length ?? -1) + 1,
    );
    expect(JSON.stringify(repair)).not.toContain(ANSWER_MARKER);
    expect(passes.calls).toHaveLength(3);

    const fails = await reportPhase([half, "", half]);
    expect(fails.result).toMatchObject({ ok: false, failure: "schema" });
    expect(fails.generateCalls).toHaveLength(JOB_OFFER_PHASE_MAX_CALLS);
    expect(fails.calls).toHaveLength(JOB_OFFER_PHASE_MAX_CALLS);
    expect(fails.kinds).toEqual(["first", "retry", "repair"]);
    expect(fails.result.attempts[0]).toMatchObject({ parse: { at: "end", objects: 0 } });
    expect(fails.result.attempts[1]).toMatchObject({ issues: ["no JSON object"] });
    expect(JSON.stringify(fails.result)).not.toContain(ANSWER_MARKER);
  });

  it("retries a repair that stopped before its object closed, within the three calls of the phase", async () => {
    // A shape seen live: a first answer that does not parse, then a repair cut short with stop.
    const cut = phaseC({ summary: `A backend role (${ANSWER_MARKER}).` });
    const { result, calls, generateCalls, kinds } = await reportPhase([
      unescapedQuote(),
      cut.slice(0, Math.floor(cut.length / 2)),
      phaseC(),
    ]);
    expect(result.ok).toBe(true);
    // The retry sends the repair's messages again.
    expect(generateCalls[2]?.prompt).toEqual(generateCalls[1]?.prompt);
    expect(calls).toHaveLength(3);
    expect(kinds).toEqual(["first", "repair", "retry"]);
    expect(result.attempts[0]).toMatchObject({ parse: { at: "letter", previous: "quote" } });
    expect(result.attempts[1]).toMatchObject({ parse: { at: "end", objects: 0 } });
    expect(JSON.stringify(result.attempts)).not.toContain(ANSWER_MARKER);
  });
});

describe("parseModelJson", () => {
  it("parses a phase answer: fenced or with prose around it; reports issues without the text", () => {
    const value = {
      language: "en",
      summary: "Role.",
      requirements: [{ requirement: "Go", importance: "must" }],
    };
    expect(parseModelJson(JSON.stringify(value), PhaseASchema)).toEqual({ ok: true, value });
    expect(parseModelJson(`\`\`\`json\n${JSON.stringify(value)}\n\`\`\``, PhaseASchema).ok).toBe(
      true,
    );
    expect(parseModelJson(`Here it is: ${JSON.stringify(value)} done.`, PhaseASchema).ok).toBe(
      true,
    );
    const bad = parseModelJson(
      JSON.stringify({ ...value, language: "English SECRETWORD", requirements: [] }),
      PhaseASchema,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.issues.join(" ")).toMatch(/language/);
      expect(bad.issues.join(" ")).not.toContain("SECRETWORD");
    }
    expect(parseModelJson("{ not json SECRETWORD }", PhaseASchema)).toMatchObject({
      ok: false,
      issues: ["the JSON does not parse at character 2 of 23"],
    });
    expect(parseModelJson("no object at all", PhaseASchema)).toEqual({
      ok: false,
      issues: ["no JSON object"],
      incomplete: false,
    });
  });
});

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

  it("reads the position that a parser message names", () => {
    expect(parseErrorOffset('{"a":1,}', "Expected property name in JSON at position 7")).toBe(7);
    expect(parseErrorOffset('{"a":1}', "at position 999")).toBe(7);
  });
});
