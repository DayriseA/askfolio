// The sample heuristic (docs/04 §6.1, task 10 criterion 3): the score table, the tie order and the
// budget, on a fixture tree held in memory.
import {
  CARD_SAMPLE_BUDGET_BYTES,
  CARD_SAMPLE_MAX_BYTES,
  CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  rankSamples,
  sampleBudget,
  sampleScore,
  selectSamples,
  truncateUtf8,
} from "../../src/cards/samples.js";

describe("sampleScore", () => {
  it.each([
    ["package.json", 100],
    ["packages/cli/package.json", 100],
    ["pyproject.toml", 100],
    ["Cargo.toml", 100],
    ["go.mod", 100],
    ["pom.xml", 100],
    ["build.gradle.kts", 100],
    ["src/App.csproj", 100],
    ["composer.json", 100],
    ["Gemfile", 100],
    ["Dockerfile", 100],
    ["docker-compose.dev.yml", 100],
    ["Makefile", 100],
    ["tsconfig.json", 100],
    [".github/workflows/ci.yml", 100],
    ["ARCHITECTURE.md", 90],
    ["DESIGN.md", 90],
    ["docs/guide/intro.md", 90],
    ["notes/adr/0001-record.md", 90],
    ["docs/decisions/D1.txt", 90],
    ["CONTRIBUTING.md", 90],
    ["main.go", 80],
    ["src/index.ts", 75],
    ["src/app/server.py", 70],
    ["__main__.py", 80],
    ["crates/core/src/lib.rs", 65],
    ["cmd/tool/main.go", 70],
    ["src/parser.ts", 45],
    ["a/b/c/d/e/f/g/h/i/j/x.ts", 0],
    ["test/parser.ts", 20],
    ["src/__tests__/index.ts", 20],
    ["pkg/parser_test.go", 20],
    ["src/parser.test.ts", 20],
    ["src/parser.spec.js", 20],
    ["test/fixtures/package.json", 20],
    ["README.md", 0],
    ["notes.txt", 0],
    ["data/config.yaml", 0],
    [".github/workflows/nested/ci.yml", 0],
  ])("%s scores %d", (path, score) => {
    expect(Math.max(0, sampleScore(path))).toBe(score);
  });
});

describe("rankSamples", () => {
  it("orders by score, then depth, then byte order, and drops scores of 0 or less", () => {
    const paths = [
      "src/b.ts",
      "src/a.ts",
      "lib/x/y.ts",
      "Zeta.ts",
      "alpha.ts",
      "package.json",
      "web/package.json",
      "docs/a.md",
      "README.md",
      "src/index.ts",
      "test/a.test.ts",
    ];
    expect(rankSamples(paths)).toEqual([
      "package.json",
      "web/package.json",
      "docs/a.md",
      "src/index.ts",
      "Zeta.ts",
      "alpha.ts",
      "src/a.ts",
      "src/b.ts",
      "lib/x/y.ts",
      "test/a.test.ts",
    ]);
  });

  it("does not depend on the order of the input", () => {
    const paths = ["b.ts", "a.ts", "package.json", "src/main.rs", "tests/x.rs"];
    expect(rankSamples([...paths].reverse())).toEqual(rankSamples(paths));
  });
});

describe("truncateUtf8", () => {
  it("cuts at a character boundary", () => {
    expect(truncateUtf8("abc", 3)).toEqual({ text: "abc", truncated: false });
    expect(truncateUtf8("aé", 2)).toEqual({ text: "a", truncated: true });
    expect(truncateUtf8("a😀b", 4)).toEqual({ text: "a", truncated: true });
    expect(truncateUtf8("a😀b", 5)).toEqual({ text: "a😀", truncated: true });
  });
});

describe("selectSamples", () => {
  const KIB = 1024;
  const MAX = CARD_SAMPLE_MAX_BYTES;
  // Sizes relative to one sample: a file above it is truncated to it; a 1 KiB margin keeps every
  // truncated file above it whatever the cut.
  const files = new Map<string, string>([
    ["package.json", "x".repeat(2 * KIB)],
    ["docs/architecture.md", "d".repeat(29 * KIB)],
    ["src/index.ts", "i".repeat(MAX + 4 * KIB)],
    ["src/a.ts", "a".repeat(MAX + KIB)],
    ["src/b.ts", "b".repeat(MAX + KIB)],
    ["src/c.ts", "c".repeat(MAX + KIB)],
    ["src/d.ts", "e".repeat(MAX + KIB)],
    ["src/small.ts", "s".repeat(KIB / 2)],
    ["src/deep/f.ts", "f".repeat(MAX + KIB)],
    ["test/a.test.ts", "t".repeat(KIB / 2)],
    ["README.md", "r".repeat(KIB)],
  ]);
  const reads: string[] = [];
  const reader = {
    read: async (path: string) => {
      reads.push(path);
      return files.get(path) ?? "";
    },
    size: async (path: string) => Buffer.byteLength(files.get(path) ?? ""),
  };
  const total = (samples: readonly { content: string }[]) =>
    samples.reduce((sum, sample) => sum + Buffer.byteLength(sample.content), 0);

  it("has the documented sizes: 32 KiB per sample, 192 KiB, 176 KiB for summary-only", () => {
    expect(CARD_SAMPLE_MAX_BYTES).toBe(32 * KIB);
    expect(CARD_SAMPLE_BUDGET_BYTES).toBe(192 * KIB);
    expect(CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES).toBe(176 * KIB);
    expect(sampleBudget("public")).toBe(CARD_SAMPLE_BUDGET_BYTES);
    expect(sampleBudget("private")).toBe(CARD_SAMPLE_BUDGET_BYTES);
    expect(sampleBudget("summary-only")).toBe(CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES);
  });

  it("follows the score table and the public budget (golden list)", async () => {
    reads.length = 0;
    const samples = await selectSamples(files.keys(), "public", reader);
    expect(samples.map((sample) => sample.path)).toEqual([
      "package.json",
      "docs/architecture.md",
      "src/index.ts",
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/d.ts",
      "src/small.ts",
      "test/a.test.ts",
    ]);
    // src/deep/f.ts (one whole sample) no longer fits in the 1 KiB left; the smaller test file
    // still does. A file that cannot fit is skipped from its size, without being read.
    expect(reads).not.toContain("src/deep/f.ts");
    expect(reads).not.toContain("README.md");
    expect(total(samples)).toBe(CARD_SAMPLE_BUDGET_BYTES);
    for (const sample of samples) {
      expect(Buffer.byteLength(sample.content)).toBeLessThanOrEqual(CARD_SAMPLE_MAX_BYTES);
    }
    expect(samples.find((sample) => sample.path === "package.json")?.truncated).toBe(false);
    expect(samples.find((sample) => sample.path === "src/a.ts")).toMatchObject({
      truncated: true,
      content: "a".repeat(CARD_SAMPLE_MAX_BYTES),
    });
  });

  it("uses the smaller summary-only budget (golden list)", async () => {
    reads.length = 0;
    const samples = await selectSamples(files.keys(), "summary-only", reader);
    expect(samples.map((sample) => sample.path)).toEqual([
      "package.json",
      "docs/architecture.md",
      "src/index.ts",
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/small.ts",
      "test/a.test.ts",
    ]);
    // src/d.ts and src/deep/f.ts do not fit in the 17 KiB left after src/c.ts: never read.
    expect(reads).not.toContain("src/d.ts");
    expect(reads).not.toContain("src/deep/f.ts");
    expect(total(samples)).toBeLessThanOrEqual(CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES);
  });
});
