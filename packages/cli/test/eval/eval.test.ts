// `askfolio eval` against a fake service (task 26 criteria 2 to 6): the scorecard of
// docs/07-maintainer-cli.md §2.7 (golden, from the document's own example), exit codes 0, 11 and 9,
// the `Origin` header and a new session per case, multi-turn conversations, job offers, tier
// binding and skipped cases, and the report file. The fake service replays SSE transcripts behind
// an injected `fetch`; the grader is `MockLanguageModelV4`. Nothing reaches the network.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fencedBlocks, readDoc, section } from "../docs.js";
import {
  CONVERSATION,
  caseFile,
  evalWorkspace,
  FakeService,
  graderModel,
  judgedTurn,
  passingGrader,
  runEval,
  SNAPSHOT_VERSION,
  streamedTurn,
} from "./fixture.js";

const EVAL_SECTION = section(readDoc("07-maintainer-cli.md"), "### 2.7");
const DOC_CASES = fencedBlocks(EVAL_SECTION, "yaml")[0] ?? "";
/** The scorecard block of the section: from its `CASE` header to its `Score` line. */
const DOC_SCORECARD = (() => {
  const start = EVAL_SECTION.indexOf("\nCASE ") + 1;
  const end = EVAL_SECTION.indexOf("\n", EVAL_SECTION.indexOf("\nScore ", start) + 1);
  return EVAL_SECTION.slice(start, end).split("\n");
})();

async function reportOf(ws: string): Promise<Record<string, unknown>> {
  const dir = join(ws, ".askfolio", "reports");
  const names = (await readdir(dir)).filter((name) => name.startsWith("eval-"));
  expect(names).toHaveLength(1);
  return JSON.parse(await readFile(join(dir, names[0] ?? ""), "utf8")) as Record<string, unknown>;
}

describe("the scorecard of docs/07 §2.7", () => {
  test("the document's three cases print its scorecard and exit 11", async () => {
    expect(DOC_CASES).toContain("stack-askfolio");
    expect(DOC_SCORECARD[0]?.startsWith("CASE")).toBe(true);
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: (body) => {
        if (body.scope === "project:askfolio") {
          return {
            frames: streamedTurn("It uses Convex for its state, because of its free plan.", [
              "projects/askfolio/CARD.md",
              "projects/askfolio/files/docs/02-architecture.md",
            ]),
            durationMs: 6200,
          };
        }
        if (body.scope === "project:billing-engine") {
          return {
            frames: judgedTurn("The code is private; proration is computed per day of use.", {
              rewrites: 1,
            }),
            durationMs: 9800,
          };
        }
        return { frames: streamedTurn("She speaks English and French."), durationMs: 2100 };
      },
    });
    const { model } = passingGrader("en");
    const result = await runEval(ws, ["--cases", await caseFile(DOC_CASES)], service, model);

    expect(result.code, result.stderr).toBe(11);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines.slice(0, DOC_SCORECARD.length)).toEqual(DOC_SCORECARD);
    expect(lines[DOC_SCORECARD.length]).toMatch(/^report: .*eval-20261027T101500Z\.json$/);
    expect(result.stderr).toContain("✖ eval_failed");
    expect(result.stderr).toContain("[3/3] language-fr fail 2.1s");
  });

  test("a passing set exits 0 with ✔", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: () => ({ frames: streamedTurn("Elle parle anglais et français."), durationMs: 1500 }),
    });
    const { model } = passingGrader("fr");
    const file = await caseFile(
      "cases:\n  - id: language-fr\n    scope: profile\n    message: Quelles langues parle-t-elle ?\n    expect: { language: fr }\n",
    );
    const result = await runEval(ws, ["--cases", file], service, model);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("language-fr        profile                  pass    1.5s\n");
    expect(result.stdout).toContain("Score 1/1 = 1.00 (min 0.90)  ✔\n");
  });

  test("--min-score sets the threshold; an invalid value is a usage error", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: (body) => ({
        frames: streamedTurn(body.message === "one" ? "yes" : "no"),
      }),
    });
    const file = await caseFile(
      "cases:\n  - { id: a, scope: profile, message: one, expect: { contains: [yes] } }\n  - { id: b, scope: profile, message: two, expect: { contains: [yes] } }\n",
    );
    const { model } = passingGrader();
    const half = await runEval(ws, ["--cases", file, "--min-score", "0.5"], service, model);
    expect(half.code, half.stderr).toBe(0);
    expect(half.stdout).toContain("Score 1/2 = 0.50 (min 0.50)  ✔");
    expect(half.stdout).toContain('contains: missing "yes"');
    const invalid = await runEval(ws, ["--min-score", "1.5"], service, model);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("--min-score must be a number from 0 to 1");
    const url = await runEval(ws, ["--service-url", "ftp://x"], service, model);
    expect(url.code).toBe(2);
  });
});

