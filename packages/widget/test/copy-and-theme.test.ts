// Acceptance criterion 8: the copy table of docs/08-widget.md §8, parsed from the document, is the
// widget's table in both languages, key by key and string by string. Theming (§13): the 16
// custom properties with their documented light defaults.
import { describe, expect, test } from "vitest";
import { COPY, t } from "../src/i18n.js";
import { STYLES } from "../src/styles.js";
import { readDoc } from "./transcripts.js";

const DOC = readDoc("08-widget.md");

function section(start: string, end: string): string {
  const from = DOC.indexOf(start);
  const to = DOC.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`section ${start} not found in docs/08`);
  return DOC.slice(from, to);
}

/** Rows `| \`name\` | a | b |` of a markdown table, as `[name, a, b]`. */
function rows(text: string): [string, string, string][] {
  const result: [string, string, string][] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line
      .slice(1, -1)
      .split(" | ")
      .map((cell) => cell.trim());
    const [name, first, second] = cells;
    if (name === undefined || first === undefined || second === undefined) continue;
    result.push([name.slice(1, -1), first, second]);
  }
  return result;
}

describe("copy table (docs/08 §8)", () => {
  const table = rows(section("## 8. UI copy", "## 9."));

  test("the document table is parsed", () => {
    expect(table.length).toBeGreaterThan(70);
  });

  test("every key of the document exists in en and fr with the documented text", () => {
    for (const [key, en, fr] of table) {
      expect(COPY.en, key).toHaveProperty([key]);
      expect(COPY.fr, key).toHaveProperty([key]);
      expect(COPY.en[key as keyof typeof COPY.en], key).toBe(en);
      expect(COPY.fr[key as keyof typeof COPY.fr], key).toBe(fr);
    }
  });

  test("the widget has no key the document does not list", () => {
    const documented = table.map(([key]) => key).sort();
    expect(Object.keys(COPY.en).sort()).toEqual(documented);
    expect(Object.keys(COPY.fr).sort()).toEqual(documented);
  });

  test("placeholders are replaced", () => {
    expect(t("en", "input.counter", { n: 3, max: 4000 })).toBe("3/4000");
    expect(t("fr", "status.reading", { path: "profile/PROFILE.md" })).toBe(
      "Lecture de profile/PROFILE.md",
    );
    expect(t("en", "sources.more", {})).toBe("+{n} more");
  });
});

describe("theming (docs/08 §13)", () => {
  const properties = rows(section("## 13. Theming", "## 14."));

  test("the 16 custom properties are read with their documented light defaults", () => {
    expect(properties).toHaveLength(16);
    for (const [name, value] of properties) {
      const fallback = value.slice(1, -1);
      expect(STYLES, name).toContain(`var(${name},${fallback.replaceAll(", ", ",")})`);
    }
  });

  test("defaults follow prefers-color-scheme", () => {
    expect(STYLES).toContain("@media (prefers-color-scheme:dark)");
  });

  test("the disclosure uses the colours of the assistant bubbles and a minimum size", () => {
    const rule = STYLES.split("\n").find((line) => line.startsWith(".disclosure{")) ?? "";
    expect(rule).toContain("color:var(--_text)!important");
    expect(rule).toContain("background:var(--_surface)!important");
    expect(rule).toContain("font-size:max(12px");
    expect(rule).toContain("display:block!important");
    expect(rule).toContain("visibility:visible!important");
    const assistant = STYLES.split("\n").find((line) => line.startsWith(".assistant{")) ?? "";
    expect(assistant).toContain("background:var(--_surface)");
    expect(assistant).toContain("color:var(--_text)");
  });

  test("launcher and panel are position: fixed; the root resets inherited host styles", () => {
    expect(STYLES).toMatch(/\.launcher\{position:fixed;/);
    expect(STYLES).toMatch(/\.panel\{position:fixed;/);
    expect(STYLES).toMatch(/\.root\{all:initial;/);
  });
});
