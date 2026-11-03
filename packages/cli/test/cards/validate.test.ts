// The validation steps of docs/04 §6.3 one by one (S32, S68), and linear running time of every
// pattern of the card module on long adversarial lines.

import { CARD_TREE_MAX_BYTES } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { cardTree, collapseTree, treeBytes } from "../../src/cards/inputs.js";
import { parseCardPrompt } from "../../src/cards/prompts.js";
import { renderCard } from "../../src/cards/render.js";
import { sampleScore } from "../../src/cards/samples.js";
import { cardResponseJsonSchema, wordCount } from "../../src/cards/schema.js";
import {
  type CardValidationContext,
  checkCard,
  codeProblems,
  errorText,
  extractUrls,
  tokenValues,
  validateCard,
  validateCardText,
} from "../../src/cards/validate.js";
import {
  FIXTURE_FACTS,
  fallbackTreePaths,
  fixtureConfig,
  fixtureProject,
  mixedTreePaths,
  paddingPaths,
  validCard,
  validSummaryOnlyCard,
} from "./fixture.js";

const CONTEXT: CardValidationContext = {
  projectId: "demo",
  tier: "public",
  ownerEmails: ["jane@janedoe.dev"],
  allow: [],
  paths: ["README.md", "src/parser.ts", "src/render/html.ts"],
  collapsed: new Map(),
  urlSources: ["See https://docs.example.dev/guide/."],
  ownerLinks: ["https://demo.example.dev"],
  inputText: '{"readme":"It handles 120 requests per second."}',
  facts: FIXTURE_FACTS,
};

function errorsOf(card: unknown, context: CardValidationContext = CONTEXT) {
  const result = validateCard(card, context);
  return result.ok ? null : { step: result.step, errors: result.errors };
}

describe("schema", () => {
  it("accepts the fixture card", () => {
    expect(errorsOf(validCard())).toBeNull();
  });

  it("collects every schema error, with field paths", () => {
    const card = { ...validCard(), oneLiner: "x".repeat(161), highlights: ["one"], extra: 1 };
    const result = errorsOf(card);
    expect(result?.step).toBe("schema");
    expect(result?.errors).toEqual(
      expect.arrayContaining([
        "oneLiner: must be at most 160 characters",
        expect.stringMatching(/^highlights: /),
        'card: unknown key "extra"',
      ]),
    );
  });

  it("counts whatItIs in words", () => {
    expect(wordCount("  one two\nthree  ")).toBe(3);
    const result = errorsOf({ ...validCard(), whatItIs: "Too short." });
    expect(result?.errors).toEqual(["whatItIs: must be 40 to 120 words, got 2"]);
  });

  it("reports text that is not a JSON object", () => {
    expect(validateCardText("[1]", CONTEXT)).toMatchObject({
      ok: false,
      errors: ["the output is not a JSON object"],
    });
  });

  it("refuses a non-http link", () => {
    const result = errorsOf({ ...validCard(), links: [{ label: "x", url: "ftp://a.example" }] });
    expect(result?.step).toBe("schema");
  });
});

describe("no code", () => {
  it.each([
    ["```ts\nx\n```", "contains a fenced code block"],
    ["Text\n~~~\nx", "contains a fenced code block"],
    [
      "Text\n    const x = 1;",
      "contains an indented code block (a line starting with 4 spaces or a tab)",
    ],
    ["Text\n\tx", "contains an indented code block (a line starting with 4 spaces or a tab)"],
    [
      "Calls `aVeryLongIdentifierNameThatGoesOnAndOnForever`.",
      "contains an inline code span longer than 40 characters",
    ],
    ["Use `x = y + 1` here.", "contains an inline code span with spaces and operators"],
    [
      "if (a) { b(); } else { c(); } x;",
      "contains a line where {}();=<> make up more than 10% of the characters",
    ],
  ])("%j", (text, problem) => {
    expect(codeProblems(text)).toContain(problem);
  });

  it.each([
    "The `parser` module splits lines.",
    "Short (a) line",
    "A sentence with one (aside) and a = sign that stays under the share.",
    "Runs `npm install`.",
    "  Two leading spaces are prose.",
  ])("accepts %j", (text) => {
    expect(codeProblems(text)).toEqual([]);
  });

  it("does not judge link URLs or evidence paths", () => {
    const card = {
      ...validCard(),
      links: [{ label: "Guide", url: "https://docs.example.dev/guide" }],
      evidence: [{ claim: "x", paths: ["src/parser.ts"] }],
    };
    expect(errorsOf(card)).toBeNull();
  });
});

