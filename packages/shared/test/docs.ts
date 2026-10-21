// Reads the specification in docs/ so that contract tests fail when a document changes.
import { readFileSync } from "node:fs";

export function readDoc(name: string): string {
  return readFileSync(new URL(`../../../docs/${name}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
}

/**
 * The text of the section whose heading line starts with `heading` (for example `"## 2."` or
 * `"### 8.4"`), up to the next heading of the same or a higher level.
 */
export function section(doc: string, heading: string): string {
  const lines = doc.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${heading} `) || line === heading);
  if (start === -1) throw new Error(`heading not found: ${heading}`);
  const level = heading.split(" ")[0]?.length ?? 0;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const match = /^(#+) /.exec(lines[i] ?? "");
    if (match?.[1] !== undefined && match[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

/** The body rows of every markdown table in `text`, as trimmed cells. */
export function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const next = lines[i + 1] ?? "";
    if (line.startsWith("|") && /^\|[-| :]+\|$/.test(next)) {
      i += 2;
      while (i < lines.length && (lines[i] ?? "").startsWith("|")) {
        rows.push(splitRow(lines[i] ?? ""));
        i += 1;
      }
    }
  }
  return rows;
}

function splitRow(line: string): string[] {
  // Cells are separated by `|` outside backticks (`a \| b` stays one cell).
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 1; i < line.length - 1; i += 1) {
    const char = line[i];
    if (char === "`") inCode = !inCode;
    if (char === "\\" && line[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (char === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

/** The contents of every fenced block with the info string `lang`, in document order. */
export function fencedBlocks(text: string, lang: string): string[] {
  const blocks: string[] = [];
  const pattern = new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, "gm");
  for (const match of text.matchAll(pattern)) blocks.push(match[1] ?? "");
  return blocks;
}

/** Every backticked `ASKFOLIO_*` name in `text`. */
export function variableNames(text: string): string[] {
  return [...text.matchAll(/`(ASKFOLIO_[A-Z0-9_]+)`/g)].map((match) => match[1] ?? "");
}
