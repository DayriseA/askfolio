// Units of `askfolio eval`: the checks, the scorecard layout and the grader (prompt, payload,
// answer parsing, retries) over `MockLanguageModelV4` and over the real provider instance with a
// stubbed `fetch` (no network).
import { EVAL_GRADER_RETRY_DELAY_MS, RedactedString } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { createCardModel } from "../../src/cards/llm.js";
import { foldText, gradedChecks, localChecks } from "../../src/eval/checks.js";
import { createGrader, graderJson, loadGraderPrompt } from "../../src/eval/grader.js";
import type { TurnRecord } from "../../src/eval/runner.js";
import { formatScorecard, scoreOf, shortNotes } from "../../src/eval/scorecard.js";
import { httpError, recordingSleep } from "../cards/fixture.js";
import { graderModel } from "./fixture.js";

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
    const model = createCardModel(
      {
        llmBaseUrl: "https://llm.example.test/api/v1",
        llmApiKey: new RedactedString("test-key-not-a-secret"),
        llmProviderOptions: { provider: { data_collection: "deny" } },
        cardModel: "vendor/grader",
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
