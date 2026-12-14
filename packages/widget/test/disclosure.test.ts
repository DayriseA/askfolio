// The official AI disclosure the widget shows and the headless client exports (rule 13).
import { readDoc } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import { AI_DISCLOSURE } from "../src/disclosure.js";
import { COPY } from "../src/i18n.js";

describe("AI_DISCLOSURE", () => {
  test("is panel.disclosure in both languages, as docs/08 §8 and docs/06 §10 give it", () => {
    expect(AI_DISCLOSURE.en).toBe(COPY.en["panel.disclosure"]);
    expect(AI_DISCLOSURE.fr).toBe(COPY.fr["panel.disclosure"]);
    expect(readDoc("08-widget.md")).toContain(
      `| \`panel.disclosure\` | ${AI_DISCLOSURE.en} | ${AI_DISCLOSURE.fr} |`,
    );
    const item = readDoc("06-security-and-abuse.md");
    expect(item).toContain(`en: "${AI_DISCLOSURE.en}"`);
    expect(item).toContain(`fr: "${AI_DISCLOSURE.fr}"`);
    expect(Object.isFrozen(AI_DISCLOSURE)).toBe(true);
  });
});
