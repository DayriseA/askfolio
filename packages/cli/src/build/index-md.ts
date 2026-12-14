// `index.md` (docs/04-snapshot-and-manifest.md §7): generated, deterministic and date-free, one
// line per project in `askfolio.yaml` order:
//
//   - **<title>** (`project:<id>`, <tier>). <description> Stack: <stack>. Card: `projects/<id>/CARD.md`
//
// The description is the card's `oneLiner`; the stack is the first 3 languages of
// `meta.stack.languages`, then up to 3 `CardJson.stack.frameworks`.
//
// A text is written on one line (whitespace runs collapsed to one space); a
// description gets a final `.` unless it ends with `.`, `!` or `?`; an empty stack is
// `Not documented`; a project whose card is pending (`build --no-cards` before any card) or whose
// card record is missing is described as `Card pending.`. Only projects present in the snapshot
// are listed.
import { type Tier, toWellFormed } from "@askfolio/shared";

/** Languages and frameworks listed on a line. */
export const INDEX_STACK_LANGUAGES = 3;
export const INDEX_STACK_FRAMEWORKS = 3;
/** The description of a project without a card description. */
export const PENDING_DESCRIPTION = "Card pending.";

export type IndexEntry = {
  readonly id: string;
  readonly title: string;
  readonly tier: Tier;
  /** `CardJson.oneLiner`, or `null` when the project has no card record. */
  readonly oneLiner: string | null;
  /** `meta.stack.languages` names, sorted by lines. */
  readonly languages: readonly string[];
  /** `CardJson.stack.frameworks`. */
  readonly frameworks: readonly string[];
};

/** A text on one line: whitespace runs collapsed to one space. */
export function oneLine(text: string): string {
  return toWellFormed(text)
    .split(/\s+/)
    .filter((part) => part !== "")
    .join(" ");
}

function description(oneLiner: string | null): string {
  const text = oneLiner === null ? "" : oneLine(oneLiner);
  if (text === "") return PENDING_DESCRIPTION;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** How a line of `index.md` starts: the project's title, scope and tier. */
export function indexLineStart(entry: Pick<IndexEntry, "id" | "title" | "tier">): string {
  return `- **${oneLine(entry.title)}** (\`project:${entry.id}\`, ${entry.tier}). `;
}

/** How a line of `index.md` ends: the path of the project's card. */
export function indexLineEnd(id: string): string {
  return ` Card: \`projects/${id}/CARD.md\``;
}

/** One line of `index.md`. */
export function indexLine(entry: IndexEntry): string {
  const stack = [
    ...entry.languages.slice(0, INDEX_STACK_LANGUAGES),
    ...entry.frameworks.slice(0, INDEX_STACK_FRAMEWORKS),
  ]
    .map(oneLine)
    .filter((name) => name !== "");
  return `${indexLineStart(entry)}${description(entry.oneLiner)} Stack: ${stack.length === 0 ? "Not documented" : stack.join(", ")}.${indexLineEnd(entry.id)}`;
}

/** The whole `index.md`, ending with one newline. */
export function renderIndex(ownerName: string, entries: readonly IndexEntry[]): string {
  const header = `# Projects of ${oneLine(ownerName)}`;
  if (entries.length === 0) return `${header}\n`;
  return `${header}\n\n${entries.map(indexLine).join("\n")}\n`;
}
