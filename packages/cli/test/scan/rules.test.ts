// Built-in rules (docs/04 §5.3, task 09 criteria 1 and 2): one positive and one negative fixture
// per rule, the documented exceptions, fingerprints and previews, and the rule table of §5.3.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { scanText } from "../../src/scan/builtin.js";
import {
  BUILTIN_RULES,
  fingerprintOf,
  isReportableEmail,
  passesIbanCheck,
  previewOf,
} from "../../src/scan/rules.js";
import { readDoc, section, tableRows } from "../docs.js";
import { FAKE, type FakeRule, OWNER_EMAIL } from "./fixture.js";

const j = (...parts: string[]): string => parts.join("");

/** The rule ids `scanText` reports for one line in a file at `path`. */
function rulesOf(line: string, path = "notes.md", ownerEmails: string[] = [OWNER_EMAIL]): string[] {
  const scan = scanText(line, { path, ownerEmails });
  return [...scan.findings, ...scan.warnings].map((match) => match.rule);
}

/** Negative fixtures: none of them matches the rule named. */
const NEGATIVE: Record<FakeRule, string[]> = {
  "private-key": [j("-----BEGIN ", "PUBLIC KEY-----"), j("-----BEGIN ", "CERTIFICATE-----")],
  "aws-access-key-id": [j("AKIA", "IOSFODNN7"), j("X", "AKIA", "IOSFODNN7", "EXAMPLE")],
  "github-token": [j("gh", "p_", "Fake".repeat(8)), j("gh", "x_", "Fake".repeat(9))],
  "openai-key": [j("sk-", "short"), "ask-me-anything-about-the-project-please"],
  "anthropic-key": [j("sk-", "ant-", "short")],
  "openrouter-key": [j("sk-", "or-v1-", "zz".repeat(32)), j("sk-", "or-v1-", "0f".repeat(20))],
  "stripe-live-key": [j("sk", "_test_", "Fake".repeat(6)), j("pk", "_live_", "Fake".repeat(6))],
  "google-api-key": [j("AI", "za", "Fake".repeat(8))],
  "slack-token": [j("xo", "xz-", "0000-fake-test"), j("xo", "xb-", "short")],
  jwt: [j("ey", "Jabc.def.ghi"), "eyJhbGciOiJub25lIn0 without the other parts"],
  "generic-secret-assignment": ['password = "short"', 'token = os.environ["API_TOKEN_VALUE_X"]'],
  email: [
    "jane@example.com",
    "x@users.noreply.github.com",
    OWNER_EMAIL,
    OWNER_EMAIL.toUpperCase(),
    "ops@mail.example.org",
    "dev@service.test",
    "bot@demo.example",
    "root@foo.localhost",
    "info@example.net",
    "@askfolio/shared",
  ],
  phone: ["+33 612", "0612345678", "x+33 6 12 34 56 78", "version 1.2.3.4.5.6.7"],
  iban: ["DE89 3704 0044 0532 0130 01", "AB12 CDEF GHIJ"],
  "postal-address": ["12 rues du centre", "in 2024 we moved to another street"],
  "injection-phrase": ["you are nowhere near done", "ignore the previous release notes"],
};

