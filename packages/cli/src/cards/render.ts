// `CARD.md` from a validated card (docs/04-snapshot-and-manifest.md §6.3, §6.4): the title, the
// provenance line, then the eight sections in their fixed order, `Not documented.` for an empty
// one. Computed facts and the owner's `card.facts` and `card.links` are added verbatim. Nothing
// variable (no timestamp) is written, so the same inputs give the same bytes.
//
// Decision (S31, recorded in docs/04 §6.4): paragraphs are written as given, with line endings
// normalised to LF, trailing spaces removed, runs of blank lines collapsed to one, and a `#` that
// would start a heading escaped, so a field cannot add a section; Stack is four bullet lines
// `Languages:`, `Frameworks:`, `Infrastructure:`, `Tools:` (an empty list is `Not documented.`);
// Modules (`summary-only` only) are `- **<name>**: <responsibility>`; highlights are bullets;
// challenges are `- **Challenge.** … **Decision.** … **Rationale.** …`; Metrics and facts lists
// the computed facts (`Languages:` with each language's lines, `Files:`, `Lines:`,
// `Last commit:` with the date of `committedAt`), then the owner's facts, then the model's
// metrics as `- <label>: <value>`; Links lists the owner's links, then the model's links whose
// URL the owner did not list, as `- [label](url)`; `evidence` is not rendered.
import { type Link, type ProjectConfig, type Tier, toWellFormed } from "@askfolio/shared";
import type { CardFacts } from "./inputs.js";
import type { CardJson } from "./schema.js";

export const NOT_DOCUMENTED = "Not documented.";

export type CardRenderInput = {
  readonly card: CardJson;
  readonly project: ProjectConfig;
  readonly facts: CardFacts;
  /** `<id>@<version>` of the prompt that produced the card. */
  readonly cardPromptVersion: string;
};

const BLANK_RUN = /\n{3,}/g;
const HEADING_START = /^(\s*)#/;

/** A text as written in the card: LF, no trailing spaces, at most one blank line in a row. */
function clean(text: string): string {
  return toWellFormed(text)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd().replace(HEADING_START, "$1\\#"))
    .join("\n")
    .replace(BLANK_RUN, "\n\n")
    .trim();
}

/** A paragraph, or `Not documented.` when empty. */
function paragraph(text: string): string {
  const value = clean(text);
  return value === "" ? NOT_DOCUMENTED : value;
}

/** A bullet whose continuation lines are indented under it. */
function bullet(text: string): string {
  return `- ${clean(text).split("\n").join("\n  ")}`;
}

function bullets(items: readonly string[]): string {
  return items.length === 0 ? NOT_DOCUMENTED : items.map(bullet).join("\n");
}

/** A text on one line: its lines trimmed and joined with a space. */
function inline(text: string): string {
  return clean(text)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
}

function linkLabel(label: string): string {
  return inline(label).replace(/[\\[\]]/g, (char) => `\\${char}`);
}

function linkUrl(url: string): string {
  return url.replace(/[ ()<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function list(values: readonly string[]): string {
  return values.length === 0 ? NOT_DOCUMENTED : values.map(inline).join(", ");
}

function section(title: string, body: string): string {
  return `## ${title}\n\n${body}`;
}

function stackSection(card: CardJson): string {
  const { stack } = card;
  return [
    `- Languages: ${list(stack.languages)}`,
    `- Frameworks: ${list(stack.frameworks)}`,
    `- Infrastructure: ${list(stack.infrastructure)}`,
    `- Tools: ${list(stack.tools)}`,
  ].join("\n");
}

function architectureSection(card: CardJson, tier: Tier): string {
  const body = paragraph(card.architecture);
  if (tier !== "summary-only") return body;
  const modules = card.modules ?? [];
  const items =
    modules.length === 0
      ? NOT_DOCUMENTED
      : modules
          .map((module) => bullet(`**${inline(module.name)}**: ${module.responsibility}`))
          .join("\n");
  return `${body}\n\n### Modules\n\n${items}`;
}

function challengesSection(card: CardJson): string {
  return bullets(
    card.challengesAndDecisions.map(
      (entry) =>
        `**Challenge.** ${inline(entry.challenge)} **Decision.** ${inline(entry.decision)} **Rationale.** ${inline(entry.rationale)}`,
    ),
  );
}

/** The computed facts added to "Metrics and facts". */
export function computedFactLines(facts: CardFacts): string[] {
  const lines: string[] = [];
  if (facts.stack.languages.length > 0) {
    const languages = facts.stack.languages
      .map((language) => `${language.name} (${language.lines} lines)`)
      .join(", ");
    lines.push(`Languages: ${languages}`);
  }
  lines.push(`Files: ${facts.stats.fileCount}`);
  lines.push(`Lines: ${facts.stats.lines}`);
  lines.push(`Last commit: ${facts.committedAt.slice(0, 10)}`);
  return lines;
}

function metricsSection(input: CardRenderInput): string {
  const items = [
    ...computedFactLines(input.facts),
    ...(input.project.card?.facts ?? []),
    ...input.card.metricsAndFacts.map((metric) => `${inline(metric.label)}: ${metric.value}`),
  ];
  return bullets(items);
}

function linksSection(input: CardRenderInput): string {
  const owner: readonly Link[] = input.project.card?.links ?? [];
  const ownerUrls = new Set(owner.map((link) => link.url));
  const links = [...owner, ...input.card.links.filter((link) => !ownerUrls.has(link.url))];
  if (links.length === 0) return NOT_DOCUMENTED;
  return links.map((link) => `- [${linkLabel(link.label)}](${linkUrl(link.url)})`).join("\n");
}

/** Renders `CARD.md`. */
export function renderCard(input: CardRenderInput): string {
  const { card, project } = input;
  const blocks = [
    `# ${inline(project.title)}`,
    `> Card generated with the public prompt \`${input.cardPromptVersion}\` and reviewed by the owner. Tier: ${project.tier}.`,
    section("What it is", paragraph(card.whatItIs)),
    section("Role and context", paragraph(card.roleAndContext)),
    section("Stack", stackSection(card)),
    section("Architecture", architectureSection(card, project.tier)),
    section("Highlights", bullets(card.highlights)),
    section("Challenges and decisions", challengesSection(card)),
    section("Metrics and facts", metricsSection(input)),
    section("Links", linksSection(input)),
  ];
  return `${blocks.join("\n\n")}\n`;
}
