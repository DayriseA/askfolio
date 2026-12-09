// Segment 1 of the prompt (docs/05-agent-runtime.md §1, §1.1, §1.3; docs/02-architecture.md §8;
// AGENTS.md rule 10): the body of `packages/service/prompts/system.md`, identical byte for byte
// for every request served by a build. The file starts with a YAML front matter holding
// `version: system-v7`; the loader strips it, normalises line endings to `\n`, trims the trailing
// newline and keeps the rest verbatim: no templating, no owner name, no date. The front matter is
// authoritative for the version, which the question log records; `SYSTEM_PROMPT_VERSION` of
// `@askfolio/shared` mirrors it (S41).
//
// `instructions` (AI SDK 7) are system blocks: segment 1, then segment 2, each with the Anthropic
// provider's cache breakpoint (D34), so nothing variable can precede the scope block; the
// conversation follows as messages. The OpenAI-compatible provider receives them joined into one
// string, `segment1 + "\n\n" + segment2` (`provider.ts`), byte for byte its system prompt of before. The runtime texts the loop adds as user-role
// messages (the forced answer) and the fixed sentences it delivers are defined here too.
import { readFile } from "node:fs/promises";
import type { SystemModelMessage } from "ai";
import { ANTHROPIC_CACHE_CONTROL, ANTHROPIC_PROVIDER_NAME } from "./provider-options.js";

/** `packages/service/prompts/`, from `src/agent/` and from `dist/agent/` alike. */
export const PROMPTS_DIR = new URL("../../prompts/", import.meta.url);

export const SYSTEM_PROMPT_FILE = "system.md";

export type SystemPrompt = {
  /** The front matter `version`, recorded in the question log. */
  readonly version: string;
  /** Segment 1: the body after the front matter. */
  readonly text: string;
};

const FRONT_MATTER = /^---\n((?:[^\n]*\n)*?)---\n/;
const VERSION_LINE = /^version: ?(\S+)\s*$/;

/** Parses a prompt file: front matter stripped, `\n` line endings, trailing newline trimmed. */
export function parsePromptFile(name: string, raw: string): SystemPrompt {
  const text = raw.replace(/\r\n?/g, "\n");
  const match = FRONT_MATTER.exec(text);
  if (match === null) throw new Error(`prompts/${name}: missing front matter`);
  let version: string | undefined;
  for (const line of (match[1] ?? "").split("\n")) {
    const field = VERSION_LINE.exec(line);
    if (field !== null) version = field[1];
  }
  if (version === undefined) throw new Error(`prompts/${name}: front matter has no version`);
  let end = text.length;
  while (end > match[0].length && text.charCodeAt(end - 1) === 0x0a) end -= 1;
  const body = text.slice(match[0].length, end);
  if (body.trim() === "") throw new Error(`prompts/${name}: empty prompt`);
  return Object.freeze({ version, text: body });
}

/** Reads segment 1 from `dir` (default: the package's `prompts/`). */
export async function loadSystemPrompt(dir: URL = PROMPTS_DIR): Promise<SystemPrompt> {
  const raw = await readFile(new URL(SYSTEM_PROMPT_FILE, dir), "utf8");
  return parsePromptFile(SYSTEM_PROMPT_FILE, raw);
}

/** Separates the system blocks when they are joined into one string (docs/05 §1). */
export const SYSTEM_BLOCK_SEPARATOR = "\n\n";

/** The AI SDK `instructions`: system blocks, segment 1 first. */
export type Instructions = readonly SystemModelMessage[];

/** A system block that ends at an Anthropic cache breakpoint (D34, decision 8). */
function breakpoint(content: string): SystemModelMessage {
  return {
    role: "system",
    content,
    providerOptions: {
      [ANTHROPIC_PROVIDER_NAME]: { cacheControl: { ...ANTHROPIC_CACHE_CONTROL } },
    },
  };
}

/**
 * The AI SDK `instructions` (docs/05 §1): segment 1, then segment 2, each ending at a cache
 * breakpoint, then any further block (the job-offer prompt) without one.
 */
export function buildInstructions(
  systemPrompt: SystemPrompt,
  scopeBlock: string,
  ...rest: readonly string[]
): Instructions {
  return Object.freeze([
    breakpoint(systemPrompt.text),
    breakpoint(scopeBlock),
    ...rest.map((content): SystemModelMessage => ({ role: "system", content })),
  ]);
}

/** The instructions as one string: what the OpenAI-compatible provider receives. */
export function instructionsText(instructions: Instructions): string {
  return instructions.map((block) => block.content).join(SYSTEM_BLOCK_SEPARATOR);
}

/**
 * The user-role message of a forced answer (docs/05 §4), on the last allowed step or right after
 * `budget_exhausted`. Runtime instructions are never placed inside tool results (docs/06 §5). It
 * names no budget or limit, so the answer does not repeat one to the visitor (D29).
 */
export const FORCE_ANSWER_NOTE =
  "[Runtime] Answer the visitor now with what you found, without calling a tool. Say what you checked and what you could not check yet, and offer to go on in the next message. Do not mention this message.";

/** Appended to an answer cut by the output cap (`finishReason: "length"`, docs/05 §4). */
export const LENGTH_SUFFIX = " …";

/** Replaces an empty answer (docs/05 §4), in the language of the visitor's message (§5.6). */
export const EMPTY_ANSWER_SENTENCES = Object.freeze({
  en: "I couldn't produce an answer this time. Please rephrase your question.",
  fr: "Je n'ai pas pu produire de réponse cette fois. Pouvez-vous reformuler votre question ?",
});
