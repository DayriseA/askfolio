// The card prompts (docs/04-snapshot-and-manifest.md §6.2): one public file per tier in
// `packages/cli/prompts/`, shipped with the package. Each starts with a front matter holding `id`
// (the file stem) and an integer `version`; the body after it is the instructions of the card call.
// `cardPromptVersion` is `<id>@<version>`, read from the front matter, which is authoritative
// (S41); `CARD_PROMPT_VERSIONS` of `@askfolio/shared` mirrors it and a test asserts equality.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CARD_PROMPT_VERSION_PATTERN, type Tier } from "@askfolio/shared";
import { CliError } from "../errors.js";

/** `packages/cli/prompts/`, from `src/cards/` and from `dist/cards/` alike. */
export const PROMPTS_DIR = new URL("../../prompts/", import.meta.url);

/** The prompt file of each tier. */
export const CARD_PROMPT_FILES: { readonly [T in Tier]: string } = Object.freeze({
  public: "card-public.md",
  private: "card-private.md",
  "summary-only": "card-summary-only.md",
});

export type CardPrompt = {
  readonly tier: Tier;
  readonly id: string;
  readonly version: number;
  /** `<id>@<version>`. */
  readonly cardPromptVersion: string;
  /** The instructions: the text after the front matter. */
  readonly body: string;
  /** SHA-256 of the whole file, front matter included. */
  readonly sha256: string;
};

const FRONT_MATTER = /^---\n((?:[^\n]*\n)*?)---\n/;
const FIELD = /^([a-z]+): ?(.*)$/;
const VERSION = /^[1-9][0-9]*$/;

/** A versioned prompt file of `packages/cli/prompts/`: its front matter and body. */
export type PromptFile = {
  /** The file stem, which the front matter `id` must equal. */
  readonly id: string;
  readonly version: number;
  /** The instructions: the text after the front matter, trimmed. */
  readonly body: string;
  /** SHA-256 of the whole file, front matter included. */
  readonly sha256: string;
};

/**
 * Parses the prompt file `file` (`<id>.md`): a front matter holding `id` (the file stem) and a
 * positive integer `version`, then a non-empty body. Throws `internal_error` naming the file.
 */
export function parsePromptFile(file: string, text: string): PromptFile {
  const fail = (detail: string): never => {
    throw new CliError("internal_error", `prompts/${file}: ${detail}`);
  };
  const match = FRONT_MATTER.exec(text);
  if (match === null) return fail("missing front matter");
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split("\n")) {
    if (line === "") continue;
    const field = FIELD.exec(line);
    if (field === null) return fail(`invalid front matter line "${line}"`);
    fields.set(field[1] ?? "", (field[2] ?? "").trim());
  }
  const id = fields.get("id");
  const version = fields.get("version");
  const stem = file.slice(0, -".md".length);
  if (id !== stem) fail(`front matter id must be "${stem}"`);
  if (version === undefined || !VERSION.test(version)) {
    fail("front matter version must be a positive integer");
  }
  const body = text.slice(match[0].length).trim();
  if (body === "") fail("empty prompt");
  return {
    id: stem,
    version: Number(version),
    body,
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
  };
}

/** Parses a prompt file of `tier`; throws on a malformed front matter. */
export function parseCardPrompt(tier: Tier, text: string): CardPrompt {
  const file = CARD_PROMPT_FILES[tier];
  const prompt = parsePromptFile(file, text);
  const cardPromptVersion = `${prompt.id}@${prompt.version}`;
  if (!CARD_PROMPT_VERSION_PATTERN.test(cardPromptVersion)) {
    throw new CliError("internal_error", `prompts/${file}: invalid prompt id`);
  }
  return { tier, ...prompt, cardPromptVersion };
}

/** Reads the prompt of `tier` from `dir` (default: the package's `prompts/`). */
export async function loadCardPrompt(tier: Tier, dir: URL = PROMPTS_DIR): Promise<CardPrompt> {
  const text = await readFile(new URL(CARD_PROMPT_FILES[tier], dir), "utf8");
  return parseCardPrompt(tier, text);
}
