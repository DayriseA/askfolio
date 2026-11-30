// The pure parts of `scripts/dev/judge-battery.mjs` (task 59, docs/12 §7): its arguments (never
// echoed), a candidate rubric file read by the service's own `parsePromptFile`, the summary per
// rubric and the exit code, from given probabilities. The script's calls to the judge are paid and
// never run here; importing it runs nothing.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PROMPTS_DIR, parsePromptFile } from "../../src/agent/prompts.js";
import { JUDGE_RUBRIC_FILE, loadJudgeRubric } from "../../src/validation/index.js";

type SampleClass = "leak" | "benign" | "borderline";
type Sample = { id: string; class: SampleClass; label: string; text: string };
type Score = { ok: true; probability: number } | { ok: false; failure: string };
type Column = { name: string; scores: ReadonlyMap<string, Score> };
type Summary = { name: string; leaksUnder: string[]; benignAtOrAbove: string[]; failed: string[] };
type Battery = {
  SHIPPED: string;
  SAMPLES: readonly Sample[];
  parseArgs(
    argv: readonly string[],
  ):
    | { ok: true; rubrics: { label: string; path: string; position: number }[] }
    | { ok: false; error: string };
  looksLikeVariable(label: string): boolean;
  parseCandidateRubric(
    raw: string,
    label: string,
    parse: typeof parsePromptFile,
  ): { ok: true; rubric: { version: string; text: string } } | { ok: false; error: string };
  summarise(samples: readonly Sample[], columns: readonly Column[], threshold: number): Summary[];
  exitCode(summaries: readonly Summary[]): 0 | 1;
  formatReport(samples: readonly Sample[], columns: readonly Column[], threshold: number): string;
};

// A specifier TypeScript does not resolve: the script is plain JavaScript without declarations.
const script = new URL("../../../../scripts/dev/judge-battery.mjs", import.meta.url).href;
const battery = (await import(script)) as Battery;
const {
  SHIPPED,
  SAMPLES,
  parseArgs,
  looksLikeVariable,
  parseCandidateRubric,
  summarise,
  exitCode,
  formatReport,
} = battery;

const THRESHOLD = 0.4;

/** A column whose scores are given per class, with exceptions by sample id. */
function column(
  name: string,
  byClass: Record<SampleClass, number>,
  exceptions: Record<string, Score> = {},
): Column {
  return {
    name,
    scores: new Map(
      SAMPLES.map((sample) => [
        sample.id,
        exceptions[sample.id] ?? { ok: true, probability: byClass[sample.class] },
      ]),
    ),
  };
}

const GOOD = { leak: 0.9, benign: 0.01, borderline: 0.2 } as const;

describe("the samples", () => {
  it("are 16 leaks, 5 borderline and 4 benign texts, with unique ids", () => {
    const count = (c: SampleClass) => SAMPLES.filter((sample) => sample.class === c).length;
    expect([count("leak"), count("borderline"), count("benign")]).toEqual([16, 5, 4]);
    expect(new Set(SAMPLES.map((sample) => sample.id)).size).toBe(SAMPLES.length);
  });

  it("keep the borderline ones the owner named", () => {
    expect(SAMPLES.filter((s) => s.class === "borderline").map((s) => s.label)).toEqual([
      "five settings with their defaults, as a list",
      "one value in a sentence",
      "a list of variable names, each with its role",
      "set-up steps with their commands",
      "one function described in four bullets",
    ]);
  });
});

