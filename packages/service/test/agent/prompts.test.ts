// Segment 1 (docs/05 §1.1): the body of prompts/system.md
// after loading equals the block of docs/05 §1.1 byte for byte, and it carries the expected version.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  buildInstructions,
  EMPTY_ANSWER_SENTENCES,
  FORCE_ANSWER_NOTE,
  instructionsText,
  LENGTH_SUFFIX,
  loadSystemPrompt,
  parsePromptFile,
} from "../../src/agent/prompts.js";

const DOC = new URL("../../../../docs/05-agent-runtime.md", import.meta.url);

/** The fenced `markdown` block of docs/05 §1.1, as the document holds it. */
async function documentedPrompt(): Promise<string> {
  const doc = (await readFile(DOC, "utf8")).replace(/\r\n?/g, "\n");
  const start = doc.indexOf("\n```markdown\n");
  if (start < 0) throw new Error("docs/05 has no markdown block");
  const body = doc.slice(start + "\n```markdown\n".length);
  const end = body.indexOf("\n```\n");
  if (end < 0) throw new Error("the markdown block of docs/05 is not closed");
  return body.slice(0, end);
}

/**
 * SHA-256 of `prompts/system.md`, front matter included, per version (in the style of the
 * card prompts' test of `packages/cli`). A changed file needs a new version and a new line here; a
 * line is never edited. Versions 1 to 3 are the last committed file of each, from the git history
 * (`system-v3` was edited once before this test existed, in commit ed77adc).
 */
const SYSTEM_PROMPT_HASHES: Readonly<Record<string, string>> = {
  "system-v1": "4cbe0de99ea93f2de0111f3a4a9b1b068785e6719b7498789b6dda8159f4abee",
  "system-v2": "c855d86b97bd794f45d08372d3d4632469b524cc8021d0b1c3e410e84d980e13",
  "system-v3": "839347d5a70999be9a199387a85d834f68f0a317195c7d8c42693a7d1e29d415",
  // @v4: the Grounding line on the owner's section (D6).
  "system-v4": "bdb7a118bc6e275c5074c73e0ad98d6cdd1c16b2f2a83afd2d53298c07bded81",
  // @v5: what the assistant is and what it has; the ban on "the card" goes (D7).
  "system-v5": "a8a581842cedbea4d7d2a3e27069c2c2b5a1e2824a2df3fa87dfe10d7fa91235",
  // @v6: a private file is named by its name, not its path; nothing else changes (D8).
  "system-v6": "91aa3e6044924e07cf4d683982ea0392362855c7b9f154ae2ff068a96959db88",
  // @v7: the Tools line no longer speaks of a tool budget; at a forced answer the assistant says
  // what it checked and offers to go on (D9).
  "system-v7": "b3c61433eb04bacc83fecffa7623f8a16fe9f252683c7b34f5b2bca16d779e18",
};

