import { describe, expect, test } from "vitest";
import {
  CARD_PROMPT_VERSIONS,
  caselessText,
  codePointLength,
  forbiddenPatternRegExp,
  forbiddenTermRegExp,
  JOB_OFFER_PROMPT_VERSION,
  normaliseOfferText,
  normaliseVisitorText,
  RUBRIC_VERSION,
  SUPPORTED_FORMAT_VERSIONS,
  SYSTEM_PROMPT_VERSION,
  TIERS,
} from "../src/index.js";

describe("caselessText (docs/04 §6.3, D6)", () => {
  const same = (a: string, b: string) => expect(caselessText(a)).toBe(caselessText(b));

  test("folds case, locale-independent, full case folding of ß and final sigma", () => {
    same("Zorblax", "ZORBLAX");
    same("zOrBlAx", "zorblax");
    same("STRASSE", "straße");
    same("STRASSE", "STRAẞE");
    same("ΟΔΟΣ", "οδοσ");
    same("οδος", "ΟΔΟΣ");
    // Dotted capital I folds as Unicode says, whatever the machine's locale.
    expect(caselessText("I")).toBe("i");
    expect(caselessText("Zorblax")).toBe("zorblax");
  });

  test("NFKC: composed and decomposed, full-width and ligatures alike", () => {
    same("Café", "Cafe\u0301");
    same("ｚｏｒｂｌａｘ", "zorblax");
    same("ﬁne", "fine");
  });

  test("white space runs are one space; invisible characters are removed", () => {
    expect(caselessText("Quuxwerk\n  Labs")).toBe("quuxwerk labs");
    expect(caselessText("Quux\u00A0werk")).toBe("quux werk");
    same("Zor\u200Bbl\u00ADax", "zorblax");
    // The full White_Space set: U+0085 (NEXT LINE), which \s and trim() leave out.
    expect(caselessText("Quuxwerk\u0085Labs")).toBe("quuxwerk labs");
    expect(caselessText("\u0085").trim()).toBe("");
  });

  test("lone surrogates do not throw", () => {
    expect(caselessText("a\uD800b")).toBe("a\uFFFDb");
  });
});

describe("forbiddenTermRegExp: whole words on the folded text (docs/04 §6.3, D6)", () => {
  const finds = (term: string, text: string) => {
    const regexp = forbiddenTermRegExp(term);
    if (regexp === null) throw new Error("blank term");
    return regexp.test(caselessText(text));
  };

  test.each([
    ["wy", "WY"],
    ["wy", "the WY project"],
    ["zorblax", "zorblax.co"],
    ["nova", "NOVA AI"],
    ["nova", "nova-coin"],
    ["nova", "nova_coin"],
    ["nova", "nova"],
    ["nova", "nova opens the text"],
    ["nova", "the text ends with nova"],
    ["nova", "café nova, naïve"],
    ["nova", "東京 nova"],
    ["quuxwerk labs", "Quuxwerk\nLabs"],
    [".co", "zorblax.co"],
    [".co", "at zorblax.co."],
    ["c++", "written in C++"],
    ["c++", "c++20"],
  ])("%s is found in %s", (term, text) => {
    expect(finds(term, text)).toBe(true);
  });

  test.each([
    ["wy", "wayward"],
    ["wy", "showy"],
    ["nova", "innovate"],
    ["nova", "NovaCoin"],
    ["nova", "novaai"],
    ["nova", "novaé"],
    ["nova", "énova"],
    ["nova", "Αnova"],
    ["nova", "東京nova"],
    // A combining mark belongs to the word of the letter it follows.
    ["nova", "nova\u0308"],
    ["quuxwerk labs", "quuxwerk labsx"],
    [".co", "zorblax.com"],
    ["c++", "abc++"],
  ])("%s is not found in %s", (term, text) => {
    expect(finds(term, text)).toBe(false);
  });

  test("a term that folds to nothing has no expression", () => {
    expect(forbiddenTermRegExp(" \u0085\u200B")).toBeNull();
  });
});

describe("forbiddenPatternRegExp: flags i and u (docs/04 §6.3, D6)", () => {
  const matches = (pattern: string, text: string) => {
    const regexp = forbiddenPatternRegExp(pattern);
    if (regexp === null) throw new Error("invalid pattern");
    return regexp.test(caselessText(text));
  };

  test("a family of words, in any case", () => {
    expect(matches("\\bnova\\w*", "NovaCoin")).toBe(true);
    expect(matches("\\bnova\\w*", "the NOVA token")).toBe(true);
    expect(matches("\\bnova\\w*", "innovate")).toBe(false);
    expect(matches("NOVA", "nova")).toBe(true);
  });

  test("a lookbehind and a Unicode class", () => {
    expect(matches("(?<=zorblax\\.)co\\b", "zorblax.co")).toBe(true);
    expect(matches("(?<=zorblax\\.)co\\b", "the co-op")).toBe(false);
    expect(matches("\\p{Script=Greek}{4,}", "Αθήνα")).toBe(true);
    expect(matches("\\p{Script=Greek}{4,}", "Athens")).toBe(false);
  });

  test("an invalid pattern has no expression; one that matches the empty text is recognisable", () => {
    expect(forbiddenPatternRegExp("nova(")).toBeNull();
    expect(forbiddenPatternRegExp("x*")?.test("")).toBe(true);
  });
});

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
  expect(SYSTEM_PROMPT_VERSION).toBe("system-v7");
  expect(RUBRIC_VERSION).toBe("rubric-v4");
  expect(JOB_OFFER_PROMPT_VERSION).toBe("job-offer-v3");
  expect(Object.keys(CARD_PROMPT_VERSIONS)).toEqual([...TIERS]);
  expect(CARD_PROMPT_VERSIONS).toEqual({
    public: "card-public@5",
    private: "card-private@5",
    "summary-only": "card-summary-only@5",
  });
});
