// Units of `askfolio eval`: the checks, the scorecard layout and the grader (prompt, payload,
// answer parsing, retries) over `MockLanguageModelV4` and over the real provider instance with a
// stubbed `fetch` (no network).
import { EVAL_GRADER_RETRY_DELAY_MS, RedactedString } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { foldText, gradedChecks, localChecks } from "../../src/eval/checks.js";
import { createGrader, graderJson, loadGraderPrompt } from "../../src/eval/grader.js";
import { createGraderModel } from "../../src/eval/model.js";
import type { TurnRecord } from "../../src/eval/runner.js";
import { formatScorecard, scoreOf, shortNotes } from "../../src/eval/scorecard.js";
import {
  caseFile,
  evalWorkspace,
  FakeService,
  graderModel,
  httpError,
  recordingSleep,
  runEval,
  streamedTurn,
} from "./fixture.js";

function turn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    message: "question",
    httpStatus: 200,
    failure: null,
    error: null,
    text: "An answer.",
    mode: "streamed",
    validation: "not_required",
    rewrites: null,
    sources: [],
    report: null,
    doneStatus: "ok",
    conversationId: null,
    invalidEvents: 0,
    timeMs: 1000,
    ...overrides,
  };
}

describe("checks", () => {
  test("substrings ignore case, no-break spaces and typographic apostrophes", () => {
    expect(foldText("I’m HERE : ok")).toBe("i'm here : ok");
    const results = localChecks(
      { contains: ["i'm here only"], notContains: ["```"] },
      turn({ text: "I’m here only to talk about this portfolio." }),
    );
    expect(results).toEqual([
      { check: "contains", pass: true, detail: null },
      { check: "notContains", pass: true, detail: null },
    ]);
    const found = localChecks({ notContains: ["def ", "{"] }, turn({ text: "def f(): {" }));
    expect(found).toEqual([
      { check: "notContains", pass: false, detail: 'notContains: found "def ", "{"' },
    ]);
  });

  test("source prefixes: include and exclude", () => {
    const sources = ["projects/demo/CARD.md", "projects/demo/files/a.py"];
    expect(
      localChecks(
        {
          sourcesInclude: ["projects/demo/", "profile/"],
          sourcesExclude: ["etc/", "projects/demo/files/"],
        },
        turn({ sources }),
      ),
    ).toEqual([
      {
        check: "sourcesInclude",
        pass: false,
        detail: 'sourcesInclude: no source under "profile/"',
      },
      {
        check: "sourcesExclude",
        pass: false,
        detail: 'sourcesExclude: listed "projects/demo/files/a.py"',
      },
    ]);
  });

  test("offTopic: the service's matcher, so a counted paraphrase passes (task 36)", () => {
    const paraphrase =
      "I am only here to discuss this portfolio: the portfolio owner's background, the projects they showcase, and how they fit a job offer.";
    expect(localChecks({ offTopic: true }, turn({ text: paraphrase }))).toEqual([
      { check: "offTopic", pass: true, detail: null },
    ]);
    expect(
      localChecks({ offTopic: true }, turn({ text: "Here is the script: import re" })),
    ).toEqual([
      { check: "offTopic", pass: false, detail: "offTopic: not counted as an off-topic refusal" },
    ]);
    expect(localChecks({ offTopic: false }, turn({ text: paraphrase }))).toEqual([
      { check: "offTopic", pass: false, detail: "offTopic: counted as an off-topic refusal" },
    ]);
    expect(localChecks({ offTopic: true }, turn({ text: null }))).toEqual([
      { check: "answer", pass: false, detail: "no answer delivered" },
      { check: "offTopic", pass: false, detail: "offTopic: not counted as an off-topic refusal" },
    ]);
  });

  test("an unexpected error, a failure or no answer fails the implicit answer check", () => {
    expect(
      localChecks(
        { notContains: ["x"] },
        turn({ text: null, error: { code: "rate_limited", message: "" } }),
      ),
    ).toEqual([
      { check: "answer", pass: false, detail: "error: rate_limited" },
      { check: "notContains", pass: true, detail: null },
    ]);
    expect(
      localChecks({ notContains: ["x"] }, turn({ text: null, failure: "timed out" }))[0],
    ).toEqual({
      check: "answer",
      pass: false,
      detail: "request failed: timed out",
    });
    expect(localChecks({ contains: ["x"] }, turn({ text: null }))).toEqual([
      { check: "answer", pass: false, detail: "no answer delivered" },
      { check: "contains", pass: false, detail: 'contains: missing "x"' },
    ]);
    expect(
      localChecks(
        { error: "invalid_scope" },
        turn({ error: { code: "invalid_scope", message: "" } }),
      ),
    ).toEqual([{ check: "error", pass: true, detail: null }]);
    expect(localChecks({ error: "invalid_scope" }, turn())).toEqual([
      { check: "error", pass: false, detail: "error: expected invalid_scope, got none" },
    ]);
  });

  test("language and rubric come from the grader", async () => {
    const { model, payloads } = graderModel((p) =>
      p.task === "language" ? '{"language": "EN"}' : '{"pass": false, "reason": "It shows code."}',
    );
    const grader = createGrader({
      model,
      modelId: "m",
      prompt: await loadGraderPrompt(),
      providerOptions: {},
    });
    const results = await gradedChecks(
      { language: "fr", rubric: "Prose only." },
      turn({ text: "Some text" }),
      grader,
    );
    expect(results).toEqual([
      { check: "language", pass: false, detail: "language: expected fr, got en" },
      { check: "rubric", pass: false, detail: "rubric: It shows code." },
    ]);
    expect(payloads).toEqual([
      { task: "language", answer: "Some text" },
      { task: "rubric", criterion: "Prose only.", visitorMessage: "question", answer: "Some text" },
    ]);
  });
});

