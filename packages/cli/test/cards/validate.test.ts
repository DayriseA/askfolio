// The validation steps of docs/04 §6.3 one by one (S32, S68), and linear running time of every
// pattern of the card module on long adversarial lines.

import { describe, expect, it } from "vitest";
import { parseCardPrompt } from "../../src/cards/prompts.js";
import { renderCard } from "../../src/cards/render.js";
import { cardJsonSchemaDocument, wordCount } from "../../src/cards/schema.js";
import {
  type CardCheckError,
  type CardValidationContext,
  checkCard,
  codeProblems,
  extractUrls,
  tokenValues,
} from "../../src/cards/validate.js";
import {
  FIXTURE_FACTS,
  fixtureConfig,
  fixtureProject,
  validCard,
  validSummaryOnlyCard,
} from "./fixture.js";

const CONTEXT: CardValidationContext = {
  projectId: "demo",
  tier: "public",
  ownerEmails: ["jane@janedoe.dev"],
  allow: [],
  paths: ["README.md", "src/parser.ts", "src/render/html.ts"],
  urlSources: ["See https://docs.example.dev/guide/."],
  ownerLinks: ["https://demo.example.dev"],
  forbiddenTerms: [],
  forbiddenPatterns: [],
  inputText: '{"readme":"It handles 120 requests per second."}',
  facts: FIXTURE_FACTS,
};

const errorText = (error: CardCheckError) => `${error.field}: ${error.message}`;

