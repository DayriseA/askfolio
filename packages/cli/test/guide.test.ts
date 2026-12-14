// `askfolio guide` (docs/07 §2.11): each guide embedded in the package (docs/12-operator-guide.md,
// docs/13-integration-guide.md with `integration`, docs/14-headless-client.md with `headless`) is
// its document byte for byte, and the command prints it unchanged without a workspace, a variable
// or a file written. The guides' own contracts follow: the operator guide's exit-code table stays
// the CLI's.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEVELOPMENT_DEFAULTS, TURNSTILE_DUMMY_TOKEN } from "@askfolio/shared";
import { fencedBlocks, readDoc, section, tableRows } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import {
  GUIDE_URL,
  guide,
  HEADLESS_GUIDE_URL,
  INTEGRATION_GUIDE_URL,
} from "../src/commands/guide.js";
import { CLI_EXIT_CODES } from "../src/index.js";
import { cli, tempDir } from "./helpers.js";

/** The three guides of `askfolio guide`: the topic that selects each, its document, its copy. */
const GUIDES = [
  {
    command: "askfolio guide",
    topic: [],
    doc: "12-operator-guide.md",
    url: GUIDE_URL,
    name: undefined,
    missing: /operator guide is missing/,
  },
  {
    command: "askfolio guide integration",
    topic: ["integration"],
    doc: "13-integration-guide.md",
    url: INTEGRATION_GUIDE_URL,
    name: "integration guide",
    missing: /integration guide is missing/,
  },
  {
    command: "askfolio guide headless",
    topic: ["headless"],
    doc: "14-headless-client.md",
    url: HEADLESS_GUIDE_URL,
    name: "headless client's guide",
    missing: /headless client's guide is missing/,
  },
] as const;

