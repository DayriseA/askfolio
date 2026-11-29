// The renderer's layout rules (docs/04 §6.4, S31), the golden cards, and `cardKey` (docs/04 §6.6).
import { readFile } from "node:fs/promises";
import { CARD_PROMPT_VERSIONS, cardProvenanceLine } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { type CardKeyInput, computeCardKey } from "../../src/cards/card-key.js";
import { NOT_DOCUMENTED, OWNER_SECTION_TITLE, renderCard } from "../../src/cards/render.js";
import type { CardJson } from "../../src/cards/schema.js";
import {
  FIXTURE_FACTS,
  fixtureConfig,
  fixtureProject,
  OWNER_NAME,
  validCard,
  validSummaryOnlyCard,
} from "./fixture.js";

const golden = (name: string) => readFile(new URL(`./golden/${name}`, import.meta.url), "utf8");

const SECTIONS = [
  "## What it is",
  "## Role and context, as stated by the owner",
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
    cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
  });
}

describe("renderCard", () => {
  it.each([
    ["public", validCard(), "card-public.md"],
    ["summary-only", validSummaryOnlyCard(), "card-summary-only.md"],
  ] as const)(
    "renders the golden %s CARD.md, byte-identical on re-render",
    async (tier, card, file) => {
      const markdown = render(card, tier);
      expect(markdown).toBe(await golden(file));
      expect(render(card, tier)).toBe(markdown);
      expect(markdown.includes("### Modules")).toBe(tier === "summary-only");
    },
  );

  it("writes the title, the provenance line and the eight sections in order", () => {
    const markdown = render(validCard(), "private");
    const lines = markdown.split("\n");
    expect(lines[0]).toBe("# Demo");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe(
      "> Card written by a local agent following the public prompt `card-private@5`. Tier: private.",
    );
    expect(lines[2]).not.toMatch(/review/i);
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
    for (const title of [OWNER_SECTION_TITLE, "Challenges and decisions", "Links"]) {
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

  it("lists owner links first and drops the card's duplicates; escapes labels", () => {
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

  it("renders a card without evidence", () => {
    const { evidence: _, ...card } = validCard();
    expect(render(card)).toBe(render(validCard()));
  });

  it("writes the provenance line of the shared renderer", () => {
    expect(render(validCard()).split("\n")[2]).toBe(
      cardProvenanceLine({
        cardSource: "local",
        cardPromptVersion: CARD_PROMPT_VERSIONS.public,
        tier: "public",
      }),
    );
  });
});

describe("the owner's section (docs/04 §6.4, D24, S101 (e))", () => {
  it("holds the agent's text, then the owner's facts verbatim, under its title", () => {
    const markdown = render(validCard(), "public", {
      card: { role: "Student", facts: ["Validated 3 skills of the course", "Graded A"] },
    });
    expect(markdown).toContain(
      "## Role and context, as stated by the owner\n\nSole author of the project.\n\n- Validated 3 skills of the course\n- Graded A\n\n## Stack",
    );
  });

  it("puts no owner fact in Metrics and facts", () => {
    const markdown = render(validCard());
    const metrics = markdown.slice(markdown.indexOf("## Metrics and facts"));
    expect(metrics).not.toContain("Used by 3 teams");
    expect(markdown.indexOf("- Used by 3 teams")).toBeLessThan(markdown.indexOf("## Stack"));
  });

  it("shows the owner's facts alone when the agent's text is empty, and Not documented. when both are", () => {
    const empty = { ...validCard(), roleAndContext: " " };
    expect(render(empty)).toContain(`## ${OWNER_SECTION_TITLE}\n\n- Used by 3 teams\n\n## Stack`);
    expect(render(empty, "public", { card: undefined })).toContain(
      `## ${OWNER_SECTION_TITLE}\n\n${NOT_DOCUMENTED}\n\n## Stack`,
    );
  });
});

describe("computeCardKey", () => {
  const base: CardKeyInput = {
    filesHash: "a".repeat(64),
    project: fixtureProject(fixtureConfig("public")),
    ownerName: OWNER_NAME,
    notesSha256: null,
    cardPromptVersion: "card-public@5",
  };

  it("is a stable lowercase SHA-256", () => {
    expect(computeCardKey(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeCardKey({ ...base })).toBe(computeCardKey(base));
  });

  it.each([
    ["filesHash", { filesHash: "b".repeat(64) }],
    ["owner name", { ownerName: "John Doe" }],
    ["prompt version", { cardPromptVersion: "card-public@6" }],
    ["owner notes", { notesSha256: "c".repeat(64) }],
    ["tier", { project: fixtureProject(fixtureConfig("private")) }],
    ["title", { project: fixtureProject(fixtureConfig("public", { title: "Other" })) }],
    ["hints", { project: fixtureProject(fixtureConfig("public", { hints: { stack: ["Go"] } })) }],
    ["card", { project: fixtureProject(fixtureConfig("public", { card: { role: "Lead" } })) }],
    [
      "restrictions (D25)",
      {
        project: fixtureProject(fixtureConfig("public", { card: { restrictions: ["No names"] } })),
      },
    ],
    [
      "forbidden terms (D25)",
      {
        project: fixtureProject(fixtureConfig("public", { card: { forbiddenTerms: ["Zorblax"] } })),
      },
    ],
  ] as [string, Partial<CardKeyInput>][])("changes with the %s", (_, change) => {
    expect(computeCardKey({ ...base, ...change })).not.toBe(computeCardKey(base));
  });

  it("pins the digest of a fixed fixture: the inputs of §6.6 in order, and no writer (S100 (c))", () => {
    // SHA-256 of the canonical JSON array ["askfolio-card-key", filesHash, tier, title,
    // [[languages], [stack]], [role, context, [facts], [[label, url]]], notes SHA-256 (null),
    // owner name, prompt version], computed outside the code: the array of the CLI before task 53,
    // since a project without the owner's limit adds nothing to it (task 53, review C). Any extra
    // input (a writer, as "local" was before D23) fails this test.
    expect(computeCardKey(base)).toBe(
      "d9ec3b359ddc02a673dcd4c92e05d4419ccbb93a16162c6c65b1fabade8a076f",
    );
  });

  it("adds the owner's limit to the key only when it holds an entry (D25)", () => {
    // The same array with [restrictions], [forbiddenTerms], [forbiddenPatterns] appended to the
    // card overrides.
    const limited = fixtureProject(
      fixtureConfig("public", {
        card: {
          role: "Sole author",
          facts: ["Used by 3 teams"],
          links: [{ label: "Live demo", url: "https://demo.example.dev" }],
          restrictions: ["No names"],
          forbiddenTerms: ["Zorblax"],
          forbiddenPatterns: ["\\bsmic\\w*"],
        },
      }),
    );
    expect(computeCardKey({ ...base, project: limited })).toBe(
      "bc967e6e662c87c2c6dda578ccd9b4732e07a508d7a8732b6c92b5df25d1b369",
    );
    const empty = fixtureProject(
      fixtureConfig("public", {
        card: {
          role: "Sole author",
          facts: ["Used by 3 teams"],
          links: [{ label: "Live demo", url: "https://demo.example.dev" }],
          restrictions: [],
          forbiddenTerms: [],
          forbiddenPatterns: [],
        },
      }),
    );
    expect(computeCardKey({ ...base, project: empty })).toBe(computeCardKey(base));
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