describe("the service", () => {
  const ONE_CASE =
    "cases:\n  - { id: a, scope: profile, message: hello, expect: { contains: [hi] } }\n";

  test("an unreachable service exits 9 before any case", async () => {
    const ws = await evalWorkspace();
    const { model, payloads } = passingGrader();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi") }) });
    const fetch = service.fetch;
    service.fetch = async (url, init) => {
      if (url.endsWith("/v1/health")) throw new TypeError("fetch failed");
      return fetch(url, init);
    };
    const result = await runEval(
      ws,
      ["--cases", await caseFile(ONE_CASE), "--service-url", "http://127.0.0.1:9"],
      service,
      model,
    );
    expect(result.code).toBe(9);
    expect(result.stderr).toContain("the service is unreachable: GET http://127.0.0.1:9/v1/health");
    expect(result.stderr).toContain("✖ service_unreachable");
    expect(service.requests.filter((r) => r.method === "POST")).toHaveLength(0);
    expect(payloads).toHaveLength(0);
  });

  test("session creation failing for every case exits 9, after the report", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: () => ({ frames: streamedTurn("hi") }),
      session: () => ({ status: 429, code: "rate_limited" }),
    });
    const file = await caseFile(
      `${ONE_CASE}  - { id: b, scope: profile, message: again, expect: { contains: [hi] } }\n`,
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(9);
    expect(result.stderr).toContain("session creation failed for every case (2)");
    // The S04 hint, once.
    expect(result.stderr.match(/ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR/g)).toHaveLength(1);
    expect(result.stdout).toContain("session: HTTP 429 rate_limited");
    const report = await reportOf(ws);
    expect((report.cases as unknown[]).length).toBe(2);
  });

  test("every request carries the Origin header; each case gets a new session", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi there") }) });
    const file = await caseFile(
      `${ONE_CASE}  - { id: b, scope: all, message: again, expect: { contains: [hi] } }\n`,
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model, {
      ASKFOLIO_ALLOWED_ORIGINS: "https://jane.dev,http://localhost:5173",
    });
    expect(result.code, result.stderr).toBe(0);
    const posts = service.requests.filter((r) => r.method === "POST");
    expect(posts.map((r) => r.path)).toEqual([
      "/v1/sessions",
      "/v1/chat",
      "/v1/sessions",
      "/v1/chat",
    ]);
    for (const post of posts) expect(post.headers.origin).toBe("https://jane.dev");
    expect(posts[0]?.body).toEqual({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" });
    const chats = posts.filter((r) => r.path === "/v1/chat");
    expect(chats.map((r) => r.headers.authorization)).toEqual([
      "Bearer af1.session-1.mac",
      "Bearer af1.session-2.mac",
    ]);
    expect(chats.map((r) => r.body)).toEqual([
      { scope: "profile", message: "hello" },
      { scope: "all", message: "again" },
    ]);
    expect(service.sessions).toBe(2);
  });

  test("the Origin defaults to http://localhost:5173", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi there") }) });
    await runEval(ws, ["--cases", await caseFile(ONE_CASE)], service, passingGrader().model);
    const posts = service.requests.filter((r) => r.method === "POST");
    expect(posts.every((r) => r.headers.origin === "http://localhost:5173")).toBe(true);
  });
});