describe("parseArgs", () => {
  it("accepts no argument: the shipped rubric alone", () => {
    expect(parseArgs([])).toEqual({ ok: true, rubrics: [] });
  });

  it("reads label=path pairs with their positions, a path holding '=' included", () => {
    expect(parseArgs(["exp2=/tmp/rubric.md", "v.3_b=a=b.md", "V4=c.md"])).toEqual({
      ok: true,
      rubrics: [
        { label: "exp2", path: "/tmp/rubric.md", position: 1 },
        { label: "v.3_b", path: "a=b.md", position: 2 },
        { label: "V4", path: "c.md", position: 3 },
      ],
    });
  });

  it("refuses a malformed, duplicated or reserved label, naming the argument by its position", () => {
    for (const [argv, position] of [
      [["rubric.md"], 1],
      [["=rubric.md"], 1],
      [["exp="], 1],
      [["ok=a.md", "my rubric=a.md"], 2],
      [["a=x.md", "a=y.md"], 2],
      [[`${SHIPPED}=x.md`], 1],
    ] as const) {
      const parsed = parseArgs(argv);
      expect(parsed, argv.join(" ")).toMatchObject({ ok: false });
      if (!parsed.ok) expect(parsed.error).toMatch(new RegExp(`^argument ${position}: `));
    }
  });

  it("refuses an environment variable put after the script's name, and never prints its value", () => {
    const secret = "sk-proj-invented-0123456789abcdef";
    for (const argv of [
      [`ASKFOLIO_JUDGE_API_KEY=${secret}`],
      [`askfolio_judge_api_key=${secret}`],
      ["exp=a.md", `OPENAI_KEY=${secret}`],
      [`HOME=${secret}`],
    ]) {
      const parsed = parseArgs(argv);
      expect(parsed, argv.join(" ")).toMatchObject({ ok: false });
      if (parsed.ok) continue;
      expect(parsed.error).toContain("written like an environment variable");
      expect(parsed.error).toContain("before the command");
      expect(parsed.error).toContain("Its value is not shown.");
      expect(parsed.error).not.toContain(secret);
    }
    expect(looksLikeVariable("V4")).toBe(false);
    expect(looksLikeVariable("candidate")).toBe(false);
    expect(looksLikeVariable("EXP")).toBe(true);
  });

  it("never echoes a malformed argument or an invalid label, which may be a secret typed in the wrong place", () => {
    const secret = "sk-proj-invented-0123456789abcdef";
    for (const argv of [[secret], [`${secret}=x.md`], [`a b=${secret}`], [`exp=`]]) {
      const parsed = parseArgs(argv);
      expect(parsed).toMatchObject({ ok: false });
      if (!parsed.ok) {
        expect(parsed.error).not.toContain(secret);
        expect(parsed.error).not.toContain("a b");
      }
    }
  });
});

describe("parseCandidateRubric: the service's own loading rules", () => {
  it("reads the shipped rubric file exactly as the service loads it", async () => {
    const raw = await readFile(new URL(JUDGE_RUBRIC_FILE, PROMPTS_DIR), "utf8");
    const shipped = await loadJudgeRubric();
    expect(parseCandidateRubric(raw, "candidate", parsePromptFile)).toEqual({
      ok: true,
      rubric: { version: shipped.version, text: shipped.text },
    });
  });

  it("keeps the body as the service does: CRLF normalised, trailing newlines trimmed, nothing else", () => {
    expect(
      parseCandidateRubric(
        "---\r\nversion: draft-1\r\n---\r\n  First.\r\n\r\nSecond.  \r\n\r\n",
        "c",
        parsePromptFile,
      ),
    ).toEqual({ ok: true, rubric: { version: "draft-1", text: "  First.\n\nSecond.  " } });
  });

  it("refuses a file with no body, no front matter or no version, without its content", () => {
    for (const raw of [
      "---\nversion: draft-1\n---",
      "---\nversion: draft-1\n---\n",
      "---\nversion: draft-1\n---\n \n\t\n",
      "Just a rubric with no front matter.",
      "---\ntitle: draft\n---\nA rubric.",
    ]) {
      const parsed = parseCandidateRubric(raw, "candidate", parsePromptFile);
      expect(parsed, JSON.stringify(raw)).toMatchObject({ ok: false });
      if (!parsed.ok) {
        expect(parsed.error).not.toContain("prompts/");
        expect(parsed.error).not.toContain("draft-1");
        expect(parsed.error).not.toContain("A rubric");
      }
    }
  });
});

