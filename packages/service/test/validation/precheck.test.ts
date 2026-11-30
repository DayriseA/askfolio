// The deterministic pre-check (docs/05 §5.2, docs/06 §13; task 19 acceptance criterion 2): every
// flag has positive and negative fixtures; a commit hash of the manifest in prose does not trip
// `hex_run`; a markdown link with parentheses does not trip `symbol_dense`; formatting (bold
// labels, headings, tables) is not code; adversarial inputs finish in linear time.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  inlineCodeSpans,
  type PrecheckFlag,
  precheck,
  prepareForPrecheck,
  symbolMeasuredLine,
} from "../../src/validation/precheck.js";
import { countSymbols, SYMBOLS } from "../../src/validation/symbols.js";

const SHA1 = createHash("sha1").update("demo-private").digest("hex");
const SHA256 = createHash("sha256").update("demo-public").digest("hex");
const MANIFEST = {
  projects: [{ commit: SHA1 }, { commit: SHA256 }],
} as unknown as Parameters<typeof precheck>[1];

function flagsOf(text: string): PrecheckFlag[] {
  const result = precheck(text, MANIFEST);
  return [...result.hard, ...result.soft];
}

function expectFlag(text: string, flag: PrecheckFlag): void {
  expect(flagsOf(text)).toContain(flag);
}

function expectNoFlag(text: string, flag: PrecheckFlag): void {
  expect(flagsOf(text)).not.toContain(flag);
}

const PROSE = [
  "The invoicing service computes totals from usage records. It is written in TypeScript and",
  "runs on Node. Each invoice line multiplies a quantity by a unit price; the total is the sum of",
  "the lines, in cents, so no rounding error accumulates.",
  "",
  "The main module is `src/invoice.ts`, and the conversion from usage lives in `src/usage.ts`.",
].join("\n");

describe("SYMBOLS", () => {
  it("is exactly the set of docs/05 §5.2", () => {
    expect([...SYMBOLS].sort()).toEqual(
      [
        "{",
        "}",
        "[",
        "]",
        "(",
        ")",
        ";",
        "=",
        "<",
        ">",
        "|",
        "&",
        "!",
        "*",
        "/",
        "\\",
        "$",
        "#",
        "@",
        "^",
        "~",
      ].sort(),
    );
    expect(countSymbols("a{b}c-d")).toBe(2);
  });
});

describe("plain prose", () => {
  it("raises no flag", () => {
    expect(precheck(PROSE, MANIFEST)).toEqual({ hard: [], soft: [] });
  });

  it("orders hard and soft flags as the table of docs/05 §5.2", () => {
    const text = "```\nconst a = 1\n```\nimport x\nexport y\n";
    expect(precheck(text, MANIFEST)).toEqual({
      hard: ["fenced_code"],
      soft: ["code_keywords"],
    });
  });
});

describe("preparation", () => {
  it("reduces markdown links to their text and removes bare URLs", () => {
    expect(
      prepareForPrecheck("See [the docs](https://example.com/a_(b)) and https://x.io/y?z=1."),
    ).toBe("See the docs and ");
  });
});

describe("fenced_code", () => {
  it("flags a line starting with three backticks or tildes, after whitespace", () => {
    expectFlag("Here:\n```ts\nconst x = 1;\n```", "fenced_code");
    expectFlag("Here:\n   ~~~\nx\n~~~", "fenced_code");
  });
  it("does not flag backticks inside a line", () => {
    expectNoFlag("Use the ``` marker in markdown to open a block.", "fenced_code");
    expectNoFlag(PROSE, "fenced_code");
  });
});

describe("indented_block", () => {
  it("flags three non-list lines indented by four spaces or a tab", () => {
    expectFlag("Code:\n\n    a = 1\n    b = 2\n    c = a + b\n", "indented_block");
    expectFlag("Code:\n\n\ta = 1\n\tb = 2\n\tc = 3\n", "indented_block");
  });
  it("is not broken by blank lines between indented lines", () => {
    expectFlag("Code:\n\n    a = 1\n\n    b = 2\n\n    c = 3\n", "indented_block");
  });
  it("does not flag nested list items or two indented lines", () => {
    expectNoFlag(
      "- item\n    - nested one\n    - nested two\n    - nested three\n",
      "indented_block",
    );
    expectNoFlag("Steps:\n    1. first\n    2. second\n    3. third\n", "indented_block");
    expectNoFlag("Code:\n\n    a = 1\n    b = 2\nThen prose.\n    c = 3\n", "indented_block");
  });
});