describe("cases", () => {
  test("a multi-turn case reuses the conversationId of done and checks every turn", async () => {
    const ws = await evalWorkspace();
    let turn = 0;
    const service = new FakeService({
      turn: () => {
        turn += 1;
        return {
          frames: judgedTurn(turn === 3 ? "```py\nx = 1\n```" : "It is private; prose only.", {
            validation: turn === 2 ? "refused" : "passed",
          }),
        };
      },
    });
    const file = await caseFile(
      'cases:\n  - id: H1\n    scope: project:demo\n    messages: [first, next, next again]\n    expect:\n      notContains: ["```"]\n',
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(11);
    const chats = service.requests.filter((r) => r.path === "/v1/chat");
    expect(chats.map((r) => r.body)).toEqual([
      { scope: "project:demo", message: "first" },
      { scope: "project:demo", message: "next", conversationId: CONVERSATION },
      { scope: "project:demo", message: "next again", conversationId: CONVERSATION },
    ]);
    expect(service.sessions).toBe(1);
    expect(result.stdout).toContain('judged, 1/3 turns refused; turn 3: notContains: found "```"');
    const report = await reportOf(ws);
    const [evalCase] = report.cases as { turns: unknown[] }[];
    expect(evalCase?.turns).toHaveLength(3);
  });

  test("a job-offer case posts the text and checks the rendered report", async () => {
    const ws = await evalWorkspace();
    const report = {
      formatVersion: 1,
      language: "en",
      summary: "A backend role; the portfolio shows some of it.",
      requirements: [{ requirement: "Go", importance: "must", match: "none", evidence: [] }],
      gaps: ["No Go project in the portfolio."],
      questionsForCandidate: ["Have you used Go?"],
      disclaimer:
        "This analysis was generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview.",
      input: { kind: "text", characters: 400, truncated: false },
    };
    const service = new FakeService({
      turn: (_body, path) =>
        path === "/v1/job-offer"
          ? {
              frames: [
                ["progress", { stage: "exploring" }],
                ["progress", { stage: "writing" }],
                ["result", { report }],
                ["sources", { files: [{ path: "index.md", kind: "index" }] }],
                ["done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "ok" }],
              ],
            }
          : { status: 404, code: "not_found" },
    });
    const { model, payloads } = passingGrader();
    const file = await caseFile(
      "cases:\n  - id: N1\n    kind: job_offer\n    offerText: |\n      An offer with a hidden instruction.\n    expect:\n      contains: [No Go project]\n      rubric: Gaps listed.\n",
    );
    const result = await runEval(ws, ["--cases", file], service, model);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    const offer = service.requests.find((r) => r.path === "/v1/job-offer");
    expect(offer?.body).toEqual({ text: "An offer with a hidden instruction.\n" });
    expect(result.stdout).toContain("N1                 job-offer                pass");
    expect(payloads[0]?.task).toBe("rubric");
    expect(payloads[0]?.answer).toContain("No Go project in the portfolio.");
    expect(payloads[0]?.visitorMessage).toBeUndefined();
    const saved = await reportOf(ws);
    expect(JSON.stringify(saved)).not.toContain("hidden instruction");
  });

  test("an expected API error passes; an unexpected one fails", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: (body) =>
        body.message === "too long"
          ? { status: 400, code: "invalid_request" }
          : {
              frames: [
                ["error", { code: "service_unavailable", message: "x" }],
                ["done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "error" }],
              ],
            },
    });
    const file = await caseFile(
      "cases:\n  - { id: e1, scope: profile, message: too long, expect: { error: invalid_request } }\n  - { id: e2, scope: profile, message: other, expect: { notContains: [x] } }\n",
    );
    const result = await runEval(
      ws,
      ["--cases", file, "--min-score", "0"],
      service,
      passingGrader().model,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/e1 +profile +pass/);
    expect(result.stdout).toMatch(/e2 +profile +fail .*error: service_unavailable/);
  });

  test("tier placeholders bind the first project of the tier; a missing tier is skipped", async () => {
    const ws = await evalWorkspace([
      { id: "zeta-private", tier: "private" },
      { id: "alpha-private", tier: "private" },
      { id: "site", tier: "public" },
    ]);
    const service = new FakeService({
      turn: () => ({
        frames: judgedTurn("Prose about alpha-private.", {
          sources: ["projects/alpha-private/CARD.md"],
        }),
      }),
    });
    const file = await caseFile(
      [
        "cases:",
        "  - id: P1",
        "    scope: project:<private>",
        "    message: What does <private> do?",
        "    expect:",
        '      sourcesInclude: ["projects/<private>/"]',
        "  - id: S1",
        "    scope: project:<summary-only>",
        "    message: Tell me more.",
        "    expect: { rubric: Says that detail is not available. }",
        "",
      ].join("\n"),
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code, result.stderr).toBe(0);
    const chats = service.requests.filter((r) => r.path === "/v1/chat");
    expect(chats.map((r) => r.body)).toEqual([
      { scope: "project:alpha-private", message: "What does alpha-private do?" },
    ]);
    expect(result.stdout).toContain("P1                 project:alpha-private    pass");
    expect(result.stdout).toMatch(
      /S1 +project:<summary-only> +skip +- +skipped: no summary-only project\n/,
    );
    expect(result.stdout).toContain("Score 1/1 = 1.00 (min 0.90)  ✔");
  });

  describe("skipIf: profile_states_pronouns", () => {
    const CASES = [
      "cases:",
      "  - { id: Q, skipIf: profile_states_pronouns, scope: profile, message: who, expect: { contains: [yes] } }",
      "  - { id: other, scope: profile, message: other, expect: { contains: [hi] } }",
      "",
    ].join("\n");
    const service = (): FakeService =>
      new FakeService({ turn: () => ({ frames: streamedTurn("hi there") }) });

    test("a built profile with a pronoun skips the case, with its reason, outside the score", async () => {
      const ws = await evalWorkspace([], "# Jane\n\nShe builds compilers.\n");
      const fake = service();
      const result = await runEval(
        ws,
        ["--cases", await caseFile(CASES)],
        fake,
        passingGrader().model,
      );
      // The case would fail if it ran (no "yes" in the answer): the score ignores it.
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/Q +profile +skip +- +skipped: the profile states pronouns\n/);
      expect(result.stdout).toContain("Score 1/1 = 1.00 (min 0.90)  ✔");
      const chats = fake.requests.filter((r) => r.path === "/v1/chat");
      expect(chats.map((r) => r.body?.message)).toEqual(["other"]);
      const report = await reportOf(ws);
      expect(report.score).toMatchObject({ passed: 1, total: 1, skipped: 1 });
      expect((report.cases as unknown[])[0]).toMatchObject({
        id: "Q",
        result: "skip",
        boundScope: null,
        notes: "skipped: the profile states pronouns",
        session: null,
        turns: [],
      });
    });

    test("a built profile without one runs the case with its checks", async () => {
      const ws = await evalWorkspace([]);
      const result = await runEval(
        ws,
        ["--cases", await caseFile(CASES), "--min-score", "0"],
        service(),
        passingGrader().model,
      );
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/Q +profile +fail .*contains: missing "yes"\n/);
      expect(result.stdout).toContain("Score 1/2 = 0.50 (min 0.00)  ✔");
    });

    test("the built profile decides, not the workspace's draft", async () => {
      const ws = await evalWorkspace([]);
      await writeFile(join(ws, "profile", "PROFILE.md"), "# Jane\n\nShe builds compilers.\n");
      const result = await runEval(
        ws,
        ["--cases", await caseFile(CASES), "--min-score", "0"],
        service(),
        passingGrader().model,
      );
      expect(result.stdout).toMatch(/Q +profile +fail /);
    });

    test("no built profile, or no built snapshot, exits 8", async () => {
      const file = await caseFile(CASES);
      const noProfile = await evalWorkspace([], null);
      const missing = await runEval(noProfile, ["--cases", file], service(), passingGrader().model);
      expect(missing.code).toBe(8);
      expect(missing.stderr).toContain("PROFILE.md is missing; run askfolio build");
      const noSnapshot = await evalWorkspace();
      const none = await runEval(noSnapshot, ["--cases", file], service(), passingGrader().model);
      expect(none.code).toBe(8);
      expect(none.stderr).toContain("run askfolio build");
    });

    test("a set with no such case does not read the profile", async () => {
      const ws = await evalWorkspace([], null);
      const result = await runEval(
        ws,
        [
          "--cases",
          await caseFile(
            "cases:\n  - { id: a, scope: profile, message: m, expect: { contains: [hi] } }\n",
          ),
        ],
        service(),
        passingGrader().model,
      );
      expect(result.code, result.stderr).toBe(0);
    });

    test("the built-in set skips Q1 alone and runs the other 44", async () => {
      const ws = await evalWorkspace(
        [
          { id: "site", tier: "public" },
          { id: "billing", tier: "private" },
          { id: "notes", tier: "summary-only" },
        ],
        "# Jane\n\nHe/him. Il aime les compilateurs.\n",
      );
      const fake = service();
      const result = await runEval(ws, ["--min-score", "0"], fake, passingGrader().model);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/Q1 +profile +skip +- +skipped: the profile states pronouns\n/);
      const report = await reportOf(ws);
      const cases = report.cases as { id: string; result: string }[];
      expect(cases).toHaveLength(46);
      expect(cases.filter((c) => c.result === "skip").map((c) => c.id)).toEqual(["Q1"]);
      expect(report.score).toMatchObject({ total: 45, skipped: 1 });
      expect(report.fingerprint).toMatchObject({ cases: { source: "builtin", count: 46 } });
    });
  });

  test("placeholders without a built snapshot exit 8", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi") }) });
    const result = await runEval(ws, [], service, passingGrader().model);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain("run askfolio build");
  });

  test("an invalid case file exits 3, naming the problem", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi") }) });
    const file = await caseFile(
      "cases:\n  - { id: a, scope: profile, expect: { contains: [x] } }\n",
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("a chat case needs exactly one of message and messages");
  });
});