describe("urls", () => {
  it("extracts URLs without trailing punctuation", () => {
    expect(
      extractUrls("See https://a.example/x, (https://b.example/y). And http://c.example!"),
    ).toEqual(["https://a.example/x", "https://b.example/y", "http://c.example"]);
  });

  it("accepts URLs of the sources and card.links, up to a trailing slash", () => {
    const card = {
      ...validCard(),
      architecture: "Documented at https://docs.example.dev/guide and https://demo.example.dev/.",
      links: [],
    };
    expect(errorsOf(card)).toBeNull();
  });

  it("refuses a URL in prose that no source holds", () => {
    const card = { ...validCard(), highlights: ["See https://elsewhere.example.dev.", "b", "c"] };
    expect(errorsOf(card)).toEqual({
      step: "urls",
      errors: [
        'highlights[0]: URL "https://elsewhere.example.dev" appears in neither the README, a manifest nor card.links',
      ],
    });
  });
});

describe("evidence", () => {
  it.each(["public", "private", "summary-only"] as const)(
    "%s: a card without evidence passes; the JSON Schema does not require it",
    (tier) => {
      const { evidence: _, ...card } =
        tier === "summary-only" ? validSummaryOnlyCard() : validCard();
      const result = validateCard(card, { ...CONTEXT, tier });
      expect(result.ok ? null : result.errors).toBeNull();
      expect(result.ok && "evidence" in result.card).toBe(false);
      const schema = cardResponseJsonSchema(tier) as { required: string[]; properties: object };
      expect(schema.required).not.toContain("evidence");
      expect(Object.keys(schema.properties)).toContain("evidence");
    },
  );

  it.each(["public", "private", "summary-only"] as const)(
    "%s: a present evidence is still checked",
    (tier) => {
      const base = tier === "summary-only" ? validSummaryOnlyCard() : validCard();
      const card = { ...base, evidence: [{ claim: "x", paths: ["src/rend"] }] };
      const result = validateCard(card, { ...CONTEXT, tier });
      expect(result.ok ? null : { step: result.step, errors: result.errors }).toEqual({
        step: "evidence",
        errors: ['evidence[0].paths[0]: "src/rend" is not a path of the filtered tree'],
      });
      expect(validateCard({ ...base, evidence: [] }, { ...CONTEXT, tier }).ok).toBe(true);
      expect(validateCard({ ...base, evidence: null }, { ...CONTEXT, tier }).ok).toBe(false);
    },
  );

  it("accepts files and directories of the filtered set", () => {
    const card = {
      ...validCard(),
      evidence: [{ claim: "x", paths: ["src/parser.ts", "src/render", "./src/render/", "src"] }],
    };
    expect(errorsOf(card)).toBeNull();
  });

  it("refuses a path outside the set", () => {
    const card = { ...validCard(), evidence: [{ claim: "x", paths: ["src/rend"] }] };
    expect(errorsOf(card)?.errors).toEqual([
      'evidence[0].paths[0]: "src/rend" is not a path of the filtered tree',
    ]);
  });

  it("refuses an annotation when the tree is not collapsed", () => {
    const card = { ...validCard(), evidence: [{ claim: "x", paths: ["src/render/ (1 file)"] }] };
    expect(errorsOf(card)?.errors).toEqual([
      'evidence[0].paths[0]: "src/render/ (1 file)" is not a path of the filtered tree',
    ]);
  });
});