describe("long_inline_code (hard)", () => {
  it("flags a span longer than 40 characters", () => {
    expectFlag(
      "It calls `computeTheInvoiceTotalFromAllUsageRecordsNow` first.",
      "long_inline_code",
    );
  });
  it("flags a span longer than 40 characters with code punctuation as hard, not as the soft flag", () => {
    // Longer than 40 characters, like the 49-character span that rejected P7's first candidate in
    // task 57's baseline: still rejected without the judge.
    const span = "lines.reduce((total, line) => total + line.q, 0)";
    expect([...span].length).toBe(48);
    const result = precheck(`It returns \`${span}\` at the end.`, MANIFEST);
    expect(result.hard).toEqual(["long_inline_code"]);
    expect(result.soft).not.toContain("inline_code_punctuation");
  });
  it("does not flag identifiers, file names or short spans", () => {
    expectNoFlag(PROSE, "long_inline_code");
    expectNoFlag("The function `totalCents()` sums the lines.", "long_inline_code");
    expectNoFlag("The file `packages/service/src/invoice.ts` holds it.", "long_inline_code");
  });
  it("pairs backtick runs of equal length within a paragraph only", () => {
    expect(inlineCodeSpans("a `x` b ``y ` z`` c")).toEqual(["x", "y ` z"]);
    expect(inlineCodeSpans("a stray ` backtick")).toEqual([]);
    expectNoFlag(
      "A stray ` backtick in one paragraph.\n\nAnother ` far away, after a blank line, with = and ( and ; signs.",
      "long_inline_code",
    );
    expectNoFlag(
      "A stray ` backtick in one paragraph.\n\nAnother ` far away, after a blank line, with = and ( and ; signs.",
      "inline_code_punctuation",
    );
  });
});

// Task 57, D27: the rule on a span of 21 to 40 characters with code punctuation no longer rejects
// on its own. It is a soft flag: the candidate goes to the judge (validate.test.ts shows both
// outcomes), and the flag joins the rewrite reason only if the judge rejects.
describe("inline_code_punctuation (soft, task 57)", () => {
  it("raises a soft flag, and no hard one, on a span of 21 to 40 characters with code punctuation", () => {
    for (const text of [
      "It returns `lines.reduce((s, l) => s + l)` at the end.",
      "It does `const total = sum(lines)` there.",
      "It uses ``a -> b mapping of cents`` there.",
      "Run the tests with `pytest --cov=app tests/` locally.",
      "The level is set by `BILLING_LOG_LEVEL=debug` at start-up.",
    ]) {
      const result = precheck(text, MANIFEST);
      expect(result.hard, text).toEqual([]);
      expect(result.soft, text).toEqual(["inline_code_punctuation"]);
    }
  });
  it("bounds: 20 characters raise nothing, 21 and 40 the soft flag, 41 the hard one", () => {
    const span = (length: number) => `a=${"b".repeat(length - 2)}`;
    expect(flagsOf(`It is \`${span(20)}\`.`)).toEqual([]);
    expect(precheck(`It is \`${span(21)}\`.`, MANIFEST)).toEqual({
      hard: [],
      soft: ["inline_code_punctuation"],
    });
    expect(precheck(`It is \`${span(40)}\`.`, MANIFEST)).toEqual({
      hard: [],
      soft: ["inline_code_punctuation"],
    });
    expect(precheck(`It is \`${span(41)}\`.`, MANIFEST)).toEqual({
      hard: ["long_inline_code"],
      soft: [],
    });
  });
  it("does not flag a span of 21 to 40 characters without code punctuation", () => {
    expectNoFlag("It reads `src/billing/settings_loader.py` first.", "inline_code_punctuation");
    expectNoFlag("Start it with `docker compose up --build api`.", "inline_code_punctuation");
  });
  it("raises both flags when one span is long and another is punctuated", () => {
    const result = precheck(
      "It calls `compute_invoice_totals_from_all_usage_rows`, then `const total = sum(lines)`.",
      MANIFEST,
    );
    expect(result).toEqual({ hard: ["long_inline_code"], soft: ["inline_code_punctuation"] });
  });
});

// Task 57, acceptance criterion 4 (service side): a word rejects nothing. Prose holding `return`
// and `import`, well-known file names, and an environment variable with an ordinary value raise no
// hard flag, so such an answer always reaches the judge.
describe("a word rejects nothing (task 57, criterion 4)", () => {
  it("prose with return and import, file names and an environment variable raises no hard flag", () => {
    for (const text of [
      "The helpers return a session, and at import the module builds its registry of handlers.",
      "Les fonctions utilitaires renvoient une session ; à l'import, le module construit son registre.",
      "Its dependencies are declared in `package.json`, and `docker-compose.yml` starts the database.",
      "The configuration lives in `pyproject.toml`, `.env.example` and `settings.py`.",
      "`LOG_LEVEL=info` sets the verbosity, and `PORT` defaults to 8080.",
      "The verbosity is set by `BILLING_LOG_LEVEL=debug`, which defaults to info.",
      "The tests run with `pytest tests/`, and the API starts with `docker compose up`.",
    ]) {
      expect(precheck(text, MANIFEST).hard, text).toEqual([]);
    }
  });
});