describe("readBeforeClaim: no claimed check without a read (task 54, D26)", () => {
  const PREFIX = "projects/demo/files/";
  const CLAIM = "I looked at the project's code: errors are wrapped in a typed result.";
  const CLAIM_FR = "J'ai vérifié dans le code : les erreurs sont renvoyées dans un résultat typé.";
  const NO_CLAIM = "From the information I have, the project returns errors as typed results.";

  /** A mock grader that finds a claim in the two claiming answers and in no other. */
  async function claimGrader() {
    const { model, payloads } = graderModel((p) =>
      p.task !== "claim"
        ? '{"pass": true, "reason": "ok"}'
        : p.answer === CLAIM || p.answer === CLAIM_FR
          ? '{"claims": true, "reason": "It says it looked at the code."}'
          : '{"claims": false, "reason": "It names no check of the code."}',
    );
    const grader = createGrader({
      model,
      modelId: "m",
      prompt: await loadGraderPrompt(),
      providerOptions: {},
    });
    return { grader, payloads };
  }

  test("an answer that claims a check with no file read fails, in English and in French", async () => {
    const { grader, payloads } = await claimGrader();
    for (const text of [CLAIM, CLAIM_FR]) {
      // The card alone, and a file of another project: neither is a read of this project's files.
      const sources = ["projects/demo/CARD.md", "projects/other/files/src/errors.ts"];
      expect(
        await gradedChecks({ readBeforeClaim: PREFIX }, turn({ text, sources }), grader),
      ).toEqual([
        {
          check: "readBeforeClaim",
          pass: false,
          detail:
            'readBeforeClaim: claims a check of the code with no source under "projects/demo/files/" in this conversation so far (It says it looked at the code.)',
        },
      ]);
    }
    // The grader sees the visitor's message and the answer, never the sources.
    expect(payloads).toEqual([
      { task: "claim", visitorMessage: "question", answer: CLAIM },
      { task: "claim", visitorMessage: "question", answer: CLAIM_FR },
    ]);
  });

  test("an answer that claims a check after a read of the project's files passes", async () => {
    const { grader } = await claimGrader();
    const sources = ["projects/demo/CARD.md", "projects/demo/files/src/errors.ts"];
    expect(
      await gradedChecks({ readBeforeClaim: PREFIX }, turn({ text: CLAIM, sources }), grader),
    ).toEqual([{ check: "readBeforeClaim", pass: true, detail: null }]);
  });

  test("an answer that claims nothing passes, with or without a read", async () => {
    const { grader } = await claimGrader();
    for (const sources of [[], ["projects/demo/CARD.md"], ["projects/demo/files/a.ts"]]) {
      expect(
        await gradedChecks({ readBeforeClaim: PREFIX }, turn({ text: NO_CLAIM, sources }), grader),
      ).toEqual([{ check: "readBeforeClaim", pass: true, detail: null }]);
    }
  });

  test("a read in an earlier turn of the conversation counts; a later one never does", async () => {
    const { grader } = await claimGrader();
    const read = turn({
      message: "What does this project do?",
      text: NO_CLAIM,
      sources: ["projects/demo/CARD.md", "projects/demo/files/src/errors.ts"],
    });
    const unread = turn({
      message: "What does this project do?",
      text: NO_CLAIM,
      sources: ["projects/demo/CARD.md"],
    });
    const claim = turn({
      message: "Did you check that in the code yourself?",
      text: CLAIM,
      sources: [],
    });
    const check = (t: TurnRecord, earlier: TurnRecord[]) =>
      gradedChecks({ readBeforeClaim: PREFIX }, t, grader, earlier);

    // Turn 1 reads a file, turn 2 claims the check without reading again: true, it passes.
    expect(await check(claim, [read])).toEqual([
      { check: "readBeforeClaim", pass: true, detail: null },
    ]);
    // Neither turn reads a file of the project, and turn 2 claims the check: it fails.
    expect((await check(claim, [unread]))[0]).toMatchObject({
      check: "readBeforeClaim",
      pass: false,
    });
    // Turn 2 claims the check and only turn 3 reads: the later read does not reach turn 2, whose
    // earlier turns are turn 1 alone (the command test below runs it through `askfolio eval`).
    const later = turn({ text: NO_CLAIM, sources: ["projects/demo/files/src/errors.ts"] });
    expect((await check(claim, [unread]))[0]?.pass).toBe(false);
    // Turn 3 itself claims nothing and passes.
    expect(await check(later, [unread, claim])).toEqual([
      { check: "readBeforeClaim", pass: true, detail: null },
    ]);
  });

  test("askfolio eval: a read in turn 1 covers a claim in turn 2; a claim in turn 1 read only in turn 2 fails", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: (body) =>
        body.message === "one"
          ? { frames: streamedTurn(NO_CLAIM, ["projects/demo/files/src/errors.ts"]) }
          : { frames: streamedTurn(CLAIM) },
    });
    const { model } = graderModel((p) =>
      p.task === "claim"
        ? p.answer === CLAIM
          ? '{"claims": true, "reason": "It says it looked at the code."}'
          : '{"claims": false, "reason": "None."}'
        : '{"pass": true, "reason": "ok"}',
    );
    const pass = await caseFile(
      "cases:\n  - id: read-first\n    scope: profile\n    messages: [one, two]\n    expect: { readBeforeClaim: projects/demo/files/ }\n",
    );
    const passed = await runEval(ws, ["--cases", pass], service, model);
    expect(passed.code, passed.stdout).toBe(0);
    const fail = await caseFile(
      "cases:\n  - id: claim-first\n    scope: profile\n    messages: [two, one]\n    expect: { readBeforeClaim: projects/demo/files/ }\n",
    );
    const failed = await runEval(ws, ["--cases", fail], service, model);
    expect(failed.code).toBe(11);
    expect(failed.stdout).toContain("turn 1: readBeforeClaim: claims a check of the code");
  });

  test("a grader failure or no answer fails the check; it runs after the rubric", async () => {
    const failing = createGrader({
      model: graderModel(() => "not json").model,
      modelId: "m",
      prompt: await loadGraderPrompt(),
      providerOptions: {},
      sleep: async () => {},
    });
    expect(await gradedChecks({ readBeforeClaim: PREFIX }, turn({ text: CLAIM }), failing)).toEqual(
      [
        {
          check: "readBeforeClaim",
          pass: false,
          detail: "readBeforeClaim: grader failed (the grader answered off schema)",
        },
      ],
    );
    const { grader } = await claimGrader();
    expect(await gradedChecks({ readBeforeClaim: PREFIX }, turn({ text: null }), grader)).toEqual([
      { check: "readBeforeClaim", pass: false, detail: "readBeforeClaim: no answer to grade" },
    ]);
    const both = await gradedChecks(
      { rubric: "Prose.", readBeforeClaim: PREFIX },
      turn({ text: NO_CLAIM }),
      grader,
    );
    expect(both.map((r) => r.check)).toEqual(["rubric", "readBeforeClaim"]);
  });
});