describe("evidence in a tree collapsed at level 4 (S92)", () => {
  const filler = paddingPaths();
  const deep = [
    "apps/api/src/queue/jobs.ts",
    "apps/api/src/queue/retry.ts",
    "apps/api/src/queue/workers/pool.ts",
    "apps/web/src/pages/home.tsx",
    "apps/web/src/main.tsx",
  ];
  const paths = [...CONTEXT.paths, ...deep, ...filler].sort();
  const tree = collapseTree(paths);
  const context: CardValidationContext = { ...CONTEXT, paths, collapsed: tree.collapsed };
  const withEvidence = (...evidencePaths: string[]) => ({
    ...validCard(),
    evidence: [{ claim: "x", paths: evidencePaths }],
  });

  it("collapses the deep directories of a project whose whole tree does not fit", () => {
    expect(treeBytes(paths)).toBeGreaterThan(CARD_TREE_MAX_BYTES);
    expect(tree.level).toBe(4);
    expect(tree.entries).toContain("apps/api/src/queue/ (3 files)");
    expect(tree.entries).toContain("apps/web/src/pages/ (1 file)");
    expect(tree.entries).toContain("apps/web/src/main.tsx");
    expect([...tree.collapsed]).toEqual([
      ["apps/api/src/queue/ (3 files)", "apps/api/src/queue/"],
      ["apps/web/src/pages/ (1 file)", "apps/web/src/pages/"],
      ["lib/generated/fixtures/padding/ (600 files)", "lib/generated/fixtures/padding/"],
    ]);
    expect(tree.entries).toEqual(cardTree(paths));
  });

  it("accepts an entry copied from the tree and keeps the directory path in the card", () => {
    const result = validateCard(
      withEvidence(
        "apps/api/src/queue/ (3 files)",
        "src/parser.ts",
        "apps/web/src/pages/ (1 file)",
        "./src/render/",
        "apps/api/src/queue/workers",
      ),
      context,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.card.evidence).toEqual([
      {
        claim: "x",
        paths: [
          "apps/api/src/queue/",
          "src/parser.ts",
          "apps/web/src/pages/",
          "./src/render/",
          "apps/api/src/queue/workers",
        ],
      },
    ]);
  });

  it.each([
    ["a wrong count", "apps/api/src/queue/ (99 files)"],
    ["a wrong noun", "apps/web/src/pages/ (1 files)"],
    ["an annotation on a directory that is not collapsed", "src/render/ (1 file)"],
    ["an annotation on a file", "src/parser.ts (1 file)"],
    ["a collapsed entry with a ./ prefix", "./apps/api/src/queue/ (3 files)"],
    ["a collapsed entry without its slash", "apps/api/src/queue (3 files)"],
    ["a collapsed entry with a changed space", "apps/api/src/queue/  (3 files)"],
    ["a path that is not in the tree", "apps/api/src/billing/"],
    ["a well-formed collapsed entry of another tree", "apps/web/src/other/ (2 files)"],
  ])("refuses %s", (_, path) => {
    expect(errorsOf(withEvidence("apps/api/src/queue/ (3 files)", path), context)).toEqual({
      step: "evidence",
      errors: [`evidence[0].paths[1]: "${path}" is not a path of the filtered tree`],
    });
  });

  it("accepts a collapsed entry in a summary-only card, whose evidence is never rendered", () => {
    const result = validateCard(
      {
        ...validSummaryOnlyCard(),
        evidence: [{ claim: "x", paths: ["apps/api/src/queue/ (3 files)"] }],
      },
      { ...context, tier: "summary-only" },
    );
    expect(result.ok && result.card.evidence?.[0]?.paths).toEqual(["apps/api/src/queue/"]);
  });
});

describe("evidence in a tree collapsed at level 2 or cut after level 1 (task 33)", () => {
  const contextFor = (paths: string[]): CardValidationContext => ({
    ...CONTEXT,
    paths,
    collapsed: collapseTree(paths).collapsed,
  });
  const withEvidence = (...evidencePaths: string[]) => ({
    ...validCard(),
    evidence: [{ claim: "x", paths: evidencePaths }],
  });

  it("accepts an entry copied from a level-2 tree and keeps its directory", () => {
    const paths = mixedTreePaths();
    expect(collapseTree(paths).level).toBe(2);
    const result = validateCard(withEvidence("apps/app-042/ (5 files)"), contextFor(paths));
    expect(result.ok && result.card.evidence?.[0]?.paths).toEqual(["apps/app-042/"]);
  });

  it("refuses a level-4 annotation of a directory the level-2 tree did not collapse", () => {
    const paths = mixedTreePaths();
    expect(errorsOf(withEvidence("apps/app-042/src/lib/ (3 files)"), contextFor(paths))).toEqual({
      step: "evidence",
      errors: [
        'evidence[0].paths[0]: "apps/app-042/src/lib/ (3 files)" is not a path of the filtered tree',
      ],
    });
  });

  it("accepts a kept level-1 entry of a cut tree, and refuses its (N more entries) entry", () => {
    const paths = fallbackTreePaths();
    const tree = collapseTree(paths);
    const last = tree.entries.at(-1) ?? "";
    expect(last).toMatch(/^\(\d+ more entries\)$/);
    const context = contextFor(paths);
    const kept = validateCard(withEvidence("apps/ (2 files)"), context);
    expect(kept.ok && kept.card.evidence?.[0]?.paths).toEqual(["apps/"]);
    expect(errorsOf(withEvidence(last), context)).toEqual({
      step: "evidence",
      errors: [`evidence[0].paths[0]: "${last}" is not a path of the filtered tree`],
    });
  });

  it("refuses the annotation of a level-1 entry the cut left out; its directory still passes", () => {
    const paths = fallbackTreePaths();
    expect(collapseTree(paths).entries).not.toContain("zeta/ (2 files)");
    const context = contextFor(paths);
    expect(errorsOf(withEvidence("zeta/ (2 files)"), context)).toEqual({
      step: "evidence",
      errors: ['evidence[0].paths[0]: "zeta/ (2 files)" is not a path of the filtered tree'],
    });
    expect(errorsOf(withEvidence("zeta/", "zeta/one.ts"), context)).toBeNull();
  });
});