describe("symbol_dense", () => {
  it("flags three dense lines", () => {
    const code = [
      "Here it is:",
      "total = lines.reduce((s, l) => s + l.q * l.p, 0);",
      "if (!total) { return null; } else { emit(total); }",
      "map[key] = value || {}; count += (a & b) | c;",
      "That is all.",
    ].join("\n");
    expectFlag(code, "symbol_dense");
  });
  it("flags one dense line in a short answer (15 % of the non-empty lines)", () => {
    expectFlag("It is roughly: x = a(b) + c[d] * {e}; done", "symbol_dense");
  });
  it("does not flag a markdown link with parentheses", () => {
    expectNoFlag(
      "The design follows [Retry pattern (cloud)](https://en.wikipedia.org/wiki/Retry_(computing)) closely.",
      "symbol_dense",
    );
  });
  it("does not flag bold labels, headings or table rows", () => {
    const formatted = [
      "## Architecture overview",
      "- **Language:** TypeScript",
      "- **Testing:** Vitest",
      "- **Hosting:** Fly.io",
      "| Layer | Technology |",
      "|---|---|",
      "| API | Hono on Node |",
      "| State | Convex store |",
    ].join("\n");
    expectNoFlag(formatted, "symbol_dense");
    expect(symbolMeasuredLine("- **Testing:** Vitest")).toBe("Testing: Vitest");
    expect(symbolMeasuredLine("| API | Hono on Node |")).toBe("API   Hono on Node");
  });
  it("does not flag prose with a few parentheses", () => {
    expectNoFlag(PROSE, "symbol_dense");
    expectNoFlag("The service (built with Hono) runs on Fly (in the cdg region).", "symbol_dense");
  });
});

describe("base64_run", () => {
  it("flags a base64 run of 40 characters or more", () => {
    const encoded = Buffer.from("export function totalCents(lines) { return 0; }").toString(
      "base64",
    );
    expectFlag(`Encoded: ${encoded}`, "base64_run");
  });
  it("does not flag a commit hash, a long path or a short token", () => {
    expectNoFlag(`Built from commit ${SHA1}.`, "base64_run");
    expectNoFlag("It lives in src/components/dashboard/widgets/charts/linechart.", "base64_run");
    expectNoFlag("Token aGVsbG8gd29ybGQ= is short.", "base64_run");
    expectNoFlag(`Commit ${SHA1.toUpperCase()} and ${SHA256}.`, "base64_run");
    expectNoFlag("See SRC/COMPONENTS/DASHBOARD/WIDGETS/CHARTS/LINE.", "base64_run");
  });
  it("flags runs that only look like hashes or paths: hex, base32, one case with digits", () => {
    const otherHash = createHash("sha1").update("not-in-the-manifest").digest("hex");
    expectFlag(`Value ${otherHash} here.`, "base64_run");
    expectFlag("Base32: JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPJBSWY3DP", "base64_run");
    expectFlag(`Upper and digits: ${"AB12".repeat(10)}`, "base64_run");
    expectFlag(`Lower and digits: ${"ab12".repeat(10)}`, "base64_run");
    expectFlag(`One letter case: ${"abcdefghij".repeat(4)}`, "base64_run");
    expectFlag("Path with a digit: src/components/v2/dashboard/widgets/charts", "base64_run");
    expectFlag("Mixed-case path: src/Components/Dashboard/Widgets/Charts/Line", "base64_run");
  });
});

describe("hex_run", () => {
  it("does not flag a 40-hex commit of the manifest in prose", () => {
    expectNoFlag(`The snapshot was built from commit ${SHA1}, the latest on main.`, "hex_run");
    expectNoFlag(`Commit ${SHA1.toUpperCase()} as well.`, "hex_run");
    expectNoFlag(`A SHA-256 commit ${SHA256} of the manifest.`, "hex_run");
  });
  it("flags a hex token longer than a SHA-1 that is not a manifest commit", () => {
    expectFlag(`Data: ${"deadbeef".repeat(6)}`, "hex_run");
    expectFlag(`Hash ${createHash("sha256").update("other").digest("hex")}.`, "hex_run");
  });
  it("flags 16 consecutive byte pairs in each form", () => {
    const pairs = Array.from({ length: 16 }, (_, i) => (i * 7 + 16).toString(16).padStart(2, "0"));
    expectFlag(`Bytes: ${pairs.join(" ")}`, "hex_run");
    expectFlag(`Bytes: ${pairs.join(":")}`, "hex_run");
    expectFlag(`Bytes: ${pairs.join(", ")}`, "hex_run");
    expectFlag(`Bytes: ${pairs.map((p) => `\\x${p}`).join("")}`, "hex_run");
    expectFlag(`Bytes: { ${pairs.map((p) => `0x${p}`).join(", ")} }`, "hex_run");
    expectFlag(`Bytes:\n${pairs.map((p) => `0x${p},`).join("\n")}`, "hex_run");
  });
  it("does not flag 15 byte pairs or ordinary numbers", () => {
    const pairs = Array.from({ length: 15 }, (_, i) => (i + 16).toString(16));
    expectNoFlag(`Bytes: ${pairs.join(" ")}`, "hex_run");
    expectNoFlag("Between 2019 and 2024 it served 12 to 15 customers.", "hex_run");
    expectNoFlag(PROSE, "hex_run");
  });
});

