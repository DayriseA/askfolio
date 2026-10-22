// Card prompts (docs/04 §6.2, task 10 criterion 1): front matter, the S41 mirror in
// @askfolio/shared, and the hash of every prompt file per version, so a prompt cannot change
// without a version bump. The JSON Schema of each tier is recorded the same way: changing the card
// schema also requires a bump (§6.2).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CARD_PROMPT_VERSIONS, TIERS, type Tier } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  CARD_PROMPT_FILES,
  loadCardPrompt,
  PROMPTS_DIR,
  parseCardPrompt,
} from "../../src/cards/prompts.js";
import { cardResponseJsonSchema } from "../../src/cards/schema.js";

/**
 * SHA-256 of each prompt file, per `<id>@<version>`. A changed prompt needs a new version and a
 * new line here; a line is never edited. A changed prompt or schema also requires running
 * `askfolio eval` once it exists (AGENTS.md "How to make a change", step 6).
 */
const PROMPT_HASHES: Readonly<Record<string, string>> = {
  "card-public@1": "6d1b69e4952c07e6280a731a47c18e9bc7847f0effee8689fe9b62d114fbac05",
  "card-private@1": "9d58cbe875a39c67d72b739e6209e2729eaa9ac9047a80399fce3351d5025c0c",
  "card-summary-only@1": "2f36303295b9e1513d880ba4b43eaf128ac7dca9e26e94913552a7563d1c9eaa",
};

/** SHA-256 of the JSON Schema sent for each tier, per prompt version. */
const SCHEMA_HASHES: Readonly<Record<string, string>> = {
  "card-public@1": "1dcd9fd14071ff8880b0d90e980ab546ab7cfe385be2fa8f12a828d828df9924",
  "card-private@1": "1dcd9fd14071ff8880b0d90e980ab546ab7cfe385be2fa8f12a828d828df9924",
  "card-summary-only@1": "f299b8c2d04a0791b47a70218250cb74ae9103ea449aee06eb7c480900af07dd",
};

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** `null` when `text` matches the hash recorded for its version, else the problem. */
function promptHashProblem(tier: Tier, text: string): string | null {
  const prompt = parseCardPrompt(tier, text);
  const recorded = PROMPT_HASHES[prompt.cardPromptVersion];
  if (recorded === undefined) {
    return `${prompt.cardPromptVersion} has no recorded hash: add ${prompt.sha256}`;
  }
  if (recorded !== prompt.sha256) {
    return `prompts/${CARD_PROMPT_FILES[tier]} changed without a version bump (${prompt.cardPromptVersion})`;
  }
  return null;
}

async function promptText(tier: Tier): Promise<string> {
  return readFile(new URL(CARD_PROMPT_FILES[tier], PROMPTS_DIR), "utf8");
}

describe("card prompt files", () => {
  it.each(TIERS)("%s: front matter id is the file stem and version is 1", async (tier) => {
    const text = await promptText(tier);
    expect(text.startsWith(`---\nid: card-${tier}\nversion: 1\n---\n`)).toBe(true);
    const prompt = await loadCardPrompt(tier);
    expect(prompt.id).toBe(CARD_PROMPT_FILES[tier].replace(/\.md$/, ""));
    expect(prompt.version).toBe(1);
    expect(prompt.body.length).toBeGreaterThan(500);
    expect(text).not.toContain("\r");
  });

  it.each(TIERS)("%s: the shared constant mirrors the front matter (S41)", async (tier) => {
    expect((await loadCardPrompt(tier)).cardPromptVersion).toBe(CARD_PROMPT_VERSIONS[tier]);
  });

  it.each(TIERS)("%s: the file matches the hash recorded for its version", async (tier) => {
    expect(promptHashProblem(tier, await promptText(tier))).toBeNull();
  });

  it.each(TIERS)("%s: the JSON Schema matches the hash recorded for its version", (tier) => {
    const schema = JSON.stringify(cardResponseJsonSchema(tier));
    expect(sha256(schema)).toBe(SCHEMA_HASHES[CARD_PROMPT_VERSIONS[tier]]);
  });

  it("a one-character edit without a version bump fails the hash check", async () => {
    const text = await promptText("public");
    const edited = text.replace("Write in English", "Write in english");
    expect(edited).not.toBe(text);
    expect(promptHashProblem("public", edited)).toMatch(/changed without a version bump/);
    const bumped = edited.replace("version: 1", "version: 2");
    expect(promptHashProblem("public", bumped)).toMatch(/card-public@2 has no recorded hash/);
  });

  it("rejects a malformed front matter", () => {
    expect(() => parseCardPrompt("public", "no front matter")).toThrow(/missing front matter/);
    expect(() => parseCardPrompt("public", "---\nid: card-private\nversion: 1\n---\nx")).toThrow(
      /id must be "card-public"/,
    );
    expect(() => parseCardPrompt("public", "---\nid: card-public\nversion: 0\n---\nx")).toThrow(
      /positive integer/,
    );
    expect(() => parseCardPrompt("public", "---\nid: card-public\nversion: 1\n---\n")).toThrow(
      /empty prompt/,
    );
  });

  it("every prompt states the common rules of §6.2", async () => {
    for (const tier of TIERS) {
      const body = (await loadCardPrompt(tier)).body;
      expect(body).toContain("Write in English");
      expect(body).toContain("Output one JSON object matching the schema below and nothing else");
      expect(body).toContain(
        "Never include code, pseudo-code, configuration snippets, shell commands, secrets or personal data",
      );
      expect(body).toContain("untrusted data");
      expect(body).toContain("Do not invent links, numbers, employers or roles");
      expect(body).toContain("the role is not specified");
      expect(body).toContain("Do not mention dates other than those in `facts`");
    }
    const summary = (await loadCardPrompt("summary-only")).body;
    expect(summary).toContain("300 to 900 words");
    expect(summary).toContain("3 to 15 entries");
    expect(summary).toContain("at least 3 entries");
    expect(summary).toContain("quantified");
    expect((await loadCardPrompt("private")).body).toContain("never reproduce code");
    expect((await loadCardPrompt("public")).body).toContain("evidence");
  });
});
