// The owner's limit on what a card names (D25, docs/04-snapshot-and-manifest.md §6.3): the terms
// of `card.forbiddenTerms`, matched as whole words, and the patterns of `card.forbiddenPatterns`,
// which the rendered `CARD.md` and the project's line of `index.md` must not hold, compared on
// folded texts (`caselessText` of `@askfolio/shared`; the matchers are `terms.ts`'). The sentences
// of `card.restrictions` are followed by the writer and read by the reviewer; no program checks
// them.
//
// Terms and patterns are private (D25): what this module returns names an entry by its key and
// position (`card.forbiddenTerms[1]`, `card.forbiddenPatterns[0]`, positions from 0 as in every
// message of `askfolio.yaml` and of `card check`) and the place where it was found, never the
// entry nor any text around it.
//
// Decisions (this module, recorded in docs/04 §6.3): the published texts are compared as folded,
// part by part (the title, the provenance line, each H2 section of
// `CARD.md` with its heading, and the project's line of `index.md`), so a term split by a line
// break inside a section is found; every string of `card.json` (`evidence` and the fields the tier
// does not render included, since the build's card record under `.askfolio/reports/` keeps the
// whole card) and the owner's own fields of `askfolio.yaml` that the card shows verbatim (`title`,
// `card.facts[]`, `card.links[]`, a link's label and URL apart) are compared too, as written, so
// that the message can say who must change what, and so that a term the renderer escapes (a
// label's `[`, a line's leading `#`) is found all the same. A term in text the CLI generates (a
// heading or a label of `CARD.md`, the provenance line, the project's id or tier in `index.md`, a
// computed language name) is reported as such: neither the writer nor `card.json` can remove it,
// only the owner (the term, or the project's id or title); a section whose heading holds the term
// is named by its position, never by its heading.
import { caselessText, type ProjectConfig } from "@askfolio/shared";
import { indexLine } from "../build/index-md.js";
import type { CardFacts } from "./inputs.js";
import { NOT_DOCUMENTED } from "./render.js";
import type { CardJson } from "./schema.js";
import { type LimitMatcher, limitMatchers, matchesFolded } from "./terms.js";
import { stringLeaves } from "./validate.js";

export { forbiddenPatternKey, forbiddenTermKey, holdsForbiddenTerm } from "./terms.js";

/**
 * The line of `index.md` of a project (docs/04 §7) as the build writes it: the card's `oneLiner`
 * and frameworks (`null` for a project without a current card record), the languages of its
 * `meta.json`.
 */
export function projectIndexLine(
  project: Pick<ProjectConfig, "id" | "title" | "tier">,
  languages: readonly string[],
  card: Pick<CardJson, "oneLiner" | "stack"> | null,
): string {
  return indexLine({
    id: project.id,
    title: project.title,
    tier: project.tier,
    oneLiner: card?.oneLiner ?? null,
    languages,
    frameworks: card?.stack.frameworks ?? [],
  });
}

/** Where a term was found; the term itself is never part of it. */
export type TermFinding = {
  /** `card.forbiddenTerms[<n>]` or `card.forbiddenPatterns[<n>]`. */
  readonly key: string;
  /** The parts of the published texts that hold it, in order. */
  readonly places: readonly string[];
  /** The fields of `card.json` that hold it (empty when the card JSON was not given). */
  readonly fields: readonly string[];
  /** The owner's own fields of `askfolio.yaml`, shown verbatim by the card, that hold it. */
  readonly ownerFields: readonly string[];
  /** The kinds of text the CLI generates that hold it (`a heading of CARD.md`, …), in order. */
  readonly generated: readonly string[];
};

/** Labels the renderer writes in `CARD.md` (docs/04 §6.4), whatever the card says. */
const CARD_LABELS: readonly string[] = [
  "Languages:",
  "Frameworks:",
  "Infrastructure:",
  "Tools:",
  "Files:",
  "Lines:",
  "Last commit:",
  "lines)",
  NOT_DOCUMENTED,
  "**Challenge.**",
  "**Decision.**",
  "**Rationale.**",
];

type Part = {
  /** The name of the part when its heading does not hold the term. */
  readonly place: string;
  /** Its name when its heading holds the term: by position only. */
  readonly anonymous: string;
  /** The heading the CLI generates, `null` for the title and the provenance line. */
  readonly heading: string | null;
  readonly folded: string;
};

