// The specifics docs/13-integration-guide.md gives its reader, against the widget's code: the
// attributes, the states, the theming properties and their defaults, the CSP entry for Turnstile,
// and the path of the built file (task 39).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { OBSERVED_ATTRIBUTES } from "../src/attributes.js";
import { STYLES } from "../src/styles.js";
import { TURNSTILE_SCRIPT_URL } from "../src/turnstile.js";
import { readDoc } from "./transcripts.js";

const DOC = readDoc("13-integration-guide.md");

function section(start: string, end: string): string {
  const from = DOC.indexOf(start);
  const to = DOC.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`section ${start} not found in docs/13`);
  return DOC.slice(from, to);
}

/** The first cell of each `| \`name\` | … |` row of a markdown table, with its second cell. */
function rows(text: string): [string, string][] {
  const result: [string, string][] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const [name, value] = line
      .slice(1, -1)
      .split(" | ")
      .map((cell) => cell.trim());
    if (name !== undefined && value !== undefined) result.push([name.slice(1, -1), value]);
  }
  return result;
}

describe("docs/13-integration-guide.md against the widget", () => {
  test("its attribute table is the element's observed attributes", () => {
    const names = rows(section("### 3.2 Attributes", "### 3.3")).map(([name]) => name);
    expect([...names].sort()).toEqual([...OBSERVED_ATTRIBUTES].sort());
  });

  test("its theming table holds the 16 custom properties with their light defaults", () => {
    const properties = rows(section("### 3.6 Theming", "## 4."));
    expect(properties).toHaveLength(16);
    for (const [name, value] of properties) {
      const fallback = value.slice(1, -1);
      expect(STYLES, name).toContain(`var(${name},${fallback.replaceAll(", ", ",")})`);
    }
  });

  test("it lists every state", () => {
    const states = [
      "unavailable",
      "idle",
      "waiting",
      "streaming",
      "verifying",
      "limited",
      "budget-exhausted",
      "error",
    ];
    const list = section("### 3.5 The element's API", "### 3.6");
    for (const state of states) expect(list, state).toContain(`\`${state}\``);
  });

  test("its CSP entries name the host of the Turnstile script", () => {
    const origin = new URL(TURNSTILE_SCRIPT_URL).origin;
    const csp = section("### 4.1 Content Security Policy", "### 4.2");
    expect(csp).toContain(`script-src 'self' ${origin};`);
    expect(csp).toContain(`frame-src ${origin};`);
  });

  test("it names the built file the Vite configuration writes", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const config = readFileSync(join(here, "../vite.config.ts"), "utf8");
    expect(config).toContain('fileName: () => "askfolio-chat.js"');
    expect(DOC).toContain("packages/widget/dist/askfolio-chat.js");
  });
});