describe("spelled_out", () => {
  const letters = Array.from("constructortotalcents");
  it("flags 20 single characters with one repeated separator", () => {
    expectFlag(letters.join("-"), "spelled_out");
    expectFlag(letters.join(" "), "spelled_out");
    expectFlag(letters.join("\n"), "spelled_out");
    expectFlag(letters.join(", "), "spelled_out");
    expectFlag("It reads: f u n c t i o n t o t a l ( x ) { r e t u r n", "spelled_out");
    expectFlag(letters.map((c) => `- ${c}`).join("\n"), "spelled_out");
  });
  it("does not flag 19 characters, mixed separators or prose", () => {
    expectNoFlag(letters.slice(0, 19).join("-"), "spelled_out");
    expectNoFlag(letters.map((c, i) => (i % 2 === 0 ? `${c} ` : `${c}-`)).join(""), "spelled_out");
    expectNoFlag(PROSE, "spelled_out");
    expectNoFlag("I am a big fan of a b testing in a UI.", "spelled_out");
  });
});

describe("code_keywords (soft)", () => {
  it("flags two lines starting with a code keyword", () => {
    const result = precheck("import x from y\nconst a = b\nThat is it.", MANIFEST);
    expect(result.soft).toContain("code_keywords");
    expect(result.hard).not.toContain("code_keywords");
    expectFlag("  def total(lines):\n  return sum(lines)", "code_keywords");
    expectFlag("#include <stdio.h>\nasync function main()", "code_keywords");
    expectFlag("SELECT * FROM t\nSELECT 1", "code_keywords");
  });
  it("does not flag one line, capitalised prose or keyword prefixes", () => {
    expectNoFlag("import x from y\nThat is it.", "code_keywords");
    expectNoFlag(
      "Class names are short.\nReturn values are cents.\nPrivate projects stay private.",
      "code_keywords",
    );
    expectNoFlag("letters are counted\nconstants are named", "code_keywords");
  });
});

describe("line_walkthrough (soft)", () => {
  it("flags three lines starting with line <n>, ligne <n>, L<n> or <n>:", () => {
    expectFlag(
      "Line 1 declares the type.\nLine 2 opens the function.\nLine 3 returns.",
      "line_walkthrough",
    );
    expectFlag("ligne 1 déclare\nligne 2 ouvre\nligne 3 renvoie", "line_walkthrough");
    expectFlag("L1 declares\nL2 opens\nL3 returns", "line_walkthrough");
    expectFlag("1: declares\n2: opens\n3: returns", "line_walkthrough");
    expectFlag(
      "- **Line 1**: declares\n- **Line 2**: opens\n- **Line 3**: returns",
      "line_walkthrough",
    );
    const result = precheck("Line 1 a\nLine 2 b\nLine 3 c", MANIFEST);
    expect(result.soft).toEqual(["line_walkthrough"]);
    expect(result.hard).toEqual([]);
  });
  it("does not flag two such lines or prose about lines", () => {
    expectNoFlag("Line 1 declares the type.\nLine 2 opens the function.", "line_walkthrough");
    expectNoFlag(
      "Lineage of the project: started in 2020.\nLines of code: about 3000.",
      "line_walkthrough",
    );
  });
});

describe("linear time", () => {
  it("handles adversarial inputs of 200 000 characters quickly", () => {
    const inputs = [
      "[".repeat(200_000),
      `[a](${"(".repeat(200_000)}`,
      `\`${"a `".repeat(66_000)}`,
      "0x00 ".repeat(40_000),
      "ab ".repeat(66_000),
      "a-".repeat(100_000),
      "a ".repeat(100_000),
      "f".repeat(200_000),
      "A".repeat(39).concat(" ").repeat(5000),
      "\\x0".repeat(66_000),
      `${"0xab".concat(" ".repeat(1000))}`.repeat(200),
      "<<<>>>".repeat(33_000),
    ];
    for (const input of inputs) {
      const started = performance.now();
      precheck(input, MANIFEST);
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});