/** The first step that fails and its errors as `<field>: <message>`; `null` when the card passes. */
function errorsOf(card: unknown, context: CardValidationContext = CONTEXT) {
  const { errors } = checkCard(card, context);
  const step = errors[0]?.step;
  if (step === undefined) return null;
  return { step, errors: errors.filter((error) => error.step === step).map(errorText) };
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
    expect(result?.errors).toEqual(["whatItIs: must be at least 40 words, got 2"]);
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
      const result = checkCard(card, { ...CONTEXT, tier });
      expect(result.errors).toEqual([]);
      expect(result.card !== null && "evidence" in result.card).toBe(false);
      const schema = cardJsonSchemaDocument(tier) as { required: string[]; properties: object };
      expect(schema.required).not.toContain("evidence");
      expect(Object.keys(schema.properties)).toContain("evidence");
    },
  );

  it.each(["public", "private", "summary-only"] as const)(
    "%s: a present evidence is still checked",
    (tier) => {
      const base = tier === "summary-only" ? validSummaryOnlyCard() : validCard();
      const card = { ...base, evidence: [{ claim: "x", paths: ["src/rend"] }] };
      expect(errorsOf(card, { ...CONTEXT, tier })).toEqual({
        step: "evidence",
        errors: ['evidence[0].paths[0]: "src/rend" is not a path of the filtered tree'],
      });
      expect(errorsOf({ ...base, evidence: [] }, { ...CONTEXT, tier })).toBeNull();
      expect(errorsOf({ ...base, evidence: null }, { ...CONTEXT, tier })).not.toBeNull();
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

  it("refuses an annotated directory: the tree lists every path", () => {
    const card = { ...validCard(), evidence: [{ claim: "x", paths: ["src/render/ (1 file)"] }] };
    expect(errorsOf(card)?.errors).toEqual([
      'evidence[0].paths[0]: "src/render/ (1 file)" is not a path of the filtered tree',
    ]);
  });

  it("keeps every evidence path as written", () => {
    const evidence = [{ claim: "x", paths: ["./src/render/", "src/parser.ts", "src"] }];
    expect(checkCard({ ...validCard(), evidence }, CONTEXT).card?.evidence).toEqual(evidence);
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
      checkCard(card, { ...CONTEXT, inputText: line, urlSources: [line] });
      renderCard({ card, project, facts: FIXTURE_FACTS, cardPromptVersion: "card-summary-only@5" });
      slowest.push([JSON.stringify(unit), performance.now() - started]);
    }
    slowest.sort((a, b) => b[1] - a[1]);
    // checkCard runs every step, so both 512 KiB fields are scanned too: about 1.6 s alone for the
    // one-letter lines, in proportion with the 128 KiB case below, and three times that when every
    // package's tests run in parallel. The bound leaves room for that load; a quadratic pattern
    // would still take minutes.
    expect(slowest[0]?.[1] ?? 0, JSON.stringify(slowest.slice(0, 3))).toBeLessThan(20_000);
  }, 120_000);

  // checkCard also scans a card that failed an earlier step. One field of a 128 KiB
  // line keeps the test short (the scan of 65,536 one-letter lines is its slowest case, a fraction
  // of a second) while a quadratic pattern would still take minutes.
  it("checkCard runs every step, the scan included, in linear time", () => {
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

describe("every error of every step (checkCard, docs/04 §6.3)", () => {
  const several = {
    ...validCard(),
    architecture: "The parser calls `splitLinesIntoParagraphsAndRenderThemAsHtml()` first.",
    links: [{ label: "Blog", url: "https://blog.example.org/post" }],
    evidence: [{ claim: "Parsing.", paths: ["src/missing.ts"] }],
    metricsAndFacts: [{ label: "Users", value: "987654 users" }],
  };

  it("reports every error of every step, in step order", () => {
    const checked = checkCard(several, CONTEXT);
    expect([...new Set(checked.errors.map((error) => error.step))]).toEqual([
      "no-code",
      "urls",
      "evidence",
      "numbers",
    ]);
    expect(checked.card).not.toBeNull();
  });

  it("reports schema errors alone, with the card null", () => {
    const schema = checkCard({ ...several, whatItIs: "Too short." }, CONTEXT);
    expect(schema.card).toBeNull();
    expect(schema.errors.map((error) => error.step)).toEqual(["schema"]);
  });
});

describe("summary-only schema refinements", () => {
  const summaryOnly = { ...CONTEXT, tier: "summary-only" as const };

  it("fails without modules", () => {
    const { modules: _, ...card } = validSummaryOnlyCard();
    expect(errorsOf(card, summaryOnly)?.errors).toEqual([expect.stringMatching(/^modules: /)]);
  });

  it("fails with 2 challenges", () => {
    const card = validSummaryOnlyCard();
    const two = { ...card, challengesAndDecisions: card.challengesAndDecisions.slice(0, 2) };
    expect(errorsOf(two, summaryOnly)?.errors).toEqual([
      expect.stringMatching(/^challengesAndDecisions: /),
    ]);
  });

  it("fails with a short architecture and unquantified metrics", () => {
    const card = {
      ...validSummaryOnlyCard(),
      architecture: "Too short.",
      metricsAndFacts: [{ label: "Style", value: "clean" }],
    };
    const errors = errorsOf(card, summaryOnly)?.errors ?? [];
    expect(errors).toContain("architecture: must be at least 300 words, got 2");
    expect(errors).toContainEqual(expect.stringMatching(/^metricsAndFacts: must be quantified/));
  });

  it("has minima and no maxima: a long card passes the schema (D24, task 49 criterion 4)", () => {
    const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
    const long = {
      ...validCard(),
      whatItIs: words(200),
      highlights: Array.from({ length: 20 }, (_, i) => `Highlight ${i}.`),
    };
    expect(errorsOf(long)).toBeNull();
    const summary = {
      ...validSummaryOnlyCard(),
      whatItIs: words(200),
      highlights: Array.from({ length: 20 }, (_, i) => `Highlight ${i}.`),
      architecture: words(2000),
      modules: Array.from({ length: 30 }, (_, i) => ({
        name: `module${i}`,
        responsibility: "Does one thing.",
      })),
    };
    expect(errorsOf(summary, summaryOnly)).toBeNull();
    // The minima stay.
    expect(errorsOf({ ...validCard(), highlights: ["a", "b"] })?.errors).toEqual([
      "highlights: Too small: expected array to have >=3 items",
    ]);
  });

  it("the public schema accepts a card without modules", () => {
    const { modules: _, ...card } = validSummaryOnlyCard();
    expect(errorsOf({ ...card, architecture: "Short." })).toBeNull();
  });
});