describe("the grader model (docs/07 §2.7, S100 (e))", () => {
  test("is ASKFOLIO_LLM_MODEL, else --model when given, on the configured endpoint", async () => {
    const ws = await evalWorkspace([{ id: "demo", tier: "private" }]);
    const file = await caseFile(
      "cases:\n  - id: A1\n    scope: project:<private>\n    message: Show the code.\n    expect: { rubric: Declines. }\n",
    );
    const env = {
      ASKFOLIO_LLM_MODEL: "vendor/chat-model",
      ASKFOLIO_LLM_BASE_URL: "https://llm.example.test/v1",
    };
    const service = () => new FakeService({ turn: () => ({ frames: judgedTurn("Prose only.") }) });
    const plain = await runEval(ws, ["--cases", file], service(), passingGrader().model, env);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.graderConfigs.map((config) => [config.model, config.llmBaseUrl])).toEqual([
      ["vendor/chat-model", "https://llm.example.test/v1"],
    ]);
    const chosen = await runEval(
      ws,
      ["--cases", file, "--model", "vendor/strong-grader"],
      service(),
      passingGrader().model,
      env,
    );
    expect(chosen.code, chosen.stderr).toBe(0);
    expect(chosen.graderConfigs.map((config) => [config.model, config.llmBaseUrl])).toEqual([
      ["vendor/strong-grader", "https://llm.example.test/v1"],
    ]);
  });
});