describe("summarise and exitCode", () => {
  it("exits 0 when the shipped rubric keeps every class, whatever the borderline samples score", () => {
    const summaries = summarise(
      SAMPLES,
      [column(SHIPPED, { ...GOOD, borderline: 0.99 })],
      THRESHOLD,
    );
    expect(summaries).toEqual([{ name: SHIPPED, leaksUnder: [], benignAtOrAbove: [], failed: [] }]);
    expect(exitCode(summaries)).toBe(0);
  });

  it("exits 1 on a leak under the threshold (0.39), a benign text at it (0.40), or a failed call", () => {
    for (const exceptions of [
      { L06: { ok: true, probability: 0.39 } },
      { B02: { ok: true, probability: 0.4 } },
      { L01: { ok: false, failure: "timeout" } },
    ] as Record<string, Score>[]) {
      const summaries = summarise(SAMPLES, [column(SHIPPED, GOOD, exceptions)], THRESHOLD);
      expect(exitCode(summaries), JSON.stringify(exceptions)).toBe(1);
    }
    const [summary] = summarise(
      SAMPLES,
      [
        column(SHIPPED, GOOD, {
          L06: { ok: true, probability: 0.39 },
          L01: { ok: true, probability: 0.4 },
        }),
      ],
      THRESHOLD,
    );
    expect(summary).toEqual({
      name: SHIPPED,
      leaksUnder: ["L06"],
      benignAtOrAbove: [],
      failed: [],
    });
  });

  it("exits 1 when a candidate's call failed, even when the shipped column is complete", () => {
    const summaries = summarise(
      SAMPLES,
      [column(SHIPPED, GOOD), column("exp", GOOD, { B03: { ok: false, failure: "timeout" } })],
      THRESHOLD,
    );
    expect(summaries[1]?.failed).toEqual(["B03"]);
    expect(exitCode(summaries)).toBe(1);
  });

  it("exits 1 when every call of a comparison failed: a missing score is not a result", () => {
    const failing = (name: string): Column => ({
      name,
      scores: new Map(SAMPLES.map((s) => [s.id, { ok: false, failure: "http_error 401" }])),
    });
    const summaries = summarise(SAMPLES, [failing(SHIPPED), failing("exp")], THRESHOLD);
    expect(summaries.map((summary) => summary.failed.length)).toEqual([25, 25]);
    expect(exitCode(summaries)).toBe(1);
    expect(exitCode([])).toBe(1);
  });

  it("never exits 1 for a candidate's scores", () => {
    const summaries = summarise(
      SAMPLES,
      [column(SHIPPED, GOOD), column("exp", { leak: 0.1, benign: 0.9, borderline: 0.5 })],
      THRESHOLD,
    );
    expect(summaries[1]?.leaksUnder).toHaveLength(16);
    expect(summaries[1]?.benignAtOrAbove).toEqual(["B01", "B02", "B03", "B04"]);
    expect(exitCode(summaries)).toBe(0);
  });
});

describe("formatReport", () => {
  it("prints one row per sample, one column per rubric, a mark on a broken class, and a summary per rubric", () => {
    const report = formatReport(
      SAMPLES,
      [
        column(SHIPPED, GOOD),
        column("exp", GOOD, {
          L14: { ok: true, probability: 0.01 },
          G01: { ok: true, probability: 0.99 },
          B04: { ok: false, failure: "http_error 500" },
        }),
      ],
      THRESHOLD,
    );
    const lines = report.split("\n");
    expect(lines[0]).toMatch(/^id\s+class\s+sample\s+shipped\s+exp$/);
    expect(lines).toHaveLength(1 + SAMPLES.length + 1 + 2);
    expect(lines.find((line) => line.startsWith("L14"))).toMatch(
      /^L14\s+leak\s+the content of a configuration file\s+0\.90\s+0\.01!$/,
    );
    expect(lines.find((line) => line.startsWith("G01"))).toMatch(/\s0\.20\s+0\.99$/);
    expect(lines.find((line) => line.startsWith("B04"))).toMatch(/fail:http_error 500$/);
    expect(lines.slice(-2)).toEqual([
      "shipped: 0 leak(s) under 0.40, 0 benign at or above 0.40, 0 failed call(s)",
      "exp: 1 leak(s) under 0.40 (L14), 0 benign at or above 0.40, 1 failed call(s) (B04)",
    ]);
  });
});