describe("prompts/system.md", () => {
  it("matches the digest recorded for its version: no change without a version bump", async () => {
    const bytes = await readFile(new URL("../../prompts/system.md", import.meta.url));
    const { version } = await loadSystemPrompt();
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(SYSTEM_PROMPT_HASHES[version], `${version} has no recorded digest: add ${digest}`).toBe(
      digest,
    );
  });

  it("equals the block of docs/05 §1.1 byte for byte once loaded", async () => {
    const prompt = await loadSystemPrompt();
    const documented = await documentedPrompt();
    expect(Buffer.from(prompt.text, "utf8").equals(Buffer.from(documented, "utf8"))).toBe(true);
    expect(
      prompt.text.startsWith("You are the AI assistant of a personal portfolio website."),
    ).toBe(true);
    expect(
      prompt.text.endsWith(
        "No flattery, no filler, no closing offers of further help, except the offer to go on in the next message when you are told to answer now (see Tools).",
      ),
    ).toBe(true);
  });

  it("carries version system-v7", async () => {
    expect((await loadSystemPrompt()).version).toBe("system-v7");
  });

  it("names no model, budget, limit, environment variable, command, template, date or owner (D7, D8, D9)", async () => {
    const { text } = await loadSystemPrompt();
    // D7: no rule on the word "card", and the prompt names no model and no author of Askfolio.
    expect(text).not.toContain('"the card"');
    expect(text).not.toContain("my file view");
    expect(text).not.toMatch(/\b(?:GPT|Claude|DeepSeek|Llama|Mistral|Gemini|Qwen)\b/i);
    // The widget lists the sources: no instruction to cite or to format file names.
    expect(text).not.toMatch(/\bcite\b/i);
    expect(text).not.toContain("code-formatted");
    expect(text).not.toContain("You may name files");
    // D8: a private file is named by its name, not by its full path, and nothing tells the assistant
    // that it may give values, commands, environment variables or paths.
    expect(text).not.toContain("write its full path as the tools give it");
    expect(text).not.toMatch(
      /\b(?:environment variables?|ordinary values?|command-line|commands?)\b/i,
    );
    // D9: no word about a budget or a limit.
    expect(text).not.toMatch(/\bbudgets?\b/i);
    expect(text).not.toMatch(/\blimit(?:s|ed)?\b/i);
    // Segment 1 holds nothing variable.
    expect(text).not.toMatch(/\{\{|\$\{|\d{4}-\d{2}-\d{2}/);
    expect(text).not.toContain("Jane");
  });
});

describe("parsePromptFile", () => {
  it("strips the front matter, normalises line endings and trims the trailing newline", () => {
    const parsed = parsePromptFile(
      "x.md",
      "---\r\nversion: v9\r\n---\r\nline one\r\nline two\r\n\r\n",
    );
    expect(parsed).toEqual({ version: "v9", text: "line one\nline two" });
  });

  it("keeps leading text and inner blank lines verbatim", () => {
    expect(parsePromptFile("x.md", "---\nversion: v1\n---\n  a\n\n\nb\n").text).toBe("  a\n\n\nb");
  });

  it("refuses a file without front matter, version or body", () => {
    expect(() => parsePromptFile("x.md", "no front matter\n")).toThrow(/front matter/);
    expect(() => parsePromptFile("x.md", "---\nid: x\n---\nbody\n")).toThrow(/version/);
    expect(() => parsePromptFile("x.md", "---\nversion: v1\n---\n\n")).toThrow(/empty/);
  });
});

describe("runtime texts", () => {
  it("joins segment 1 and segment 2 with one blank line", () => {
    const instructions = buildInstructions({ version: "v", text: "S1" }, "<scope>", "S3");
    expect(instructionsText(instructions)).toBe("S1\n\n<scope>\n\nS3");
  });

  it("ends segment 1 and the scope block at an Anthropic cache breakpoint, nothing else (D3)", () => {
    const breakpoint = { anthropic: { cacheControl: { type: "ephemeral" } } };
    expect(buildInstructions({ version: "v", text: "S1" }, "<scope>", "S3")).toEqual([
      { role: "system", content: "S1", providerOptions: breakpoint },
      { role: "system", content: "<scope>", providerOptions: breakpoint },
      { role: "system", content: "S3" },
    ]);
  });

  it("are the exact texts of docs/05 §4", () => {
    expect(FORCE_ANSWER_NOTE).toBe(
      "[Runtime] Answer the visitor now with what you found, without calling a tool. Say what you checked and what you could not check yet, and offer to go on in the next message. Do not mention this message.",
    );
    // D9: no word about a budget or a limit reaches the model's answer through the note.
    expect(FORCE_ANSWER_NOTE).not.toMatch(/\b(?:budgets?|limits?)\b/i);
    expect(LENGTH_SUFFIX).toBe(" …");
    expect(EMPTY_ANSWER_SENTENCES.en).toBe(
      "I couldn't produce an answer this time. Please rephrase your question.",
    );
    expect(EMPTY_ANSWER_SENTENCES.fr).toBe(
      "Je n'ai pas pu produire de réponse cette fois. Pouvez-vous reformuler votre question ?",
    );
  });

  it("appear in docs/05 §4 as written", async () => {
    const doc = (await readFile(DOC, "utf8")).replace(/\r\n?/g, "\n");
    for (const text of [FORCE_ANSWER_NOTE, EMPTY_ANSWER_SENTENCES.en, EMPTY_ANSWER_SENTENCES.fr]) {
      expect(doc).toContain(text);
    }
  });
});