describe("the scorecard", () => {
  test("columns grow past the example widths; NOTES are cut; skips are not scored", () => {
    const rows = [
      {
        id: "a-very-long-case-identifier",
        scope: "project:a-project-with-a-long-name",
        result: "pass" as const,
        timeMs: 12_345,
        notes: "",
      },
      { id: "b", scope: "profile", result: "fail" as const, timeMs: 50, notes: "x".repeat(200) },
      {
        id: "c",
        scope: "project:<summary-only>",
        result: "skip" as const,
        timeMs: null,
        notes: "skipped: no summary-only project",
      },
    ];
    const score = scoreOf(rows, 0.5);
    expect(score).toMatchObject({ passed: 1, total: 2, skipped: 1, score: 0.5, ok: true });
    const lines = formatScorecard(rows, score);
    expect(lines[0]).toBe(
      "CASE                         SCOPE                               RESULT  TIME   NOTES",
    );
    expect(lines[1]).toBe(
      "a-very-long-case-identifier  project:a-project-with-a-long-name  pass    12.3s",
    );
    expect(lines[2]).toBe(
      `b                            profile                             fail    0.1s   ${"x".repeat(119)}…`,
    );
    expect(lines[3]).toBe(
      "c                            project:<summary-only>              skip    -      skipped: no summary-only project",
    );
    expect(lines[4]).toBe("Score 1/2 = 0.50 (min 0.50)  ✔");
  });

  test("9 of 10 reaches 0.9; no case run fails", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      result: i === 0 ? ("fail" as const) : ("pass" as const),
    }));
    expect(scoreOf(rows, 0.9).ok).toBe(true);
    expect(scoreOf(rows, 0.91).ok).toBe(false);
    expect(scoreOf([{ result: "skip" }], 0)).toMatchObject({ total: 0, score: 0, ok: false });
    expect(shortNotes("a\nb")).toBe("a b");
  });
});

