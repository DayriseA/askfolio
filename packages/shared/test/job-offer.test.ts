import { describe, expect, test } from "vitest";
import {
  JOB_OFFER_DISCLAIMERS,
  type JobOfferReport,
  JobOfferReportDraftSchema,
  JobOfferReportSchema,
  jobOfferDisclaimer,
  RequirementSchema,
  renderReportText,
} from "../src/index.js";
import { readDoc, section, tableRows } from "./docs.js";

const evidence = [{ projectId: "profile", description: "Six years of Node.js." }];

function report(overrides: Partial<JobOfferReport> = {}): JobOfferReport {
  return {
    formatVersion: 1,
    language: "en",
    summary: "Backend role.",
    requirements: [
      { requirement: "Kubernetes", importance: "nice", match: "none", evidence: [] },
      {
        requirement: "Node.js",
        importance: "must",
        match: "strong",
        evidence: [
          { projectId: "askfolio", description: "Service in TypeScript.", files: ["a.ts", "b.ts"] },
          { projectId: "profile", description: "Six years of Node.js." },
        ],
      },
      { requirement: "French", importance: "must", match: "unknown", evidence: [] },
    ],
    gaps: ["No Kubernetes."],
    questionsForCandidate: ["Kubernetes in production?"],
    disclaimer: JOB_OFFER_DISCLAIMERS.en,
    input: { kind: "text", characters: 1200, truncated: false },
    ...overrides,
  };
}

describe("report schema (docs/09 §5)", () => {
  test("strong or partial need evidence; none or unknown carry none", () => {
    const base = { requirement: "Node.js", importance: "must" };
    expect(RequirementSchema.safeParse({ ...base, match: "strong", evidence: [] }).success).toBe(
      false,
    );
    expect(RequirementSchema.safeParse({ ...base, match: "partial", evidence: [] }).success).toBe(
      false,
    );
    expect(RequirementSchema.safeParse({ ...base, match: "none", evidence }).success).toBe(false);
    expect(RequirementSchema.safeParse({ ...base, match: "unknown", evidence }).success).toBe(
      false,
    );
    expect(RequirementSchema.safeParse({ ...base, match: "strong", evidence }).success).toBe(true);
    expect(RequirementSchema.safeParse({ ...base, match: "none", evidence: [] }).success).toBe(
      true,
    );
  });

  test("accepts the abbreviated report of docs/03 §8.4", () => {
    const transcripts = section(readDoc("03-api-contract.md"), "### 8.4");
    const line = transcripts.split("\n").find((l) => l.startsWith('data: {"report"'));
    const parsed = JobOfferReportSchema.safeParse(JSON.parse(line?.slice(6) ?? "").report);
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  test("bounds", () => {
    expect(JobOfferReportSchema.safeParse(report()).success).toBe(true);
    expect(JobOfferReportSchema.safeParse(report({ language: "EN" })).success).toBe(false);
    expect(JobOfferReportSchema.safeParse(report({ requirements: [] })).success).toBe(false);
    const many = Array.from({ length: 16 }, () => ({
      requirement: "x",
      importance: "nice" as const,
      match: "none" as const,
      evidence: [],
    }));
    expect(JobOfferReportDraftSchema.safeParse({ ...report(), requirements: many }).success).toBe(
      false,
    );
    const bad = { ...report(), formatVersion: 2 };
    expect(JobOfferReportSchema.safeParse(bad).success).toBe(false);
    const badRef = [
      {
        requirement: "x",
        importance: "must",
        match: "strong",
        evidence: [{ projectId: "Bad_Id", description: "x" }],
      },
    ];
    expect(JobOfferReportSchema.safeParse({ ...report(), requirements: badRef }).success).toBe(
      false,
    );
  });
});

describe("disclaimers (docs/09 §6)", () => {
  test("texts equal the table", () => {
    const rows = tableRows(section(readDoc("09-job-offer-analysis.md"), "## 6."));
    const table = Object.fromEntries(rows.map((row) => [row[0]?.replaceAll("`", ""), row[1]]));
    expect(table).toEqual({ ...JOB_OFFER_DISCLAIMERS });
  });

  test("fr for French, en for every other language", () => {
    expect(jobOfferDisclaimer("fr")).toBe(JOB_OFFER_DISCLAIMERS.fr);
    expect(jobOfferDisclaimer("en")).toBe(JOB_OFFER_DISCLAIMERS.en);
    expect(jobOfferDisclaimer("de")).toBe(JOB_OFFER_DISCLAIMERS.en);
  });
});

describe("renderReportText (docs/09 §4.5)", () => {
  test("widget order, must before nice, disclaimer excluded", () => {
    expect(renderReportText(report())).toBe(
      [
        "Summary",
        "Backend role.",
        "",
        "Requirements",
        "- Node.js (importance: must; match: strong)",
        "  - Evidence from project askfolio: Service in TypeScript.",
        "    Files: a.ts, b.ts",
        "  - Evidence from profile: Six years of Node.js.",
        "- French (importance: must; match: unknown)",
        "- Kubernetes (importance: nice; match: none)",
        "",
        "Gaps",
        "- No Kubernetes.",
        "",
        "Questions for the candidate",
        "- Kubernetes in production?",
      ].join("\n"),
    );
  });

  test("truncation notice first, empty sections omitted, deterministic", () => {
    const value = report({
      gaps: [],
      questionsForCandidate: [],
      input: { kind: "pdf", characters: 30000, pages: 3, truncated: true },
    });
    const text = renderReportText(value);
    expect(text.startsWith("Note: the offer text was truncated")).toBe(true);
    expect(text).not.toContain("Gaps");
    expect(text).not.toContain("Questions for the candidate");
    expect(text).not.toContain("AI assistant");
    expect(renderReportText(structuredClone(value))).toBe(text);
  });
});

describe("zod-free part (S84 (a), the widget's bundle)", () => {
  test("job-offer-report.ts imports no value: only the type of the schema module", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/job-offer-report.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/^import .*$/gm)].map((match) => match[0]);
    expect(imports).toEqual(['import type { JobOfferReport } from "./job-offer.js";']);
  });

  test("the root entry re-exports the same values", async () => {
    const zodFree = await import("../src/job-offer-report.js");
    const root = await import("../src/index.js");
    for (const name of [
      "REQUIREMENT_IMPORTANCES",
      "REQUIREMENT_MATCHES",
      "JOB_OFFER_DISCLAIMERS",
      "jobOfferDisclaimer",
      "orderRequirements",
      "renderReportText",
    ] as const) {
      expect(root[name], name).toBe(zodFree[name]);
    }
  });

  test("orderRequirements: must first, each group in its original order", async () => {
    const { orderRequirements } = await import("../src/job-offer-report.js");
    const ordered = orderRequirements([
      { id: 1, importance: "nice" },
      { id: 2, importance: "must" },
      { id: 3, importance: "nice" },
      { id: 4, importance: "must" },
    ]);
    expect(ordered.map((r) => r.id)).toEqual([2, 4, 1, 3]);
  });
});
