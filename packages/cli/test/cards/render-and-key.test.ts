// The renderer's layout rules (docs/04 §6.4, S31) and `cardKey` (docs/04 §6.6).
import { describe, expect, it } from "vitest";
import { computeCardKey } from "../../src/cards/card-key.js";
import { NOT_DOCUMENTED, renderCard } from "../../src/cards/render.js";
import type { CardJson } from "../../src/cards/schema.js";
import { FIXTURE_FACTS, fixtureConfig, fixtureProject, OWNER_NAME, validCard } from "./fixture.js";

const SECTIONS = [
  "## What it is",
  "## Role and context",
  "## Stack",
  "## Architecture",
  "## Highlights",
  "## Challenges and decisions",
  "## Metrics and facts",
  "## Links",
];

function render(
  card: CardJson,
  tier: "public" | "private" | "summary-only" = "public",
  project = {},
) {
  return renderCard({
    card,
    project: fixtureProject(fixtureConfig(tier, project)),
    facts: FIXTURE_FACTS,
    cardPromptVersion: `card-${tier}@1`,
  });
}

describe("renderCard", () => {
  it("writes the title, the provenance line and the eight sections in order", () => {
    const markdown = render(validCard(), "private");
    const lines = markdown.split("\n");
    expect(lines[0]).toBe("# Demo");
    expect(lines[2]).toBe(
      "> Card generated with the public prompt `card-private@1` and reviewed by the owner. Tier: private.",
    );
    expect(lines.filter((line) => line.startsWith("## "))).toEqual(SECTIONS);
    expect(markdown).not.toContain("### Modules");
    expect(markdown.endsWith("\n")).toBe(true);
    expect(markdown.endsWith("\n\n")).toBe(false);
  });

  it("writes Not documented. for empty sections", () => {
    const empty: CardJson = {
      ...validCard(),
      roleAndContext: "  ",
      architecture: "",
      challengesAndDecisions: [],
      links: [],
      metricsAndFacts: [],
    };
    const markdown = render(empty, "summary-only", { card: undefined });
    for (const title of ["Role and context", "Challenges and decisions", "Links"]) {
      expect(markdown).toContain(`## ${title}\n\n${NOT_DOCUMENTED}\n`);
    }
    expect(markdown).toContain(
      `## Architecture\n\n${NOT_DOCUMENTED}\n\n### Modules\n\n${NOT_DOCUMENTED}`,
    );
    expect(markdown).toContain("- Infrastructure: Not documented.");
    // Computed facts are always there.
    expect(markdown).toContain(
      "## Metrics and facts\n\n- Languages: TypeScript (12 lines)\n- Files: 10\n",
    );
  });

  it("keeps a field from adding a heading or a code block", () => {
    const card = {
      ...validCard(),
      architecture: "First.\n## Injected\n\n\n\n   # also\r\nLast.   ",
      highlights: ["One\nTwo", "b", "c"],
    };
    const markdown = render(card);
    expect(markdown).toContain("First.\n\\## Injected\n\n\\# also\nLast.\n");
    expect(markdown.split("\n").filter((line) => line.startsWith("## "))).toEqual(SECTIONS);
    expect(markdown).toContain("- One\n  Two\n");
  });

  it.each([
    ["an ATX heading", "Intro\n  ## Title", "Intro\n\\## Title"],
    ["a setext H2 underline", "Intro\n---", "Intro\n\\---"],
    ["a setext H1 underline", "Role\n===", "Role\n\\==="],
    ["a one-character underline", "Role\n  -  ", "Role\n\\-"],
    ["a block quote", "Intro\n > quoted", "Intro\n\\> quoted"],
    ["a backtick fence", "Intro\n````js", "Intro\n\\````js"],
    ["a tilde fence", "Intro\n~~~", "Intro\n\\~~~"],
    ["a thematic break of stars", "Intro\n\n***", "Intro\n\n\\***"],
    ["a thematic break of underscores", "Intro\n\n_ _ _", "Intro\n\n\\_ _ _"],
    ["a spaced thematic break of dashes", "Intro\n\n- - -", "Intro\n\n\\- - -"],
    ["raw HTML", "Intro\n<div>x</div>", "Intro\n\\<div>x</div>"],
    ["an indented code block", "Intro\n\n    code()", "Intro\n\ncode()"],
  ])("escapes %s at the start of a line", (_, architecture, expected) => {
    const markdown = render({ ...validCard(), architecture });
    expect(markdown).toContain(`## Architecture\n\n${expected}\n\n## Highlights`);
  });

  it.each(["- a list item", "**bold** text", "1. step", "a > b and c < d", "x --- y"])(
    "leaves %j as written",
    (line) => {
      const markdown = render({ ...validCard(), architecture: `Intro\n${line}` });
      expect(markdown).toContain(`## Architecture\n\nIntro\n${line}\n\n## Highlights`);
    },
  );

  it("escapes block starts in bullets and leaves no trailing space on blank lines", () => {
    const card = { ...validCard(), highlights: ["> quoted", "One\n\nTwo\n---", "c"] };
    const markdown = render(card);
    expect(markdown).toContain("## Highlights\n\n- \\> quoted\n- One\n\n  Two\n  \\---\n- c\n");
    expect(markdown).not.toMatch(/ +\n/);
  });

  it("lists owner links first and drops the model's duplicates; escapes labels", () => {
    const card = {
      ...validCard(),
      links: [
        { label: "Same", url: "https://demo.example.dev" },
        { label: "A [b]", url: "https://docs.example.dev/(x)" },
      ],
    };
    const markdown = render(card);
    expect(markdown).toContain(
      "## Links\n\n- [Live demo](https://demo.example.dev)\n- [A \\[b\\]](https://docs.example.dev/%28x%29)\n",
    );
  });

  it("does not render evidence", () => {
    expect(render(validCard())).not.toContain("src/parser.ts");
  });
});

describe("computeCardKey", () => {
  const base = {
    filesHash: "a".repeat(64),
    project: fixtureProject(fixtureConfig("public")),
    ownerName: OWNER_NAME,
    cardPromptVersion: "card-public@1",
    cardModel: "vendor/model",
  };

  it("is a stable lowercase SHA-256", () => {
    expect(computeCardKey(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeCardKey({ ...base })).toBe(computeCardKey(base));
  });

  it.each([
    ["filesHash", { filesHash: "b".repeat(64) }],
    ["owner name", { ownerName: "John Doe" }],
    ["prompt version", { cardPromptVersion: "card-public@2" }],
    ["card model", { cardModel: "vendor/other" }],
    ["tier", { project: fixtureProject(fixtureConfig("private")) }],
    ["title", { project: fixtureProject(fixtureConfig("public", { title: "Other" })) }],
    ["hints", { project: fixtureProject(fixtureConfig("public", { hints: { stack: ["Go"] } })) }],
    ["card", { project: fixtureProject(fixtureConfig("public", { card: { role: "Lead" } })) }],
  ])("changes with the %s", (_, change) => {
    expect(computeCardKey({ ...base, ...change })).not.toBe(computeCardKey(base));
  });

  it("treats absent and empty owner fields alike", () => {
    const absent = fixtureProject(fixtureConfig("public", { hints: undefined, card: undefined }));
    const empty = fixtureProject(
      fixtureConfig("public", {
        hints: { languages: [], stack: [] },
        card: { role: "", facts: [] },
      }),
    );
    expect(computeCardKey({ ...base, project: empty })).toBe(
      computeCardKey({ ...base, project: absent }),
    );
  });
});
