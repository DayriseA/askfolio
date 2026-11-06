import { describe, expect, test } from "vitest";
import {
  CARD_PROMPT_VERSIONS,
  codePointLength,
  JOB_OFFER_PROMPT_VERSION,
  normaliseOfferText,
  normaliseVisitorText,
  RUBRIC_VERSION,
  SUPPORTED_FORMAT_VERSIONS,
  SYSTEM_PROMPT_VERSION,
  TIERS,
} from "../src/index.js";

describe("normaliseVisitorText (docs/03 §1)", () => {
  test("NFC", () => {
    expect(normaliseVisitorText("Cafe\u0301")).toBe("Café");
  });

  test("removes C0 and C1 controls except LF and tab", () => {
    expect(normaliseVisitorText("a\u0000b\u0007c\u001bd\u007fe\u0085f\u009fg")).toBe("abcdefg");
    expect(normaliseVisitorText("line 1\r\nline 2\tx")).toBe("line 1\nline 2\tx");
  });

  test("replaces lone surrogates, keeps pairs", () => {
    expect(normaliseVisitorText("a\uD800b\uDC00c")).toBe("a\uFFFDb\uFFFDc");
    expect(normaliseVisitorText("\u{1F600}")).toBe("\u{1F600}");
  });

  test("trims, keeps inner spacing", () => {
    expect(normaliseVisitorText(" \n\t a  b \n ")).toBe("a  b");
  });
});

describe("normaliseOfferText (docs/09 §1)", () => {
  test("adds zero-width removal, space collapse and newline collapse", () => {
    expect(normaliseOfferText("Node\u200B.js\u200C \u200D\u2060\uFEFFdev")).toBe("Node.js dev");
    expect(normaliseOfferText("a    b\u00A0\u00A0c\td")).toBe("a b c\td");
    expect(normaliseOfferText("a\n\n\n\n\nb\n\nc\nd")).toBe("a\n\nb\n\nc\nd");
    expect(normaliseOfferText("x\r\n\r\n\r\ny")).toBe("x\n\ny");
    expect(normaliseOfferText("  Cafe\u0301\u0000  ")).toBe("Café");
  });
});

test("codePointLength counts code points", () => {
  expect(codePointLength("")).toBe(0);
  expect(codePointLength("abc")).toBe(3);
  expect(codePointLength("\u{1F600}a")).toBe(2);
  expect(codePointLength("é")).toBe(1);
});

test("versions", () => {
  expect(SUPPORTED_FORMAT_VERSIONS).toEqual([1]);
  expect(SYSTEM_PROMPT_VERSION).toBe("system-v3");
  expect(RUBRIC_VERSION).toBe("rubric-v1");
  expect(JOB_OFFER_PROMPT_VERSION).toBe("job-offer-v2");
  expect(Object.keys(CARD_PROMPT_VERSIONS)).toEqual([...TIERS]);
  expect(CARD_PROMPT_VERSIONS).toEqual({
    public: "card-public@2",
    private: "card-private@2",
    "summary-only": "card-summary-only@2",
  });
});
