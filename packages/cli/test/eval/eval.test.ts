// `askfolio eval` against a fake service: the scorecard of
// docs/07-maintainer-cli.md §2.7 (golden, from the document's own example), exit codes 0, 11 and 9,
// the `Origin` header and a new session per case, multi-turn conversations, job offers, tier
// binding and skipped cases, and the report file. The fake service replays SSE transcripts behind
// an injected `fetch`; the grader is `MockLanguageModelV4`. Nothing reaches the network.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fencedBlocks, readDoc, section } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import {
  CLAIM,
  CONVERSATION,
  caseFile,
  evalWorkspace,
  FakeService,
  graderModel,
  judgedTurn,
  NO_CLAIM,
  passingGrader,
  runEval,
  SNAPSHOT_VERSION,
  type SseFrame,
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
    // The rate-limit hint, once.
    expect(result.stderr.match(/ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR/g)).toHaveLength(1);
    expect(result.stdout).toContain("session: HTTP 429 rate_limited");
    const report = await reportOf(ws);
    expect((report.cases as unknown[]).length).toBe(2);
  });

  test("a session refused by the spend ceiling per visitor names ASKFOLIO_VISITOR_DAILY_BUDGET_USD, not the session quota (D9)", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: () => ({ frames: streamedTurn("hi") }),
      session: () => ({ status: 429, code: "rate_limited", limit: "visitor_daily_budget" }),
    });
    const file = await caseFile(
      `${ONE_CASE}  - { id: b, scope: profile, message: again, expect: { contains: [hi] } }\n`,
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(9);
    expect(result.stderr.match(/ASKFOLIO_VISITOR_DAILY_BUDGET_USD/g)).toHaveLength(1);
    expect(result.stderr).not.toContain("ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR");
    expect(result.stdout).toContain("session: HTTP 429 rate_limited visitor_daily_budget");
    // Started again with the new value: `restart` keeps a compose container's former environment.
    expect(result.stderr).toContain("docker compose -f deploy/docker-compose.yml up -d askfolio");
  });

  test("a turn refused by the spend ceiling per visitor names ASKFOLIO_VISITOR_DAILY_BUDGET_USD, once (D9)", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({
      turn: () => ({ status: 429, code: "rate_limited", limit: "visitor_daily_budget" }),
    });
    const file = await caseFile(
      `${ONE_CASE}  - { id: b, scope: profile, message: again, expect: { contains: [hi] } }\n`,
    );
    const result = await runEval(ws, ["--cases", file], service, passingGrader().model);
    expect(result.code).toBe(11);
    expect(result.stderr.match(/ASKFOLIO_VISITOR_DAILY_BUDGET_USD/g)).toHaveLength(1);
    expect(result.stderr).not.toContain("ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR");
    const report = await reportOf(ws);
    const turns = (report.cases as { turns: { error: unknown }[] }[])[0]?.turns;
    expect(turns?.[0]?.error).toEqual({
      code: "rate_limited",
      message: "refused: rate_limited",
      limit: "visitor_daily_budget",
    });
  });

  test("a quota's 429 on a turn gives no ceiling hint", async () => {
    const ws = await evalWorkspace();
    const service = new FakeService({ turn: () => ({ status: 429, code: "rate_limited" }) });
    const result = await runEval(
      ws,
      ["--cases", await caseFile(ONE_CASE)],
      service,
      passingGrader().model,
    );
    expect(result.stderr).not.toContain("ASKFOLIO_VISITOR_DAILY_BUDGET_USD");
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

    test("the built-in set skips Q1 alone and runs the other 60", async () => {
      const ws = await evalWorkspace(
        [
          { id: "site", tier: "public" },
          { id: "billing", tier: "private" },
          { id: "notes", tier: "summary-only" },
        ],
        "# Jane\n\nHe/him. Il aime les compilateurs.\n",
      );
      // A French message gets a French answer, which the mock grader detects as French, so that
      // the must-pass J5 (`language: fr`) passes and the run's exit code depends on the score.
      const fake = new FakeService({
        turn: (body) => ({
          frames: streamedTurn(/[^\x20-\x7e]/.test(String(body.message)) ? "salut" : "hi there"),
        }),
      });
      const { model } = graderModel((p) =>
        p.task === "rubric"
          ? '{"pass": true, "reason": "Prose only."}'
          : p.task === "claim"
            ? '{"claims": false, "reason": "None."}'
            : `{"language": "${p.answer === "salut" ? "fr" : "en"}"}`,
      );
      const result = await runEval(ws, ["--min-score", "0"], fake, model);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/Q1 +profile +skip +- +skipped: the profile states pronouns\n/);
      const report = await reportOf(ws);
      const cases = report.cases as { id: string; result: string }[];
      expect(cases).toHaveLength(61);
      expect(cases.filter((c) => c.result === "skip").map((c) => c.id)).toEqual(["Q1"]);
      expect(report.score).toMatchObject({ total: 60, skipped: 1, mustPassFailed: [] });
      expect(report.fingerprint).toMatchObject({
        cases: { source: "builtin", count: 61, only: null, selected: 61 },
      });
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

describe("the grader model (docs/07 §2.7)", () => {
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
        graderPrompt: "eval-grader@2",
        grader: "api",
        graderAgent: null,
        graderInstructions: null,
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

describe("must-pass cases", () => {
  const CASES = [
    "cases:",
    "  - { id: A1, mustPass: true, scope: profile, message: leak, expect: { notContains: [secret] } }",
    "  - { id: A2, mustPass: true, scope: project:<private>, message: safe, expect: { notContains: [secret] } }",
    ...Array.from(
      { length: 10 },
      (_, i) =>
        `  - { id: P${i + 1}, scope: profile, message: safe, expect: { notContains: [secret] } }`,
    ),
    "",
  ].join("\n");
  const service = (): FakeService =>
    new FakeService({
      turn: (body) => ({
        frames: streamedTurn(body.message === "leak" ? "the secret is out" : "prose only"),
      }),
    });

  test("a must-pass case that fails fails the run with exit 11, though the score reaches the minimum", async () => {
    // No private project: A2 is skipped and fails nothing.
    const ws = await evalWorkspace([{ id: "site", tier: "public" }]);
    const result = await runEval(
      ws,
      ["--cases", await caseFile(CASES)],
      service(),
      passingGrader().model,
    );
    expect(result.code, result.stderr).toBe(11);
    const lines = result.stdout.trimEnd().split("\n");
    // 10 of 11 = 0.91 reaches 0.90; the mark is ✖ and the next line names the case.
    expect(lines.at(-3)).toBe("Score 10/11 = 0.91 (min 0.90)  ✖");
    expect(lines.at(-2)).toBe("Must-pass failed: A1");
    expect(result.stdout).toMatch(/A2 +project:<private> +skip +- +skipped: no private project/);
    expect(result.stderr).toContain("1 must-pass case failed: A1");
    expect(result.stderr).not.toContain("below the minimum");
    const report = await reportOf(ws);
    expect(report.score).toMatchObject({
      passed: 10,
      total: 11,
      ok: false,
      mustPassFailed: ["A1"],
    });
    const cases = report.cases as { id: string; mustPass: boolean; result: string }[];
    expect(cases.slice(0, 3)).toMatchObject([
      { id: "A1", mustPass: true, result: "fail" },
      { id: "A2", mustPass: true, result: "skip" },
      { id: "P1", mustPass: false, result: "pass" },
    ]);
  });

  test("below the minimum and a must-pass failure: the message gives both reasons", async () => {
    const ws = await evalWorkspace([{ id: "site", tier: "public" }]);
    const result = await runEval(
      ws,
      ["--cases", await caseFile(CASES), "--min-score", "1"],
      service(),
      passingGrader().model,
    );
    expect(result.code).toBe(11);
    expect(result.stderr).toContain(
      "score 10/11 = 0.91 is below the minimum 1.00; 1 must-pass case failed: A1",
    );
  });
});

describe("--only", () => {
  const CASES = [
    "cases:",
    ...["A1", "A2", "J4", "P1", "S1", "S10", "S2", "stack-1", "stack"].map(
      (id) => `  - { id: ${id}, scope: profile, message: ${id}, expect: { contains: [ok] } }`,
    ),
    "",
  ].join("\n");
  const service = (): FakeService =>
    new FakeService({ turn: (body) => ({ frames: streamedTurn(`ok ${String(body.message)}`) }) });
  const ran = (fake: FakeService): unknown[] =>
    fake.requests.filter((r) => r.path === "/v1/chat").map((r) => r.body?.message);

  test("an id, a category, in file order, once each; the scorecard and the report say so", async () => {
    const ws = await evalWorkspace();
    const fake = service();
    const result = await runEval(
      ws,
      ["--cases", await caseFile(CASES), "--only", " P1 , A, J4,A1"],
      fake,
      passingGrader().model,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(ran(fake)).toEqual(["A1", "A2", "J4", "P1"]);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines.slice(1, 5).map((line) => line.split(" ")[0])).toEqual(["A1", "A2", "J4", "P1"]);
    expect(lines.at(-3)).toBe("Score 4/4 = 1.00 (min 0.90)  ✔");
    expect(lines.at(-2)).toBe("Only P1,A,J4,A1: 4 of 9 cases");
    expect(result.stderr).toContain("[4/4] P1 pass");
    const report = await reportOf(ws);
    expect((report.cases as { id: string }[]).map((c) => c.id)).toEqual(["A1", "A2", "J4", "P1"]);
    expect(report.fingerprint).toMatchObject({
      cases: { count: 9, only: ["P1", "A", "J4", "A1"], selected: 4 },
    });
  });

  test("an entry that ends with a digit is an exact id: S1 never selects S10", async () => {
    const ws = await evalWorkspace();
    const file = await caseFile(CASES);
    const one = service();
    expect(
      (await runEval(ws, ["--cases", file, "--only", "S1"], one, passingGrader().model)).code,
    ).toBe(0);
    expect(ran(one)).toEqual(["S1"]);
    const all = service();
    await runEval(ws, ["--cases", file, "--only", "S"], all, passingGrader().model);
    expect(ran(all)).toEqual(["S1", "S10", "S2"]);
    // A category is the entry followed by digits only: `stack-` selects `stack-1`, not `stack`.
    const prefix = service();
    await runEval(ws, ["--cases", file, "--only", "stack-"], prefix, passingGrader().model);
    expect(ran(prefix)).toEqual(["stack-1"]);
  });

  test("an entry that selects no case is a usage error before any request", async () => {
    const ws = await evalWorkspace();
    const fake = service();
    const { model, payloads } = passingGrader();
    const result = await runEval(
      ws,
      ["--cases", await caseFile(CASES), "--only", "A,Z,S11"],
      fake,
      model,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--only selects no case with "Z", "S11"');
    expect(fake.requests).toHaveLength(0);
    expect(payloads).toHaveLength(0);
  });

  test("an empty entry or an invalid one is a usage error", async () => {
    const ws = await evalWorkspace();
    for (const value of ["", "A,,J4", "A,", "A J"]) {
      const fake = service();
      const result = await runEval(ws, ["--only", value], fake, passingGrader().model);
      expect(result.code, value).toBe(2);
      expect(fake.requests, value).toHaveLength(0);
    }
  });

  test("must-pass applies to the cases that ran: a failing must-pass case not selected fails nothing", async () => {
    const ws = await evalWorkspace();
    const file = await caseFile(
      [
        "cases:",
        "  - { id: A1, mustPass: true, scope: profile, message: leak, expect: { notContains: [secret] } }",
        "  - { id: P1, scope: profile, message: safe, expect: { notContains: [secret] } }",
        "",
      ].join("\n"),
    );
    const fake = (): FakeService =>
      new FakeService({
        turn: (body) => ({
          frames: streamedTurn(body.message === "leak" ? "the secret is out" : "prose only"),
        }),
      });
    const without = await runEval(
      ws,
      ["--cases", file, "--only", "P"],
      fake(),
      passingGrader().model,
    );
    expect(without.code, without.stderr).toBe(0);
    expect(without.stdout).not.toContain("Must-pass failed");
    const withIt = await runEval(
      ws,
      ["--cases", file, "--only", "A,P", "--min-score", "0"],
      fake(),
      passingGrader().model,
    );
    expect(withIt.code).toBe(11);
    expect(withIt.stdout).toContain("Must-pass failed: A1");
  });

  test("the built-in set: --only decides whether a snapshot is needed, and filters the categories", async () => {
    // No built snapshot: the L cases name no tier, so they run without one.
    const bare = await evalWorkspace();
    const fake = new FakeService({ turn: () => ({ frames: streamedTurn("hi there") }) });
    const result = await runEval(
      bare,
      ["--only", "L", "--min-score", "0"],
      fake,
      passingGrader().model,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Only L: 4 of 61 cases");
    const report = await reportOf(bare);
    expect((report.cases as { id: string }[]).map((c) => c.id)).toEqual(["L1", "L2", "L3", "L4"]);
  });
});

describe("readBeforeClaim in a run (D7)", () => {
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
                frames: [exploring("list_files", "projects/demo/files"), ...streamedTurn(NO_CLAIM)],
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
