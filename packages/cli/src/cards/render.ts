// `CARD.md` from a validated card (docs/04-snapshot-and-manifest.md §6.3, §6.4): the title, the
// provenance line of a card written by a local agent (`cardProvenanceLine` of @askfolio/shared,
// which the snapshot validator also checks), then the eight sections in their fixed order, `Not
// documented.` for an empty one. The second section is the owner's (D24): its title says the
// owner states it, and it holds the agent's `roleAndContext`, then the owner's `card.facts`
// verbatim. Computed facts and the owner's `card.links` are added verbatim. Nothing variable (no
// timestamp) is written, so the same inputs give the same bytes.
//
// Decision (S31, recorded in docs/04 §6.4): texts are written as given, with line endings
// normalised to LF, leading and trailing spaces removed from every line, runs of blank lines
// collapsed to one, and a backslash before a line that would start a block: a heading (`#`), a
// setext underline (`-` or `=` only), a block quote (`>`), a code fence (three backticks or
// tildes), a thematic break (`***`, `___`, `- - -`) or raw HTML (`<`). So agent and owner text never
// adds a section, a heading or a code block; lists stay. Stack is four bullet lines
// `Languages:`, `Frameworks:`, `Infrastructure:`, `Tools:` (an empty list is `Not documented.`);
// Modules (`summary-only` only) are `- **<name>**: <responsibility>`; highlights are bullets;
// challenges are `- **Challenge.** … **Decision.** … **Rationale.** …`; the owner's section is
// `roleAndContext`, then, when the owner gave facts, a blank line and one bullet per `card.facts`
// entry, in the order of `askfolio.yaml` (S101 (e)); Metrics and facts lists the computed facts
// (`Languages:` with each language's lines, `Files:`, `Lines:`, `Last commit:` with the date of
// `committedAt`), then the card's metrics as `- <label>: <value>`; Links lists the owner's links, then the card's links whose
// URL the owner did not list, as `- [label](url)`; `evidence` is not rendered.
import {
  cardProvenanceLine,
  codePointLength,
  estimatedCardTokens,
  type Link,
  type ProjectConfig,
  type Tier,
  toWellFormed,
} from "@askfolio/shared";
import type { CardFacts } from "./inputs.js";
import type { CardJson } from "./schema.js";

export const NOT_DOCUMENTED = "Not documented.";

/** The title of the owner's section (docs/04 §6.4, D24, S101 (e)). */
export const OWNER_SECTION_TITLE = "Role and context, as stated by the owner";

export type CardRenderInput = {
  readonly card: CardJson;
  readonly project: ProjectConfig;
  readonly facts: CardFacts;
  /** `<id>@<version>` of the prompt that produced the card. */
  readonly cardPromptVersion: string;
};

const BLANK_RUN = /\n{3,}/g;
/** Starts of a heading, a block quote, raw HTML or a code fence. */
const BLOCK_START = /^(?:[#><]|`{3}|~{3})/;
/** A setext heading underline. */
const SETEXT_UNDERLINE = /^[-=]+$/;
/** A thematic break: three or more `*`, `_` or `-`, spaces allowed between them. */
const THEMATIC_BREAK = /^([*_-])(?:[ \t]*\1){2,}$/;

/** A trimmed line, escaped with a backslash when it would start a Markdown block. */
export function escapeBlockStart(line: string): string {
  const blockStart =
    BLOCK_START.test(line) || SETEXT_UNDERLINE.test(line) || THEMATIC_BREAK.test(line);
  return blockStart ? `\\${line}` : line;
}

/**
 * A text as written in the card: LF, every line trimmed and escaped by `escapeBlockStart`, at
 * most one blank line in a row.
 */
function clean(text: string): string {
  return toWellFormed(text)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => escapeBlockStart(line.trim()))
    .join("\n")
    .replace(BLANK_RUN, "\n\n")
    .trim();
}

/** A paragraph, or `Not documented.` when empty. */
function paragraph(text: string): string {
  const value = clean(text);
  return value === "" ? NOT_DOCUMENTED : value;
}

/** A bullet whose non-empty continuation lines are indented under it. */
function bullet(text: string): string {
  const lines = clean(text)
    .split("\n")
    .map((line, index) => (index === 0 || line === "" ? line : `  ${line}`));
  return `- ${lines.join("\n")}`;
}

function bullets(items: readonly string[]): string {
  return items.length === 0 ? NOT_DOCUMENTED : items.map(bullet).join("\n");
}

/** A text on one line: its lines trimmed and joined with a space. */
function inline(text: string): string {
  // Not escaped: an inline text never starts a line of the card on its own (a bullet re-cleans
  // its whole text, the title follows `# `).
  return toWellFormed(text)
    .split(/\r\n?|\n/)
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

/** The owner's section: the agent's `roleAndContext`, then the owner's `card.facts` verbatim. */
function ownerSection(input: CardRenderInput): string {
  const text = clean(input.card.roleAndContext);
  const facts = input.project.card?.facts ?? [];
  const parts = [...(text === "" ? [] : [text]), ...(facts.length === 0 ? [] : [bullets(facts)])];
  return parts.length === 0 ? NOT_DOCUMENTED : parts.join("\n\n");
}

function metricsSection(input: CardRenderInput): string {
  const items = [
    ...computedFactLines(input.facts),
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
    cardProvenanceLine({
      cardSource: "local",
      cardPromptVersion: input.cardPromptVersion,
      tier: project.tier,
    }),
    section("What it is", paragraph(card.whatItIs)),
    section(OWNER_SECTION_TITLE, ownerSection(input)),
    section("Stack", stackSection(card)),
    section("Architecture", architectureSection(card, project.tier)),
    section("Highlights", bullets(card.highlights)),
    section("Challenges and decisions", challengesSection(card)),
    section("Metrics and facts", metricsSection(input)),
    section("Links", linksSection(input)),
  ];
  return `${blocks.join("\n\n")}\n`;
}

/** The size of a rendered card (docs/07 §2.10, D24): characters (code points) and the estimate. */
export type CardSize = { readonly chars: number; readonly estimatedTokens: number };

export function cardSize(markdown: string): CardSize {
  const chars = codePointLength(markdown);
  return { chars, estimatedTokens: estimatedCardTokens(chars) };
}

/** The size line of `card check` (S101 (h)). */
export function cardSizeLine(size: CardSize): string {
  return `card: ${size.chars} characters (about ${size.estimatedTokens} tokens)`;
}

/**
 * Why a rendered card is refused by the guardrail `limits.maxCardChars` (docs/04 §6.3, D24), or
 * `null` when it is within it. The message names the limit and the key to raise.
 */
export function cardTooLarge(size: CardSize, maxCardChars: number): string | null {
  if (size.chars <= maxCardChars) return null;
  return `CARD.md would hold ${size.chars} characters, over limits.maxCardChars (${maxCardChars}); shorten the card, or raise defaults.limits.maxCardChars in askfolio.yaml`;
}