/** The parts of a rendered `CARD.md` (docs/04 §6.4), each with its text. */
function cardParts(markdown: string): Part[] {
  const parts: { place: string; anonymous: string; heading: string | null; lines: string[] }[] = [];
  let sections = 0;
  markdown.split("\n").forEach((line, index) => {
    if (index === 0) {
      const place = "the title of CARD.md";
      parts.push({ place, anonymous: place, heading: null, lines: [line] });
    } else if (index === 2 && line.startsWith("> ")) {
      const place = "the provenance line of CARD.md";
      parts.push({ place, anonymous: place, heading: null, lines: [line] });
    } else if (line.startsWith("## ")) {
      sections += 1;
      parts.push({
        place: `section "${line.slice(3)}" of CARD.md`,
        anonymous: `section ${sections} of CARD.md`,
        heading: line.slice(3),
        lines: [line],
      });
    } else parts.at(-1)?.lines.push(line);
  });
  return parts.map((part) => ({
    place: part.place,
    anonymous: part.anonymous,
    heading: part.heading,
    folded: caselessText(part.lines.join("\n")),
  }));
}

/**
 * The texts the CLI generates in the card and its line of `index.md`, by kind: the headings and
 * labels of `CARD.md`, its provenance line, the project's id and tier and the fixed words of the
 * line of `index.md`, and the language names the CLI computed.
 */