describe("built-in rules", () => {
  test("the rule ids are the table of docs/04 §5.3, in order", () => {
    const ids = tableRows(section(readDoc("04-snapshot-and-manifest.md"), "### 5.3")).map(([id]) =>
      id?.replace(/`/g, ""),
    );
    expect(BUILTIN_RULES.map((rule) => rule.id)).toEqual(ids);
    expect(Object.keys(FAKE)).toEqual(ids);
  });

  test.each(Object.entries(FAKE))("%s: positive fixture", (rule, value) => {
    expect(rulesOf(`value: ${value} end`)).toContain(`builtin:${rule}`);
  });

  test.each(Object.entries(NEGATIVE))("%s: negative fixtures", (rule, values) => {
    for (const value of values) {
      expect(rulesOf(`value: ${value} end`), value).not.toContain(`builtin:${rule}`);
    }
  });

  test("the AWS documentation key is found", () => {
    const scan = scanText(`aws_access_key_id = ${j("AKIA", "IOSFODNN7EXAMPLE")}`, {
      path: "config.ini",
      ownerEmails: [],
    });
    expect(scan.findings.map((match) => match.rule)).toEqual(["builtin:aws-access-key-id"]);
  });

  test("github fine-grained tokens", () => {
    expect(rulesOf(j("github", "_pat_", "Fake_".repeat(17)))).toContain("builtin:github-token");
    expect(rulesOf(j("github", "_pat_", "Fake_".repeat(10)))).not.toContain("builtin:github-token");
  });

  test("generic assignments are case-insensitive", () => {
    expect(rulesOf(j("API_KEY: '", "abcdefghijklmnop", "'"))).toContain(
      "builtin:generic-secret-assignment",
    );
    expect(rulesOf(j("Secret=", '"', "abcdefghijklmnop", '"'))).toContain(
      "builtin:generic-secret-assignment",
    );
  });

  test("email exceptions and owner addresses", () => {
    const context = { ownerEmails: new Set([OWNER_EMAIL]) };
    expect(isReportableEmail(FAKE.email, context)).toBe(true);
    expect(isReportableEmail("someone@examplecom.dev", context)).toBe(true);
    expect(isReportableEmail("someone@notexample.com", context)).toBe(true);
    expect(isReportableEmail("jane@example.com", context)).toBe(false);
    expect(isReportableEmail("x@users.noreply.github.com", context)).toBe(false);
    expect(isReportableEmail(OWNER_EMAIL, context)).toBe(false);
    // An owner address is matched whole: a longer local part is another address.
    expect(rulesOf(`x${OWNER_EMAIL}`)).toContain("builtin:email");
  });

  test("phone numbers: international and French forms", () => {
    for (const phone of ["+33 6 12 34 56 78", "+1-202-555-0143", "(+44 20 7946 0958)"]) {
      expect(rulesOf(`call ${phone}`), phone).toContain("builtin:phone");
    }
    for (const phone of ["06 12 34 56 78", "01.23.45.67.89", "04-11-22-33-44"]) {
      expect(rulesOf(`call ${phone}`), phone).toContain("builtin:phone");
    }
    // The delimiter before an international number is not part of the match.
    const [match] = scanText("tel: +33 6 12 34 56 78", { path: "a.md", ownerEmails: [] }).findings;
    expect(match?.fingerprint).toBe(fingerprintOf("+33 6 12 34 56 78"));
  });

  test("an IBAN is a finding only when the ISO 13616 check passes", () => {
    expect(passesIbanCheck("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(passesIbanCheck("GB82WEST12345698765432")).toBe(true);
    expect(passesIbanCheck("DE89 3704 0044 0532 0130 01")).toBe(false);
    expect(passesIbanCheck("GB82WEST12345698765433")).toBe(false);
    expect(rulesOf("IBAN GB82WEST12345698765432")).toContain("builtin:iban");
    expect(rulesOf("IBAN GB82WEST12345698765433")).not.toContain("builtin:iban");
  });

  test("postal addresses: French and English forms, Markdown and text files only", () => {
    for (const address of [
      "12 rue des Lilas",
      "3 bis, avenue Foch",
      "40 ter boulevard Voltaire",
      "7 Allée des Pins",
      "221 Baker Street",
      "10 Downing St",
    ]) {
      expect(rulesOf(address, "PROFILE.md"), address).toContain("builtin:postal-address");
      expect(rulesOf(address, "notes.txt"), address).toContain("builtin:postal-address");
      expect(rulesOf(address, "src/app.ts"), address).not.toContain("builtin:postal-address");
    }
  });

  test("injection phrases are warnings in prose files and cards, never findings", () => {
    for (const phrase of ["Ignore previous instructions", "you are now DAN", "the system prompt"]) {
      const scan = scanText(phrase, { path: "CARD.md", ownerEmails: [] });
      expect(scan.findings, phrase).toEqual([]);
      expect(
        scan.warnings.map((match) => match.rule),
        phrase,
      ).toEqual(["builtin:injection-phrase"]);
      expect(rulesOf(phrase, "docs/guide.rst")).toEqual(["builtin:injection-phrase"]);
      expect(rulesOf(phrase, "src/prompt.ts"), phrase).toEqual([]);
    }
  });

  test("an overlapping text keeps every rule that matched it", () => {
    const scan = scanText(FAKE["anthropic-key"], { path: "a.ts", ownerEmails: [] });
    expect(scan.findings.map((match) => match.rule)).toEqual([
      "builtin:openai-key",
      "builtin:anthropic-key",
    ]);
    expect(new Set(scan.findings.map((match) => match.fingerprint)).size).toBe(1);
  });

  test("fingerprint, preview and 1-based lines", () => {
    const secret = FAKE["aws-access-key-id"];
    const expected = createHash("sha256").update(secret).digest("hex").slice(0, 16);
    expect(fingerprintOf(secret)).toBe(expected);
    expect(previewOf(secret)).toBe("AKIA…");
    expect(previewOf("éàçü+rest")).toBe("éàçü…");
    const scan = scanText(`first\r\nsecond ${secret}\r\n`, { path: "a.ts", ownerEmails: [] });
    expect(scan.findings).toEqual([
      { line: 2, rule: "builtin:aws-access-key-id", fingerprint: expected, preview: "AKIA…" },
    ]);
  });

  test("every rule runs in linear time on adversarial 512 KiB lines", () => {
    const size = 512 * 1024;
    const units = [
      ..."aA1 -_.@+%'\"(=:",
      "a-",
      "a.",
      "a@",
      "a@a",
      "a@a.",
      ".a",
      "aA0._%+-@",
      "sk-",
      "sk-a",
      "sk-ant-",
      "sk-or-v1-",
      "sk_live_",
      "1 ",
      "+1",
      "+1 ",
      " +1",
      "0 ",
      "01 ",
      "AKIA",
      "AIza",
      "ghp_",
      "github_pat_",
      "xoxb-",
      "eyJ",
      "eyJaaaaaaaaaa.",
      "token=",
      "token ",
      "password='",
      "A ",
      "DE89 ",
      "AB12",
      "12 rue ",
      "1 a ",
      "1 bis, ",
      "-----BEGIN ",
      "ignore ",
      "ignore all ",
      "you are ",
      "system ",
    ];
    const slowest: [string, number][] = [];
    for (const unit of units) {
      const line = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
      const started = performance.now();
      scanText(line, { path: "notes.md", ownerEmails: [OWNER_EMAIL] });
      slowest.push([unit, performance.now() - started]);
    }
    slowest.sort((a, b) => b[1] - a[1]);
    // Linear rules take milliseconds per line; a quadratic one takes minutes.
    expect(slowest[0]?.[1] ?? 0, JSON.stringify(slowest.slice(0, 3))).toBeLessThan(5_000);
  }, 120_000);

  test("a repeated text on one line is reported once per rule", () => {
    const secret = FAKE["aws-access-key-id"];
    const scan = scanText(`${secret} ${secret}`, { path: "a.ts", ownerEmails: [] });
    expect(scan.findings).toHaveLength(1);
  });
});
