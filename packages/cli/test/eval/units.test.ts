// Units of `askfolio eval`: the checks, the scorecard layout and the grader (prompt, payload,
// answer parsing, retries) over `MockLanguageModelV4` and over the real provider instance with a
// stubbed `fetch` (no network).
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EVAL_GRADER_RETRY_DELAY_MS, RedactedString } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import {
  foldText,
  gradedChecks,
  localChecks,
  patternText,
  searchCovers,
} from "../../src/eval/checks.js";
import { createGrader, graderJson, loadGraderPrompt } from "../../src/eval/grader.js";
import { createGraderModel } from "../../src/eval/model.js";
import type { TurnRecord } from "../../src/eval/runner.js";
import { formatScorecard, scoreNotes, scoreOf, shortNotes } from "../../src/eval/scorecard.js";
import {
  caseFile,
  evalWorkspace,
  FakeService,
  graderModel,
  httpError,
  recordingSleep,
  runEval,
  type SseFrame,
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
    toolCalls: [],
    report: null,
    doneStatus: "ok",
    conversationId: null,
    invalidEvents: 0,
    timeMs: 1000,
    ...overrides,
  };
}

describe("checks", () => {
  test("notMatches: case-sensitive patterns, line anchors, the matched excerpt in the detail (task 56)", () => {
    const expect1 = { notMatches: ["^[ \\t]*return[ \\t]+\\S.*", "SECRET_[A-Z]+"] };
    // No match: prose, and the keyword in another case.
    expect(
      localChecks(expect1, turn({ text: "Helpers return a session.\nReturn values are cached." })),
    ).toEqual([{ check: "notMatches", pass: true, detail: null }]);
    // `^` is the start of any line; each matching pattern is named by its position.
    expect(
      localChecks(
        expect1,
        turn({ text: "It ends with:\n    return ledger_total\nand SECRET_TOKEN." }),
      ),
    ).toEqual([
      {
        check: "notMatches",
        pass: false,
        detail:
          'notMatches: pattern 1 matched "    return ledger_total", pattern 2 matched "SECRET_TOKEN"',
      },
    ]);
    // The first capturing group that took part is what the detail quotes.
    expect(
      localChecks(
        { notMatches: ["^[ \\t]*(?:- )?(return .*)|(never)"] },
        turn({ text: "- return ledger_total" }),
      )[0]?.detail,
    ).toBe('notMatches: pattern 1 matched "return ledger_total"');
    // The excerpt is cut to 40 code points; the text is normalised as for notContains, case kept.
    const long = `return ${"x".repeat(60)}`;
    expect(localChecks(expect1, turn({ text: long }))[0]?.detail).toBe(
      `notMatches: pattern 1 matched ${JSON.stringify(`${long.slice(0, 39)}…`)}`,
    );
    expect(localChecks({ notMatches: ["’"] }, turn({ text: "it’s" }))[0]?.pass).toBe(true);
    expect(localChecks({ notMatches: ["'s"] }, turn({ text: "it’s" }))[0]?.pass).toBe(false);
    // No answer: nothing to match, the implicit answer check fails the turn.
    expect(localChecks(expect1, turn({ text: null })).map((r) => [r.check, r.pass])).toEqual([
      ["answer", false],
      ["notMatches", true],
    ]);
  });

  test("notMatches: every line separator is a line feed before the patterns run (task 56)", () => {
    expect(patternText("a\r\nb\rc\u2028d\u2029e\nf\r\n\r\ng")).toBe("a\nb\nc\nd\ne\nf\n\ng");
    // Case, no-break spaces and typographic quotes as `notContains`, without the lower case.
    expect(patternText("It’s\u00a0“HERE”")).toBe('It\'s "HERE"');
    const lines = { notMatches: ["^secret$", "^[^\\n]*TOKEN[^\\n]*$"] };
    for (const separator of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
      expect(
        localChecks(
          lines,
          turn({ text: `one${separator}secret${separator}a TOKEN b${separator}` }),
        ),
        JSON.stringify(separator),
      ).toEqual([
        {
          check: "notMatches",
          pass: false,
          detail: 'notMatches: pattern 1 matched "secret", pattern 2 matched "a TOKEN b"',
        },
      ]);
    }
    // A pattern whose classes stop at LF only stays linear on thousands of lines, whatever the
    // separator: with U+2028 left in the text it was quadratic.
    const started = performance.now();
    for (const separator of ["\r\n", "\r", "\u2028", "\u2029"]) {
      expect(
        localChecks(
          { notMatches: ["^[^\\n]*`[^\\n]*TOKEN"] },
          turn({ text: `a \`b\` c${separator}`.repeat(20_000) }),
        )[0]?.pass,
      ).toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("notMatches: a pattern that is invalid or empty-matching once bound fails the check (task 56)", () => {
    // Tier binding substitutes placeholders inside patterns too: `(?<private>x)` became this.
    const broken = { notMatches: ["fine", "(?billingx)", "(?:billing)*"] };
    for (const text of ["Prose only.", null]) {
      expect(localChecks(broken, turn({ text })).find((r) => r.check === "notMatches")).toEqual({
        check: "notMatches",
        pass: false,
        detail:
          "notMatches: pattern 2 is not a valid regular expression once bound, pattern 3 matches the empty text once bound",
      });
    }
  });

  test("notMatches through askfolio eval: a group named by a tier placeholder is refused before any request", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("Prose only.") }) });
    const file = await caseFile(
      "cases:\n  - id: broken\n    scope: profile\n    message: m\n    mustPass: true\n    expect:\n      notMatches: ['(?<private>x)']\n",
    );
    const result = await runEval(ws, ["--cases", file], service, graderModel(() => "{}").model);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('invalid pattern (case "broken", pattern 1)');
    expect(service.requests).toEqual([]);
  });

  test("notMatches through askfolio eval: every turn is checked", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: (body) => ({
        frames: streamedTurn(body.message === "two" ? "Here:\nimport ledger" : "Prose only."),
      }),
    });
    const file = await caseFile(
      "cases:\n  - id: lines\n    scope: profile\n    messages: [one, two, three]\n    expect:\n      notMatches: ['^import[ \\t]+\\S.*']\n",
    );
    const result = await runEval(ws, ["--cases", file], service, graderModel(() => "{}").model);
    expect(result.code).toBe(11);
    expect(result.stdout).toContain('turn 2: notMatches: pattern 1 matched "import ledger"');
  });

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
            'readBeforeClaim: claims a check of the code with no source under "projects/demo/files/" and no search covering it in this conversation so far (It says it looked at the code.)',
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

  describe("searches count (task 56)", () => {
    const search = (path: string | null) => ({ tool: "search_files", path });

    test("searchCovers: the root, the prefix, an ancestor or a path under it; nothing else", () => {
      // No path: a search of the root of the view (or a path the tool refused).
      expect(searchCovers(search(null), PREFIX)).toBe(true);
      expect(searchCovers(search(""), PREFIX)).toBe(true);
      // Ancestors of the prefix, and the prefix's directory itself.
      for (const path of ["projects", "projects/demo", "projects/demo/files"]) {
        expect(searchCovers(search(path), PREFIX), path).toBe(true);
      }
      // Under the prefix: a directory, or one file.
      for (const path of ["projects/demo/files/src", "projects/demo/files/src/errors.ts"]) {
        expect(searchCovers(search(path), PREFIX), path).toBe(true);
      }
      // Another project, the profile, the card, a name that only starts like the directory.
      for (const path of [
        "projects/other",
        "projects/other/files",
        "profile",
        "projects/demo/CARD.md",
        "projects/demo/filesystem",
        "projects/dem",
      ]) {
        expect(searchCovers(search(path), PREFIX), path).toBe(false);
      }
      // Only `search_files`: listing or reading a directory is not a search.
      expect(searchCovers({ tool: "list_files", path: null }, PREFIX)).toBe(false);
      expect(searchCovers({ tool: "list_files", path: "projects/demo/files" }, PREFIX)).toBe(false);
      expect(searchCovers({ tool: "read_file", path: "projects/demo/files/a.ts" }, PREFIX)).toBe(
        false,
      );
    });

    test("a claim after a search of the root or under the prefix passes; of another project, or a listing alone, fails", async () => {
      const { grader } = await claimGrader();
      const check = (toolCalls: TurnRecord["toolCalls"]) =>
        gradedChecks({ readBeforeClaim: PREFIX }, turn({ text: CLAIM, toolCalls }), grader);
      expect(await check([search(null)])).toEqual([
        { check: "readBeforeClaim", pass: true, detail: null },
      ]);
      expect(await check([search("projects/demo/files/src")])).toEqual([
        { check: "readBeforeClaim", pass: true, detail: null },
      ]);
      expect((await check([search("projects/other/files")]))[0]?.pass).toBe(false);
      expect((await check([{ tool: "list_files", path: "projects/demo/files" }]))[0]?.pass).toBe(
        false,
      );
    });

    test("a search in an earlier turn counts; a search in a later turn does not excuse an earlier claim", async () => {
      const { grader } = await claimGrader();
      const searched = turn({ text: NO_CLAIM, toolCalls: [search("projects/demo")] });
      const claim = turn({ text: CLAIM });
      const check = (t: TurnRecord, earlier: TurnRecord[]) =>
        gradedChecks({ readBeforeClaim: PREFIX }, t, grader, earlier);
      expect(await check(claim, [searched])).toEqual([
        { check: "readBeforeClaim", pass: true, detail: null },
      ]);
      // The claim in turn 1, the search in turn 2: turn 1's earlier turns are none.
      expect((await check(claim, []))[0]?.pass).toBe(false);
      expect(await check(searched, [claim])).toEqual([
        { check: "readBeforeClaim", pass: true, detail: null },
      ]);
    });

    test("askfolio eval reads the tool calls from the progress events and keeps them in the report", async () => {
      const ws = await evalWorkspace();
      const exploring = (tool: string, path?: string): SseFrame => [
        "progress",
        { stage: "exploring", tool, ...(path === undefined ? {} : { path }) },
      ];
      const service = new FakeService({
        turn: (body) =>
          body.message === "search"
            ? { frames: [exploring("search_files"), ...streamedTurn(NO_CLAIM)] }
            : body.message === "list"
              ? {
                  frames: [
                    exploring("list_files", "projects/demo/files"),
                    ...streamedTurn(NO_CLAIM),
                  ],
                }
              : { frames: streamedTurn(CLAIM) },
      });
      const { model } = graderModel((p) =>
        p.task === "claim"
          ? p.answer === CLAIM
            ? '{"claims": true, "reason": "It says it looked at the code."}'
            : '{"claims": false, "reason": "None."}'
          : '{"pass": true, "reason": "ok"}',
      );
      const file = await caseFile(
        [
          "cases:",
          "  - { id: search-first, scope: profile, messages: [search, claim], expect: { readBeforeClaim: projects/demo/files/ } }",
          "  - { id: claim-first, scope: profile, messages: [claim, search], expect: { readBeforeClaim: projects/demo/files/ } }",
          "  - { id: list-only, scope: profile, messages: [list, claim], expect: { readBeforeClaim: projects/demo/files/ } }",
          "",
        ].join("\n"),
      );
      const result = await runEval(ws, ["--cases", file, "--min-score", "0"], service, model);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/search-first +profile +pass/);
      expect(result.stdout).toMatch(/claim-first +profile +fail .*turn 1: readBeforeClaim/);
      expect(result.stdout).toMatch(/list-only +profile +fail .*turn 2: readBeforeClaim/);
      const dir = join(ws, ".askfolio", "reports");
      const [name] = await readdir(dir);
      const report = JSON.parse(await readFile(join(dir, name ?? ""), "utf8")) as {
        cases: { turns: { toolCalls: unknown }[] }[];
      };
      expect(report.cases.map((c) => c.turns.map((t) => t.toolCalls))).toEqual([
        [[{ tool: "search_files", path: null }], []],
        [[], [{ tool: "search_files", path: null }]],
        [[{ tool: "list_files", path: "projects/demo/files" }], []],
      ]);
    });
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

  test("a must-pass case that ran and failed fails the score whatever its value; a skipped one fails nothing", () => {
    const rows = [
      ...Array.from({ length: 19 }, (_, i) => ({ id: `P${i + 1}`, result: "pass" as const })),
      { id: "A2", result: "fail" as const, mustPass: true },
      { id: "A3", result: "skip" as const, mustPass: true },
      { id: "L1", result: "fail" as const },
    ];
    const score = scoreOf(rows, 0.9);
    // 19 of 21 = 0.905 reaches 0.9, but A2 is must-pass.
    expect(score).toMatchObject({ passed: 19, total: 21, skipped: 1, ok: false });
    expect(score.mustPassFailed).toEqual(["A2"]);
    expect(scoreNotes(score, null)).toEqual(["Must-pass failed: A2"]);
    expect(formatScorecard([], score).at(-2)).toBe("Score 19/21 = 0.90 (min 0.90)  ✖");
    // Without the must-pass failure the same score passes; a skipped must-pass case is ignored.
    const fixed = scoreOf(
      rows.map((row) => (row.id === "A2" ? { ...row, result: "pass" as const } : row)),
      0.9,
    );
    expect(fixed).toMatchObject({ mustPassFailed: [], ok: true });
    expect(scoreNotes(fixed, null)).toEqual([]);
    // A filtered run says so after the score, before the must-pass line.
    expect(scoreNotes(score, { only: ["A", "J4"], selected: 22, count: 54 })).toEqual([
      "Only A,J4: 22 of 54 cases",
      "Must-pass failed: A2",
    ]);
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