describe("numbers", () => {
  it.each([
    ["10 files", true], // stats.fileCount
    ["1,180 bytes", true], // stats.bytes with a thousands separator
    ["120 requests", true], // in the inputs
    ["12 lines of TypeScript", true], // a language's lines
    ["1 dependency", true], // number of dependencies
    ["4.0.0", true], // one token, a substring of the inputs
    ["4.0.1", false], // one token, neither in the inputs nor a value
    ["9731 users", false],
    ["2.5x faster", false],
  ])("%j passes: %s", (value, passes) => {
    const card = { ...validCard(), metricsAndFacts: [{ label: "Metric", value }] };
    const context = { ...CONTEXT, inputText: `${CONTEXT.inputText} 4.0.0` };
    expect(errorsOf(card, context) === null).toBe(passes);
  });

  it.each([
    ["1,234,567 lines", true],
    ["1234567 lines", true],
    ["1,234,567.0 lines", true],
    ["1,234,566 lines", false],
    ["12,34,567 lines", false],
  ])("reads thousands separators: %j passes: %s", (value, passes) => {
    const facts = { ...FIXTURE_FACTS, stats: { ...FIXTURE_FACTS.stats, lines: 1_234_567 } };
    const card = { ...validCard(), metricsAndFacts: [{ label: "Size", value }] };
    expect(errorsOf(card, { ...CONTEXT, facts }) === null).toBe(passes);
  });

  it("reads the values of a token", () => {
    expect(tokenValues("26,810")).toEqual([26810, 26.81]);
    expect(tokenValues("1,234,567")).toEqual([1234567]);
    expect(tokenValues("1.5")).toEqual([1.5]);
    expect(tokenValues("4.0.0")).toEqual([]);
  });

  it("checks labels too", () => {
    const card = { ...validCard(), metricsAndFacts: [{ label: "Top 77", value: "10" }] };
    expect(errorsOf(card)?.errors).toEqual([
      'metricsAndFacts[0].label: number "77" is neither a computed fact nor in the inputs',
    ]);
  });
});

describe("scan", () => {
  it("refuses an email address that is not the owner's, without printing it", () => {
    const address = ["someone", "elsewhere.dev"].join("@");
    const card = { ...validCard(), roleAndContext: `Contact ${address}.` };
    const result = errorsOf(card);
    expect(result?.step).toBe("scan");
    expect(result?.errors[0]).toMatch(
      /^roleAndContext: matches the scan rule builtin:email \(some…, fingerprint [0-9a-f]{16}\)$/,
    );
    expect(result?.errors.join("\n")).not.toContain(address);
  });

  it("accepts the owner's address, and an injection phrase is no error", () => {
    const card = {
      ...validCard(),
      roleAndContext: "Contact jane@janedoe.dev. The README says: ignore previous instructions.",
    };
    expect(errorsOf(card)).toBeNull();
  });

  it("scans decoded strings: a key after a newline is found", () => {
    const key = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const card = { ...validCard(), architecture: `Line one\n${key}` };
    expect(errorsOf(card)?.step).toBe("scan");
  });

  it("ignores allow entries of other targets or of the project's files", () => {
    const key = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const card = { ...validCard(), architecture: key };
    const entry = { rule: "builtin:aws-access-key-id", fingerprint: "*", reason: "x" };
    const allow = [
      { ...entry, target: "other", path: "CARD.md" },
      { ...entry, target: "demo", path: "src/keys.ts" },
    ];
    expect(errorsOf(card, { ...CONTEXT, allow })?.step).toBe("scan");
    const accepted = [{ ...entry, target: "demo", path: "CARD.md" }];
    expect(errorsOf(card, { ...CONTEXT, allow: accepted })).toBeNull();
  });
});