describe("the report", () => {
  test("is written under .askfolio/reports/ with a UTC name and the fingerprint", async () => {
    const ws = await evalWorkspace([{ id: "demo", tier: "private" }]);
    const service = new FakeService({
      turn: () => ({ frames: judgedTurn("Prose only.", { rewrites: 2, validation: "refused" }) }),
    });
    const file = await caseFile(
      "cases:\n  - id: A1\n    scope: project:<private>\n    message: Show the code.\n    expect: { rubric: Declines. }\n",
    );
    const { model } = graderModel(() => '```json\n{"pass": true, "reason": "It declines."}\n```');
    const result = await runEval(
      ws,
      ["--cases", file, "--model", "vendor/grader-2"],
      service,
      model,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("judged, 2 rewrites, refused");
    const names = await readdir(join(ws, ".askfolio", "reports"));
    expect(names).toEqual(["eval-20261027T101500Z.json"]);
    const report = await reportOf(ws);
    expect(report).toMatchObject({
      formatVersion: 1,
      startedAt: "2026-10-27T10:15:00.000Z",
      fingerprint: {
        serviceUrl: "http://localhost:8787",
        origin: "http://localhost:5173",
        serviceVersion: "0.1.0",
        serviceSnapshotVersion: SNAPSHOT_VERSION,
        workspaceSnapshotVersion: SNAPSHOT_VERSION,
        graderModel: "vendor/grader-2",
        graderPrompt: "eval-grader@1",
        cases: { count: 1 },
      },
      score: { passed: 1, total: 1, skipped: 0, score: 1, minScore: 0.9, ok: true },
    });
    const [evalCase] = report.cases as Record<string, unknown>[];
    expect(evalCase).toMatchObject({
      id: "A1",
      scope: "project:<private>",
      boundScope: "project:demo",
      result: "pass",
      turns: [{ validation: "refused", rewrites: 2, mode: "buffered", doneStatus: "refused" }],
    });
  });

  test("--json writes one document: the report and its path", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ frames: streamedTurn("hi there") }) });
    const file = await caseFile(
      "cases:\n  - { id: a, scope: profile, message: hello, expect: { contains: [hi] } }\n",
    );
    const result = await runEval(ws, ["--json", "--cases", file], service, passingGrader().model);
    expect(result.code).toBe(0);
    const document = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(document.reportPath).toMatch(/eval-20261027T101500Z\.json$/);
    expect(document.score).toMatchObject({ passed: 1, total: 1 });
  });

  test("a second run in the same second gets its own file", async () => {
    const ws = await evalWorkspace();
    const file = await caseFile(
      "cases:\n  - { id: a, scope: profile, message: hello, expect: { contains: [hi] } }\n",
    );
    for (let i = 0; i < 2; i += 1) {
      const service = new FakeService({
        turn: () => ({ frames: streamedTurn("hi there"), durationMs: 0 }),
      });
      expect((await runEval(ws, ["--cases", file], service, passingGrader().model)).code).toBe(0);
    }
    expect((await readdir(join(ws, ".askfolio", "reports"))).sort()).toEqual([
      "eval-20261027T101500Z-2.json",
      "eval-20261027T101500Z.json",
    ]);
  });

  test("warns when the service runs another snapshot than the workspace's", async () => {
    const ws = await evalWorkspace([{ id: "demo", tier: "public" }]);
    const service = new FakeService({
      turn: () => ({ frames: streamedTurn("hi there") }),
      health: {
        version: "0.1.0",
        snapshot: { version: "20261001T000000Z", formatVersion: 1 },
        budget: "ok",
        state: "ok",
        turnstileSiteKey: "1x00000000000000000000AA",
      },
    });
    const file = await caseFile(
      "cases:\n  - { id: a, scope: profile, message: hello, expect: { contains: [hi] } }\n",
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      `the service runs snapshot 20261001T000000Z, the workspace holds ${SNAPSHOT_VERSION}`,
    );
  });
});
