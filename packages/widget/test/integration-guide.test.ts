// The specifics docs/13-integration-guide.md gives its reader, against the widget's code: the
// attributes, the states, the theming properties and their defaults, the CSP entry for Turnstile,
// and the path of the built file.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { between, codeRows, readDoc } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import { OBSERVED_ATTRIBUTES } from "../src/attributes.js";
import { STYLES } from "../src/styles.js";
import { TURNSTILE_SCRIPT_URL } from "../src/turnstile.js";

const DOC = readDoc("13-integration-guide.md");

describe("docs/13-integration-guide.md against the widget", () => {
  test("its attribute table is the element's observed attributes", () => {
    const names = codeRows(between(DOC, "### 3.2 Attributes", "### 3.3")).map(([name]) => name);
    expect([...names].sort()).toEqual([...OBSERVED_ATTRIBUTES].sort());
  });

  test("its theming table holds the 16 custom properties with their light defaults", () => {
    const properties = codeRows(between(DOC, "### 3.6 Theming", "## 4.")) as [string, string][];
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
    const list = between(DOC, "### 3.5 The element's API", "### 3.6");
    for (const state of states) expect(list, state).toContain(`\`${state}\``);
  });

  test("its CSP entries name the host of the Turnstile script", () => {
    const origin = new URL(TURNSTILE_SCRIPT_URL).origin;
    const csp = between(DOC, "### 4.1 Content Security Policy", "### 4.2");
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