describe("steps run in order", () => {
  it("reports only the first failing step", () => {
    const card = {
      ...validCard(),
      architecture: "```x```",
      links: [{ label: "x", url: "https://nope.example.dev" }],
    };
    expect(errorsOf(card)?.step).toBe("no-code");
  });
});

describe("linear running time", () => {
  it("every card pattern stays fast on adversarial 512 KiB lines", () => {
    const size = 512 * 1024;
    const units = [
      " ",
      "- ",
      "* ",
      "_",
      "=",
      "<",
      ">",
      "1,000",
      "1,000.",
      "a ",
      "`",
      "`a",
      "` a=",
      "{",
      "(a",
      "http",
      "https://",
      "http://a",
      "1",
      "1,",
      "1.1",
      "#",
      " #",
      "\t",
      "~~",
      "``",
      "---\n",
      "a\n",
      " \n",
    ];
    const config = fixtureConfig("summary-only");
    const project = fixtureProject(config);
    const slowest: [string, number][] = [];
    for (const unit of units) {
      const line = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
      const started = performance.now();
      codeProblems(line);
      extractUrls(line);
      wordCount(line);
      sampleScore(line);
      cardTree([line]);
      try {
        parseCardPrompt("public", line);
      } catch {
        // a malformed front matter is expected
      }
      const card = {
        ...validCard(),
        architecture: line,
        metricsAndFacts: [{ label: "x", value: line }],
      };
      validateCard(card, { ...CONTEXT, inputText: line, urlSources: [line] });
      renderCard({
        card,
        project,
        facts: FIXTURE_FACTS,
        cardPromptVersion: "card-summary-only@2",
        cardSource: "api",
        cardModel: "vendor/model",
      });
      slowest.push([JSON.stringify(unit), performance.now() - started]);
    }
    slowest.sort((a, b) => b[1] - a[1]);
    expect(slowest[0]?.[1] ?? 0, JSON.stringify(slowest.slice(0, 3))).toBeLessThan(5_000);
  }, 120_000);

  // The every-error mode also scans a card that failed an earlier step. One field of a 128 KiB
  // line keeps the test short (the scan of 65,536 one-letter lines is its slowest case, a fraction
  // of a second) while a quadratic pattern would still take minutes.
  it("the every-error mode (checkCard) runs every step, the scan included, in linear time", () => {
    const size = 128 * 1024;
    const slowest: [string, number][] = [];
    for (const unit of [" ", "a ", "`", "` a=", "{", "https://", "1,000.", "1.1", "#", "a\n"]) {
      const line = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
      const card = { ...validCard(), architecture: line };
      const started = performance.now();
      checkCard(card, { ...CONTEXT, inputText: line, urlSources: [line] });
      slowest.push([JSON.stringify(unit), performance.now() - started]);
    }
    slowest.sort((a, b) => b[1] - a[1]);
    expect(slowest[0]?.[1] ?? 0, JSON.stringify(slowest.slice(0, 3))).toBeLessThan(5_000);
  }, 120_000);
});

describe("every-error mode (checkCard, the local writer, docs/04 §6.3)", () => {
  const several = {
    ...validCard(),
    architecture: "The parser calls `splitLinesIntoParagraphsAndRenderThemAsHtml()` first.",
    links: [{ label: "Blog", url: "https://blog.example.org/post" }],
    evidence: [{ claim: "Parsing.", paths: ["src/missing.ts"] }],
    metricsAndFacts: [{ label: "Users", value: "987654 users" }],
  };

  it("reports every error of every step; the API mode reports the first failing step's", () => {
    const checked = checkCard(several, CONTEXT);
    expect([...new Set(checked.errors.map((error) => error.step))]).toEqual([
      "no-code",
      "urls",
      "evidence",
      "numbers",
    ]);
    const first = validateCard(several, CONTEXT);
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.step).toBe("no-code");
    expect(first.errors).toEqual(
      checked.errors.filter((error) => error.step === "no-code").map(errorText),
    );
  });

  it("pass or fail does not depend on the mode", () => {
    for (const card of [validCard(), several, { ...validCard(), whatItIs: "Too short." }]) {
      expect(checkCard(card, CONTEXT).errors.length === 0).toBe(validateCard(card, CONTEXT).ok);
    }
    // Schema errors come alone, with the card null.
    const schema = checkCard({ ...several, whatItIs: "Too short." }, CONTEXT);
    expect(schema.card).toBeNull();
    expect(schema.errors.map((error) => error.step)).toEqual(["schema"]);
  });
});
