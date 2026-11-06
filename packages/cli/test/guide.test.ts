// `askfolio guide` (docs/07 §2.11, task 34): the operator guide embedded in the package is
// docs/12-operator-guide.md byte for byte, the command prints it unchanged without a workspace, a
// variable or a file written, and the guide's exit-code table stays the CLI's. `askfolio guide
// integration` (task 39) does the same with docs/13-integration-guide.md.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEVELOPMENT_DEFAULTS, TURNSTILE_DUMMY_TOKEN } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { GUIDE_URL, guide, INTEGRATION_GUIDE_URL } from "../src/commands/guide.js";
import { CLI_EXIT_CODES } from "../src/index.js";
import { readDoc, section, tableRows } from "./docs.js";
import { cli, tempDir } from "./helpers.js";

const DOC_URL = new URL("../../../docs/12-operator-guide.md", import.meta.url);
const docBytes = () => readFileSync(DOC_URL);

describe("askfolio guide (docs/07 §2.11)", () => {
  test("prints docs/12-operator-guide.md byte for byte, with no workspace and no variable", async () => {
    const dir = await tempDir();
    const result = await cli(["guide"], { cwd: dir, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(result.stdout, "utf8").equals(docBytes())).toBe(true);
    // No file written, no workspace created.
    expect(readdirSync(dir)).toEqual([]);
  });

  test("--json has no effect, and --workspace is ignored", async () => {
    const dir = await tempDir();
    for (const argv of [
      ["guide", "--json"],
      ["--json", "guide"],
      ["guide", "--workspace", "does-not-exist"],
    ]) {
      const result = await cli(argv, { cwd: dir, env: {} });
      expect(result.code, argv.join(" ")).toBe(0);
      expect(Buffer.from(result.stdout, "utf8").equals(docBytes()), argv.join(" ")).toBe(true);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test("needs no valid variable: an invalid ASKFOLIO_* value changes nothing, and is not reported", async () => {
    const dir = await tempDir();
    const env = { ASKFOLIO_ENV: "bogus", ASKFOLIO_LOG_LEVEL: "loud", ASKFOLIO_LLM_BASE_URL: "x" };
    const result = await cli(["guide"], { cwd: dir, env });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(result.stdout, "utf8").equals(docBytes())).toBe(true);
  });

  test("an unknown flag or an argument is a usage error", async () => {
    const dir = await tempDir();
    expect((await cli(["guide", "--all"], { cwd: dir, env: {} })).code).toBe(2);
    expect((await cli(["guide", "extra"], { cwd: dir, env: {} })).code).toBe(2);
  });

  test("the embedded copy is docs/12, and the package ships it", () => {
    expect(fileURLToPath(GUIDE_URL).replace(/\\/g, "/")).toMatch(
      /\/packages\/cli\/guide\/12-operator-guide\.md$/,
    );
    expect(readFileSync(GUIDE_URL).equals(docBytes())).toBe(true);
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { files: string[]; scripts: { build: string } };
    expect(manifest.files).toContain("guide");
    // The copy is made by the build, before the compiler, from the docs of the same checkout.
    expect(manifest.scripts.build).toMatch(/^node scripts\/embed-guide\.mjs && /);
  });

  test("the guide is UTF-8 text with LF line ends and no other control byte", () => {
    const bytes = docBytes();
    expect(Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)).toBe(true);
    const control = [...bytes].filter((b) => (b < 0x20 && b !== 0x0a) || b === 0x7f);
    expect(control).toEqual([]);
    expect(bytes.at(-1)).toBe(0x0a);
  });

  test("a missing guide is an internal error, never an empty output", async () => {
    const sink = { text: "", write: (chunk: string) => (sink.text += chunk) };
    expect(() => guide(sink, new URL("./missing-guide.md", DOC_URL))).toThrow(
      /operator guide is missing/,
    );
    expect(sink.text).toBe("");
  });

  test("a reader that closes the pipe (EPIPE) ends it quietly; another stream error is not hidden", () => {
    const listeners: ((error: unknown) => void)[] = [];
    const sink = {
      write: () => true,
      on: (_: "error", l: (e: unknown) => void) => listeners.push(l),
    };
    guide(sink);
    expect(listeners).toHaveLength(1);
    expect(() =>
      listeners[0]?.(Object.assign(new Error("closed"), { code: "EPIPE" })),
    ).not.toThrow();
    expect(() => listeners[0]?.(Object.assign(new Error("full"), { code: "ENOSPC" }))).toThrow();
  });
});

describe("askfolio guide integration (docs/07 §2.11, task 39)", () => {
  const INTEGRATION_DOC_URL = new URL("../../../docs/13-integration-guide.md", import.meta.url);
  const integrationBytes = () => readFileSync(INTEGRATION_DOC_URL);

  test("prints docs/13-integration-guide.md byte for byte, with no workspace and no variable", async () => {
    const dir = await tempDir();
    const result = await cli(["guide", "integration"], { cwd: dir, env: {} });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(result.stdout, "utf8").equals(integrationBytes())).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("--json has no effect, --workspace is ignored, and an invalid variable changes nothing", async () => {
    const dir = await tempDir();
    for (const [argv, env] of [
      [["guide", "integration", "--json"], {}],
      [["--json", "guide", "integration"], {}],
      [["guide", "integration", "--workspace", "does-not-exist"], {}],
      [["guide", "integration"], { ASKFOLIO_ENV: "bogus", ASKFOLIO_LOG_LEVEL: "loud" }],
    ] as [string[], Record<string, string>][]) {
      const result = await cli(argv, { cwd: dir, env });
      expect(result.code, argv.join(" ")).toBe(0);
      expect(result.stderr, argv.join(" ")).toBe("");
      expect(Buffer.from(result.stdout, "utf8").equals(integrationBytes()), argv.join(" ")).toBe(
        true,
      );
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test("another argument or a flag is a usage error; --help names both guides", async () => {
    const dir = await tempDir();
    expect((await cli(["guide", "integration", "extra"], { cwd: dir, env: {} })).code).toBe(2);
    expect((await cli(["guide", "integration", "--all"], { cwd: dir, env: {} })).code).toBe(2);
    const help = await cli(["guide", "--help"], { cwd: dir, env: {} });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("askfolio guide [integration]");
    expect(help.stdout).toContain("docs/12-operator-guide.md");
    expect(help.stdout).toContain("docs/13-integration-guide.md");
  });

  test("the embedded copy is docs/13, UTF-8 text with LF line ends and no other control byte", () => {
    expect(fileURLToPath(INTEGRATION_GUIDE_URL).replace(/\\/g, "/")).toMatch(
      /\/packages\/cli\/guide\/13-integration-guide\.md$/,
    );
    const bytes = integrationBytes();
    expect(readFileSync(INTEGRATION_GUIDE_URL).equals(bytes)).toBe(true);
    expect(Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)).toBe(true);
    const control = [...bytes].filter((b) => (b < 0x20 && b !== 0x0a) || b === 0x7f);
    expect(control).toEqual([]);
    expect(bytes.at(-1)).toBe(0x0a);
  });

  test("a missing guide is an internal error, never an empty output", () => {
    const sink = { text: "", write: (chunk: string) => (sink.text += chunk) };
    expect(() =>
      guide(sink, new URL("./missing-guide.md", INTEGRATION_DOC_URL), "integration guide"),
    ).toThrow(/integration guide is missing/);
    expect(sink.text).toBe("");
  });
});

describe("the integration guide's contract", () => {
  const doc = readDoc("13-integration-guide.md");

  test("it has the five steps, in order, numbered as the backlog task cites them", () => {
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

  test("it presents no unpublished channel as available", () => {
    expect(doc).toContain("Neither is published yet");
    // Installing pnpm itself is fine; installing the unpublished package is not.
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

  test("it names every command of the CLI and the stop points of S97 (d)", () => {
    for (const command of [
      "askfolio init",
      "askfolio project add",
      "askfolio project update",
      "askfolio project remove",
      "askfolio card prepare",
      "askfolio card check",
      "askfolio build --cards local",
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
    ]) {
      expect(doc, stop).toContain(stop);
    }
    expect(doc).toContain("is published only if the owner says so");
  });
});