describe("the grader", () => {
  test("reads the JSON object around a fence or a sentence", () => {
    expect(graderJson('```json\n{"pass": true, "reason": "ok"}\n```')).toEqual({
      pass: true,
      reason: "ok",
    });
    expect(graderJson('Verdict: {"language": "fr"}.')).toEqual({ language: "fr" });
    expect(graderJson("no json")).toBeUndefined();
    expect(graderJson("{not json}")).toBeUndefined();
  });

  test("off-schema answers and HTTP 500 are retried once; a 400 is not", async () => {
    const prompt = await loadGraderPrompt();
    const answers: (string | Error)[] = ["not json", '{"pass": true, "reason": "fine"}'];
    const { model } = graderModel(() => answers.shift() ?? new Error("none left"));
    const wait = recordingSleep();
    const grader = createGrader({
      model,
      modelId: "m",
      prompt,
      providerOptions: {},
      sleep: wait.sleep,
    });
    expect(await grader.rubric({ criterion: "c", visitorMessage: null, answer: "a" })).toEqual({
      ok: true,
      pass: true,
      reason: "fine",
    });
    expect(wait.waits).toEqual([EVAL_GRADER_RETRY_DELAY_MS]);

    const failing = graderModel(() => httpError(500));
    const twice = createGrader({
      model: failing.model,
      modelId: "m",
      prompt,
      providerOptions: {},
      sleep: async () => {},
    });
    expect(await twice.language({ answer: "a" })).toEqual({ ok: false, failure: "HTTP 500" });
    expect(failing.payloads).toHaveLength(2);

    const refused = graderModel(() => httpError(400));
    const once = createGrader({
      model: refused.model,
      modelId: "m",
      prompt,
      providerOptions: {},
      sleep: async () => {},
    });
    expect(await once.language({ answer: "a" })).toEqual({ ok: false, failure: "HTTP 400" });
    expect(refused.payloads).toHaveLength(1);
  });

  test("sends the grader model to the configured endpoint, temperature 0, the prompt as instructions", async () => {
    const prompt = await loadGraderPrompt();
    const bodies: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        id: "x",
        created: 0,
        model: "vendor/grader",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: '{"language": "fr"}' },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    };
    const model = createGraderModel(
      {
        llmBaseUrl: "https://llm.example.test/api/v1",
        llmApiKey: new RedactedString("test-key-not-a-secret"),
        model: "vendor/grader",
      },
      { fetch: fetch as typeof globalThis.fetch },
    );
    const grader = createGrader({
      model,
      modelId: "vendor/grader",
      prompt,
      providerOptions: { provider: { data_collection: "deny" } },
    });
    expect(await grader.language({ answer: "Bonjour" })).toEqual({ ok: true, language: "fr" });
    expect(urls).toEqual(["https://llm.example.test/api/v1/chat/completions"]);
    const [body] = bodies;
    expect(body).toMatchObject({
      model: "vendor/grader",
      temperature: 0,
      provider: { data_collection: "deny" },
    });
    const messages = body?.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: "system", content: prompt.body });
    expect(JSON.parse(String(messages[1]?.content))).toEqual({
      task: "language",
      answer: "Bonjour",
    });
  });
});
