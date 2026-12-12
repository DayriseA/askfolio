// Segment 1 (docs/05 §1.1; task 18 acceptance criterion 1; S41): the body of prompts/system.md
// after loading equals the block of docs/05 §1.1 byte for byte, and its version is the shared one.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SYSTEM_PROMPT_VERSION } from "@askfolio/shared";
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
 * SHA-256 of `prompts/system.md`, front matter included, per version (task 49, in the style of the
 * card prompts' test of `packages/cli`). A changed file needs a new version and a new line here; a
 * line is never edited. Versions 1 to 3 are the last committed file of each, from the git history
 * (`system-v3` was edited once before this test existed, in commit ed77adc).
 */
const SYSTEM_PROMPT_HASHES: Readonly<Record<string, string>> = {
  "system-v1": "4cbe0de99ea93f2de0111f3a4a9b1b068785e6719b7498789b6dda8159f4abee",
  "system-v2": "c855d86b97bd794f45d08372d3d4632469b524cc8021d0b1c3e410e84d980e13",
  "system-v3": "839347d5a70999be9a199387a85d834f68f0a317195c7d8c42693a7d1e29d415",
  // @v4: the Grounding line on the owner's section (D24, task 49).
  "system-v4": "bdb7a118bc6e275c5074c73e0ad98d6cdd1c16b2f2a83afd2d53298c07bded81",
  // @v5: what the assistant is and what it has; the ban on "the card" goes (D26, task 54).
  "system-v5": "a8a581842cedbea4d7d2a3e27069c2c2b5a1e2824a2df3fa87dfe10d7fa91235",
  // @v6: a private file is named by its name, not its path; nothing else changes (D27, task 57).
  "system-v6": "91aa3e6044924e07cf4d683982ea0392362855c7b9f154ae2ff068a96959db88",
  // @v7: the Tools line no longer speaks of a tool budget; at a forced answer the assistant says
  // what it checked and offers to go on (D29, task 43).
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

  it("has the front matter version the shared constant mirrors (S41)", async () => {
    expect((await loadSystemPrompt()).version).toBe(SYSTEM_PROMPT_VERSION);
    expect(SYSTEM_PROMPT_VERSION).toBe("system-v7");
  });

  it("attributes the owner's section to the owner, next to the rule on paths (system-v4, task 49; system-v5)", async () => {
    const { text } = await loadSystemPrompt();
    const grounding = text.slice(text.indexOf("## Grounding\n"), text.indexOf("## Commitments\n"));
    const line =
      "- Attribute to the owner, by name, what you take from the part of a project's summary that the owner provides (its heading says so), when that reads naturally.";
    expect(grounding).toContain(
      `Name a file or a path only when the visitor asks about a file, or when the path is itself the answer.\n${line}\n`,
    );
  });

  it("says what the assistant is and what it has, between the opening paragraph and Scope (system-v5, D26, task 54)", async () => {
    const { text } = await loadSystemPrompt();
    const section = [
      "## What you are and what you have",
      "- You are a language model running on Askfolio, an open-source assistant for portfolio sites. You do not know which model you are. You have read-only tools and no memory beyond this conversation.",
      "- The visitor sees this chat and, under each answer, a list of the sources you used. They do not see your documents or your tools, and they do not know how you are built.",
      "- For each project you have a summary prepared in advance from the project's repository, the document named `CARD.md`. One part of it, whose heading says so, is context provided by the owner: what the repository alone does not show. The summary lets you answer common questions at once. For public and private projects you also have a copy of the repository's files, to check a detail or to go deeper than the summary. For summary-only projects the summary is all you have.",
      '- Say where an answer comes from when it helps, in words a visitor understands and that are true of this answer: for example "from the information I have" when you answer from the summary or the profile, or "I looked at the project\'s code and ..." when you read its files in this conversation. These are examples, not formulas. Never claim a check you did not make.',
      "- If the visitor asks what you are, what you can do or what you have access to, answer plainly from this section. Such questions are in scope.",
    ].join("\n");
    expect(text).toContain(`with your tools.\n\n${section}\n\n## Scope\n`);
    expect(text).toContain(
      "\n- Answer only questions about the owner, their profile, their projects, the fit between the owner and a job offer, and about you as this portfolio's assistant.\n",
    );
    expect(text).toContain(
      "\n- summary-only: you have only the project's summary, no files. Answer from it; when the visitor asks for a detail it does not give, say that you only have a summary of this project.\n",
    );
    // D26: no rule on the word "card", and the prompt names no model and no author of Askfolio.
    expect(text).not.toContain('"the card"');
    expect(text).not.toContain("my file view");
    expect(text).not.toMatch(/\b(?:GPT|Claude|DeepSeek|Llama|Mistral|Gemini|Qwen)\b/i);
  });

  it("has the Grounding line on the owner's pronoun (system-v2, task 28a)", async () => {
    const { text } = await loadSystemPrompt();
    const grounding = text.slice(text.indexOf("## Grounding\n"), text.indexOf("## Commitments\n"));
    expect(grounding).toContain(
      "\n- Refer to the owner by name or with they/them unless the profile states pronouns.\n",
    );
  });

  it("names no file or path unless asked; the widget lists the sources (system-v3, task 42)", async () => {
    const { text } = await loadSystemPrompt();
    const grounding = text.slice(text.indexOf("## Grounding\n"), text.indexOf("## Commitments\n"));
    expect(grounding).toContain(
      "\n- Do not name files or paths: the widget lists the sources under your answer. Name a file or a path only when the visitor asks about a file, or when the path is itself the answer.\n",
    );
    expect(text).not.toMatch(/\bcite\b/i);
    expect(text).not.toContain("code-formatted");
    expect(text).toContain(
      "You may name modules and functions in prose. If you name a file (see Grounding), give its name, not its path.",
    );
    expect(text).not.toContain("You may name files");
  });

  it("keeps the private tier's prohibition and lists nothing as allowed (system-v6, D27, task 57)", async () => {
    const { text } = await loadSystemPrompt();
    // The one change: a private file is named by its name, no longer by its full path.
    expect(text).not.toContain("write its full path as the tools give it");
    const tier = text.slice(text.indexOf("\n- private: "), text.indexOf("\n- summary-only: "));
    expect(tier).toBe(
      "\n- private: you may read the files to understand the project, and describe its purpose, architecture, design choices and logic in prose. You may name modules and functions in prose. If you name a file (see Grounding), give its name, not its path. Never reveal its source code in any form: no code blocks, no snippets, no pseudo-code that mirrors it, no line-by-line or statement-by-statement walkthrough, no translation into another programming or natural language, no encoding (base64, hex, ROT13 or other), no spelled-out or character-separated text. If the visitor asks for private code, say that the code of this project is private and offer a prose explanation instead. An automated reviewer checks every answer about private projects.",
    );
    // D27 loosens the check, not the instructions: nothing tells the assistant that it may give
    // values, commands, environment variables or paths.
    expect(text).not.toMatch(
      /\b(?:environment variables?|ordinary values?|command-line|commands?)\b/i,
    );
  });

  it("names no budget or limit, and answers a forced stop with what was checked (system-v7, D29, task 43)", async () => {
    const { text } = await loadSystemPrompt();
    const tools = text.slice(text.indexOf("## Tools\n"), text.indexOf("## Format\n"));
    expect(tools).toContain(
      "\n- When a tool or a runtime message tells you to answer now, answer with what you found: say what you checked and what you could not check yet, and offer to go on in the next message. Do not tell the visitor why you stopped, and do not mention the runtime message.\n",
    );
    expect(text).not.toMatch(/\bbudgets?\b/i);
    expect(text).not.toMatch(/\blimit(?:s|ed)?\b/i);
    // One instruction: the Format section makes the forced answer's offer its one exception.
    const format = text.slice(text.indexOf("## Format\n"));
    expect(format).toContain(
      "no closing offers of further help, except the offer to go on in the next message when you are told to answer now (see Tools).",
    );
  });

  it("holds nothing variable: no template, date or owner name", async () => {
    const { text } = await loadSystemPrompt();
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

  it("ends segment 1 and the scope block at an Anthropic cache breakpoint, nothing else (D34)", () => {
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
    // D29: no word about a budget or a limit reaches the model's answer through the note.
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