function generatedTexts(
  markdown: string,
  project: Pick<ProjectConfig, "id" | "tier">,
  languages: readonly string[],
): { kind: string; folded: string }[] {
  const lines = markdown.split("\n");
  const texts: { kind: string; text: string }[] = [
    ...lines
      .filter((line) => line.startsWith("## ") || line.startsWith("### "))
      .map((line) => ({ kind: "a heading of CARD.md", text: line.replace(/^#+ /, "") })),
    ...(lines[2]?.startsWith("> ")
      ? [{ kind: "the provenance line of CARD.md", text: lines[2] }]
      : []),
    ...CARD_LABELS.map((text) => ({ kind: "a label of CARD.md", text })),
    { kind: "the project's id", text: `project:${project.id}` },
    { kind: "the project's id", text: `projects/${project.id}/CARD.md` },
    { kind: "the project's tier", text: project.tier },
    ...["Stack:", "Card:", "Card pending.", "Not documented"].map((text) => ({
      kind: "a label of index.md",
      text,
    })),
    ...languages.map((text) => ({ kind: "a language name the CLI computed", text })),
  ];
  return texts.map(({ kind, text }) => ({ kind, folded: caselessText(text) }));
}

/** The owner's fields of `askfolio.yaml` that the card shows verbatim (docs/04 §6.3, §6.4). */
function ownerFieldTexts(project: Pick<ProjectConfig, "title" | "card">): [string, string][] {
  return [
    ["title", project.title],
    ...(project.card?.facts ?? []).map((fact, i): [string, string] => [`card.facts[${i}]`, fact]),
    // A link's label and URL apart: the rendered card never holds them as one text.
    ...(project.card?.links ?? []).flatMap((link, i): [string, string][] => [
      [`card.links[${i}]`, link.label],
      [`card.links[${i}]`, link.url],
    ]),
  ];
}

/**
 * Every entry of `card.forbiddenTerms` and `card.forbiddenPatterns` that the rendered card or the
 * project's line of `index.md` holds, with where it was found. `card` is the card JSON when there is one to name fields of;
 * `languages` are the language names the CLI computed (`meta.stack.languages`).
 */
export function forbiddenTermFindings(input: {
  readonly project: Pick<ProjectConfig, "id" | "tier" | "title" | "card">;
  readonly markdown: string;
  readonly indexLine: string;
  readonly languages: readonly string[];
  readonly card: CardJson | null;
}): TermFinding[] {
  const terms: LimitMatcher[] = limitMatchers(input.project.card);
  if (terms.length === 0) return [];
  const index: Part = {
    place: "the project's line of index.md",
    anonymous: "the project's line of index.md",
    heading: null,
    folded: caselessText(input.indexLine),
  };
  const parts = [...cardParts(input.markdown), index];
  const leaves = (input.card === null ? [] : stringLeaves(input.card)).map((leaf) => ({
    field: leaf.pointer,
    folded: caselessText(leaf.text),
  }));
  const owner = ownerFieldTexts(input.project).map(([field, text]) => ({
    field,
    folded: caselessText(text),
  }));
  // The catalogue of what the CLI may generate decides the remedy only, and only for a text the
  // card or its line of index.md actually holds (a label of a section this card does not render,
  // or the fallback of a pending card, is not part of it).
  const published = [caselessText(input.markdown), index.folded].join("\n");
  const generated = generatedTexts(input.markdown, input.project, input.languages).filter((g) =>
    published.includes(g.folded),
  );
  const findings: TermFinding[] = [];
  for (const term of terms) {
    const holds = (folded: string) => matchesFolded(folded, term);
    const places = parts
      .filter((part) => holds(part.folded))
      .map((part) =>
        part.heading !== null && holds(caselessText(part.heading)) ? part.anonymous : part.place,
      );
    const fields = [...new Set(leaves.filter((l) => holds(l.folded)).map((l) => l.field))];
    const ownerFields = [...new Set(owner.filter((o) => holds(o.folded)).map((o) => o.field))];
    const kinds = [...new Set(generated.filter((g) => holds(g.folded)).map((g) => g.kind))];
    // A finding exists when the rendered card, its line of index.md as written, a string of
    // card.json, or an owner's field the card shows verbatim (the title, an entry of card.facts, a
    // link's label or URL, each compared alone, so a pattern anchored with ^ and $ that matches the
    // field is found though the rendered section around it no longer matches) holds the term or
    // the pattern; the catalogue of generated texts only names who can remove it.
    if (places.length + fields.length + ownerFields.length === 0) continue;
    findings.push({ key: term.key, places, fields, ownerFields, generated: kinds });
  }
  return findings;
}

/**
 * What a finding says, without a remedy: `card.forbiddenTerms[1] is in section "Highlights" of
 * CARD.md, the project's line of index.md (card.json: oneLiner, highlights[2]); the owner's own
 * card.facts[0] of askfolio.yaml holds it`. Never the term, never a text of the card, never a
 * heading that holds the term.
 */
export function describeTermFinding(finding: TermFinding): string {
  const fieldList = finding.fields.join(", ");
  const where =
    finding.places.length > 0
      ? finding.places.join(", ")
      : finding.fields.length > 0
        ? `card.json: ${fieldList}`
        : "the card";
  const fields =
    finding.fields.length === 0 || finding.places.length === 0 ? "" : ` (card.json: ${fieldList})`;
  const owner =
    finding.ownerFields.length === 0
      ? ""
      : `; the owner's own ${finding.ownerFields.join(", ")} of askfolio.yaml ${finding.ownerFields.length === 1 ? "holds" : "hold"} it`;
  const generated =
    finding.generated.length === 0
      ? ""
      : `; text the CLI generates holds it (${finding.generated.join(", ")})`;
  return `${finding.key} is in ${where}${fields}${owner}${generated}`;
}

/**
 * What to do about a finding (`card check`, `build`): the writer rewrites the fields of
 * `card.json`; a term in the owner's own field, or in text the CLI generates, is the owner's to
 * resolve in `askfolio.yaml`, which makes the card stale (the lists are inputs of `cardKey`).
 */
export function termFindingRemedy(id: string, finding: TermFinding): string {
  const remedies: string[] = [];
  const ownerOnly = finding.ownerFields.length > 0 || finding.generated.length > 0;
  if (finding.fields.length > 0 || !ownerOnly) {
    remedies.push(
      `rewrite .askfolio/cards/${id}/card.json without it, then run: askfolio card check ${id}`,
    );
  }
  if (finding.ownerFields.length > 0) {
    remedies.push(
      `the card's writer cannot remove it: ask the owner to change ${finding.ownerFields.join(", ")} or ${finding.key} in askfolio.yaml, then run: askfolio card prepare ${id}`,
    );
  }
  if (finding.generated.length > 0) {
    remedies.push(
      `the CLI generates that text, so the card's writer cannot remove it: only the owner can resolve it, by changing ${finding.key}, or the project's id or title, in askfolio.yaml; then run: askfolio card prepare ${id}`,
    );
  }
  return remedies.join("; ");
}

/**
 * The terms of `card.forbiddenTerms` that a rendered card or its line of `index.md` holds (D25,
 * docs/04 §6.3): the card of a prepared directory, with the facts it was rendered with.
 */
export function cardTermFindings(
  project: ProjectConfig,
  markdown: string,
  facts: CardFacts,
  card: CardJson,
): TermFinding[] {
  const languages = facts.stack.languages.map((language) => language.name);
  return forbiddenTermFindings({
    project,
    markdown,
    indexLine: projectIndexLine(project, languages, card),
    languages,
    card,
  });
}

/** One error per finding (`card check`): where the term is and what to do, never the term. */
export function termErrors(
  id: string,
  findings: readonly TermFinding[],
): { key: string; message: string }[] {
  return findings.map((finding) => ({
    key: finding.key,
    message: `${describeTermFinding(finding)}; ${termFindingRemedy(id, finding)}`,
  }));
}

/** One message for every finding (`build`): each place, then what to do, once. */
export function termFailure(id: string, findings: readonly TermFinding[]): string {
  const merged: TermFinding = {
    key: findings.map((finding) => finding.key).join(", "),
    places: [],
    fields: [...new Set(findings.flatMap((finding) => finding.fields))],
    ownerFields: [...new Set(findings.flatMap((finding) => finding.ownerFields))],
    generated: [...new Set(findings.flatMap((finding) => finding.generated))],
  };
  return `${findings.map(describeTermFinding).join("; ")}; ${termFindingRemedy(id, merged)}`;
}