describe.each(GUIDES)("$command (docs/07 §2.11)", ({ topic, doc, url, name, missing }) => {
  const docUrl = new URL(`../../../docs/${doc}`, import.meta.url);
  const docBytes = () => readFileSync(docUrl);

  test(`prints docs/${doc} byte for byte, with no workspace and no variable`, async () => {
    const dir = await tempDir();
    const result = await cli(["guide", ...topic], { cwd: dir, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(result.stdout, "utf8").equals(docBytes())).toBe(true);
    // No file written, no workspace created.
    expect(readdirSync(dir)).toEqual([]);
  });

  test("--json has no effect, --workspace is ignored, and an invalid variable changes nothing", async () => {
    const dir = await tempDir();
    const invalid = {
      ASKFOLIO_ENV: "bogus",
      ASKFOLIO_LOG_LEVEL: "loud",
      ASKFOLIO_LLM_BASE_URL: "x",
    };
    for (const [argv, env] of [
      [["guide", ...topic, "--json"], {}],
      [["--json", "guide", ...topic], {}],
      [["guide", ...topic, "--workspace", "does-not-exist"], {}],
      [["guide", ...topic], invalid],
    ] as [string[], Record<string, string>][]) {
      const result = await cli(argv, { cwd: dir, env });
      expect(result.code, argv.join(" ")).toBe(0);
      expect(result.stderr, argv.join(" ")).toBe("");
      expect(Buffer.from(result.stdout, "utf8").equals(docBytes()), argv.join(" ")).toBe(true);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test("another argument or an unknown flag is a usage error", async () => {
    const dir = await tempDir();
    expect((await cli(["guide", ...topic, "extra"], { cwd: dir, env: {} })).code).toBe(2);
    expect((await cli(["guide", ...topic, "--all"], { cwd: dir, env: {} })).code).toBe(2);
  });

  test(`the embedded copy is docs/${doc}, UTF-8 text with LF line ends and no other control byte`, () => {
    expect(fileURLToPath(url).replace(/\\/g, "/")).toMatch(
      new RegExp(`/packages/cli/guide/${doc.replaceAll(".", "\\.")}$`),
    );
    const bytes = docBytes();
    expect(readFileSync(url).equals(bytes)).toBe(true);
    expect(Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)).toBe(true);
    const control = [...bytes].filter((b) => (b < 0x20 && b !== 0x0a) || b === 0x7f);
    expect(control).toEqual([]);
    expect(bytes.at(-1)).toBe(0x0a);
  });

  test("a missing guide is an internal error, never an empty output", () => {
    const sink = { text: "", write: (chunk: string) => (sink.text += chunk) };
    expect(() => guide(sink, new URL("./missing-guide.md", docUrl), name)).toThrow(missing);
    expect(sink.text).toBe("");
  });
});

describe("askfolio guide: its topics and its package", () => {
  test("--help gives the usage of the three guides and names their documents; an unknown topic is a usage error naming both topics", async () => {
    const dir = await tempDir();
    const help = await cli(["guide", "--help"], { cwd: dir, env: {} });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("askfolio guide [integration | headless]");
    expect(help.stdout).toContain("docs/12-operator-guide.md");
    expect(help.stdout).toContain("docs/13-integration-guide.md");
    expect(help.stdout).toContain("docs/14-headless-client.md");
    const unknown = await cli(["guide", "client"], { cwd: dir, env: {} });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('unknown guide "client"');
    expect(unknown.stderr).toContain("askfolio guide [integration | headless]");
  });

  test("the package ships the embedded guides", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { files: string[] };
    expect(manifest.files).toContain("guide");
  });
});

describe("the headless client's guide's contract", () => {
  const doc = readDoc("14-headless-client.md");

  test("its path, then its sections, numbered as the guide cites them", () => {
    const headings = doc.split("\n").filter((line) => /^## \d/.test(line));
    expect(headings).toEqual([
      "## 1. A running service and the site's origin",
      "## 2. The client files",
      "## 3. The interface",
      "## 4. What you own",
      "## 5. Behaviour to know",
      "## 6. Content Security Policy and origins",
      "## 7. The checks",
      "## 8. Stop points",
      "## 9. Production, later",
      "## 10. API reference",
    ]);
    expect(doc.indexOf("## The path")).toBeLessThan(doc.indexOf("## 1."));
  });

  test("it names every stop point, the consent for the storage included", () => {
    for (const stop of [
      "**Stop point: the production Turnstile widget and its hostnames,**",
      "**stop point: the production service URL.**",
      "**Stop point: content that is not the site owner's.**",
      "**Stop point: the contact address shown to visitors.**",
      "**Stop point: the wording of the privacy page,**",
      "**Stop point: consent for the storage.**",
      "**Stop point: going live.**",
    ]) {
      expect(doc, stop).toContain(stop);
    }
  });

  test("it points to the integration guide's sections it does not copy", () => {
    for (const pointer of [
      "sections 1.1 to 1.3 of the integration guide",
      "section 3.3 of the integration guide",
      "section 4.4 of the integration guide",
      "sections 4.2 and 4.3 of the integration guide",
      "Section 7 of the integration guide",
    ]) {
      expect(doc, pointer).toContain(pointer);
    }
    const integration = readDoc("13-integration-guide.md");
    for (const heading of [
      "### 1.1 Is one running?",
      "### 1.3 The site's origin",
      "### 3.3 Project ids",
      "### 4.2 Origins",
      "### 4.3 Turnstile hostnames",
      "### 4.4 Notices and the privacy page",
      "## 7. Production, later",
    ]) {
      expect(integration, heading).toContain(heading);
    }
  });

  test("its Turnstile test keys and dummy token are the configuration's", () => {
    expect(doc).toContain(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SITE_KEY);
    expect(doc).toContain(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SECRET);
    expect(doc).toContain(TURNSTILE_DUMMY_TOKEN);
  });

  test("it names the GitHub release and no npm package (D14), and holds no value of this owner's deployment", () => {
    expect(doc).toContain("/releases/download/v<version>/");
    expect(doc).toContain("there is no npm package, so do not try to install one");
    expect(doc).not.toMatch(/\b(npm (install|i)|pnpm add)\b[^\n]*@askfolio/);
    expect(doc).not.toMatch(/dayrise/i);
    // The shipped declarations (§10) keep docs/03's example service URL in a comment.
    const own = doc.replaceAll("https://askfolio-jane.fly.dev", "");
    expect(own).not.toMatch(/\.fly\.dev|\.convex\.cloud|\.github\.io/);
  });
});

describe("the integration guide's contract", () => {
  const doc = readDoc("13-integration-guide.md");

  test("it has the five steps, in order, numbered as other documents cite them", () => {
    const headings = doc.split("\n").filter((line) => /^## \d/.test(line));
    expect(headings.slice(0, 5)).toEqual([
      "## 1. A running service",
      "## 2. The widget file",
      "## 3. Embedding",
      "## 4. The site's side of security",
      "## 5. The checks",
    ]);
  });

  test("it names every stop point", () => {
    for (const stop of [
      "**Stop point: the production Turnstile widget and its hostnames.**",
      "**Stop point: the production service URL.**",
      "**Stop point: the contact address shown to visitors.**",
      "**Stop point: the wording of the privacy page.**",
      "**Stop point: going live.**",
    ]) {
      expect(doc, stop).toContain(stop);
    }
  });

  test("its Turnstile test keys and dummy token are the configuration's", () => {
    expect(doc).toContain(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SITE_KEY);
    expect(doc).toContain(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SECRET);
    expect(doc).toContain(TURNSTILE_DUMMY_TOKEN);
  });

  test("it names the GitHub release and no npm package (D14)", () => {
    expect(doc).toContain("/releases/download/v<version>/askfolio-chat.js");
    expect(doc).toContain("there is no npm package, so do not try to install one");
    // Installing pnpm itself is fine; installing a package of Askfolio is not: none is published.
    expect(doc).not.toMatch(/\b(npm (install|i)|pnpm add)\b[^\n]*@askfolio/);
  });

  test("it holds no value of this owner's deployment", () => {
    // The owner's account name and hosting names never belong in a guide for any integrator.
    expect(doc).not.toMatch(/dayrise/i);
    expect(doc).not.toMatch(/\.fly\.dev|\.convex\.cloud|\.github\.io/);
  });
});

describe("the operator guide's contract with the CLI", () => {
  const doc = readDoc("12-operator-guide.md");

  test("its exit-code table (§9) is CLI_EXIT_CODES", () => {
    const table = new Map<string, number>();
    const exits = new Set<number>();
    for (const [exit, codes] of tableRows(section(doc, "## 9."))) {
      exits.add(Number(exit));
      for (const match of (codes ?? "").matchAll(/`([a-z_]+)`/g)) {
        table.set(match[1] ?? "", Number(exit));
      }
    }
    expect([...exits].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(Object.fromEntries([...table].sort())).toEqual(
      Object.fromEntries(Object.entries(CLI_EXIT_CODES).sort()),
    );
  });

  test("it names every command of the CLI and its stop points", () => {
    for (const command of [
      "askfolio init",
      "askfolio project add",
      "askfolio project update",
      "askfolio project remove",
      "askfolio card prepare",
      "askfolio card check",
      "askfolio build",
      "askfolio push --target local:",
      "askfolio push --target fly:",
      "askfolio eval",
      "askfolio log export",
      "askfolio guide",
    ]) {
      expect(doc, command).toContain(command);
    }
    for (const stop of [
      "**Stop point: the profile's content.**",
      "**Stop point: each project's tier.**",
      "**Stop point: scan findings.**",
      "**Stop point:** a card still failing after five rounds goes to the owner",
      "**Stop point: the owner's review.**",
      "**Stop point: every production deployment needs the owner's explicit approval, each time,**",
      // D6: the owner's context and the names it holds.
      "**Stop point: the owner's notes.**",
      "**Stop point: names of people and organisations.**",
    ]) {
      expect(doc, stop).toContain(stop);
    }
    expect(doc).toContain("is published only if the owner says so");
  });

  test("it describes the owner's context, the names and the independent review (D6)", () => {
    const context = section(doc, "### 4.5");
    expect(context).toContain("`notes: notes/<id>.md`");
    expect(context).toContain("`## Names approved for publication`");
    expect(context).toContain("for every tier");
    expect(context).toContain("quote it word for word only when the owner asks you to");
    expect(context).toContain("It is a permission, never a default step");
    expect(context).toContain(
      "Nothing you find there enters the notes until the owner confirms it",
    );
    // Unusable notes are the operator's to fix: the writer stops at the first round.
    const [writerBrief] = fencedBlocks(section(doc, "### 4.3"), "text");
    expect(writerBrief?.replace(/\n\s*/g, " ")).toContain(
      'or "stale", an error whose step is "notes" (field card.notes), or an askfolio.yaml error instead of its document, stop and report at once',
    );
    expect(section(doc, "### 4.4")).toContain("| `notes` | The owner notes of `card.notes`");
    const review = section(doc, "### 4.6");
    expect(review).toContain("a separate sub-agent, not the one that wrote the card");
    const [brief] = fencedBlocks(review, "text");
    for (const item of [
      "every name of a person or an organisation in the card and in the notes",
      "anything in the writer's text of the owner's section (before the appended bullets) that neither the notes nor project.card.role and project.card.context hold",
      "whether the appended bullets are project.card.facts, word for word and in the same order",
      "anything in another section whose only source is the owner's inputs",
      "any passage the notes mark as a quotation, and any passage that reads as a third party's own text",
      "any entry of another section that attributes to the owner a choice or a piece of work",
      "Write no file",
    ]) {
      expect(brief?.replace(/\n\s*/g, " "), item).toContain(item);
    }
    expect(section(doc, "## 1.")).toContain("section 4.6");
    // Material first, and an approved card keeps its other fields.
    expect(context).toContain("**Collecting the context.** Ask first for what the owner has");
    // The notes are declared once approved: a draft is a file no command reads.
    expect(context).toContain(
      "Once the owner has approved the notes (below), and not before, declare",
    );
    expect(writerBrief?.replace(/\n\s*/g, " ")).toContain(
      "This brief is not a source: state nothing about the project that only this brief says",
    );
    const [, variant] = fencedBlocks(section(doc, "### 4.3"), "text");
    expect(variant?.replace(/\n\s*/g, " ")).toContain(
      "keep every other field word for word unless a rule of instructions.md or an error of the check requires a change",
    );
    // The schema keeps one maximum, oneLiner's (D6).
    expect(section(doc, "### 4.4")).toContain("no maxima except `oneLiner`");
  });
});
