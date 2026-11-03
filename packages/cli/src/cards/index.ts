// Card generation for one project (docs/04-snapshot-and-manifest.md §6): the prompt of its tier,
// the input message built from its filtered set, one model call, validation, at most one repair
// call that sends the errors back, then the rendered `CARD.md`. Nothing is written here: the build
// (task 11) writes the card, scans it as a target and records `cardKey`. For every tier, file
// content reaches the model only through the input message, from the owner's machine.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type AskfolioConfig, CARD_MAX_LISTED_ERRORS, type ProjectConfig } from "@askfolio/shared";
import type { ModelMessage } from "ai";
import { isManifest } from "../build/filter-rules.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import { assembleCardInputs, type CardFacts, type CardInputs } from "./inputs.js";
import { type CardLanguageModel, CardLlm, type ResponseMode } from "./llm.js";
import { type CardPrompt, loadCardPrompt } from "./prompts.js";
import { renderCard } from "./render.js";
import { isBuildManifest } from "./samples.js";
import type { CardJson } from "./schema.js";
import { type CardValidation, type CardValidationContext, validateCardText } from "./validate.js";

export {
  type CardKeyInput,
  type CardWriter,
  cardWriterId,
  computeCardKey,
  ownerInputsSha256,
} from "./card-key.js";
export {
  assembleCardInputs,
  CARD_API_INPUTS_VERSION,
  type CardFacts,
  type CardInputs,
  type CollapsedTree,
  cardTree,
  collapseTree,
  messageFacts,
  messageProject,
  README_NAMES,
  readmePathOf,
} from "./inputs.js";
export {
  type CardLanguageModel,
  type CardLlmConfig,
  cardLlmConfigOf,
  createCardModel,
  type FetchFunction,
} from "./llm.js";
export { type CardPrompt, loadCardPrompt } from "./prompts.js";
export { renderCard } from "./render.js";
export { type CardJson, cardJsonSchemaFor } from "./schema.js";

export type GenerateCardInput = {
  /** `owner`, `scan.allow` of `askfolio.yaml`. */
  readonly config: AskfolioConfig;
  readonly project: ProjectConfig;
  readonly facts: CardFacts;
  /** The kept paths of the filtered set. */
  readonly paths: readonly string[];
  /** The filtered work directory the paths are relative to. */
  readonly filesDir: string;
  readonly model: CardLanguageModel;
  /** The model id `model` calls (`ASKFOLIO_CARD_MODEL`), named by the provenance line. */
  readonly cardModel: string;
  /** `ASKFOLIO_LLM_PROVIDER_OPTIONS`, or `defaultProviderOptions(baseUrl)`. */
  readonly providerOptions: Readonly<Record<string, unknown>>;
  readonly output?: Output;
  /** Waits between retries; injected by tests. */
  readonly sleep?: (ms: number) => Promise<void>;
};

export type GeneratedCard = {
  readonly card: CardJson;
  /** The rendered `CARD.md`. */
  readonly markdown: string;
  readonly cardPromptVersion: string;
  readonly inputs: CardInputs;
  /** `1` without a repair, `2` with one. */
  readonly attempts: number;
  /** HTTP requests made, retries included. */
  readonly calls: number;
  readonly mode: ResponseMode;
};

function errorList(validation: Extract<CardValidation, { ok: false }>): string {
  const listed = validation.errors.slice(0, CARD_MAX_LISTED_ERRORS).map((error) => `- ${error}`);
  const more = validation.errors.length - listed.length;
  if (more > 0) listed.push(`- and ${more} more`);
  return listed.join("\n");
}

/** The user message of the repair call. */
export function repairMessage(validation: Extract<CardValidation, { ok: false }>): string {
  return [
    `The card failed the ${validation.step} check:`,
    errorList(validation),
    "",
    "Return the corrected card: one JSON object matching the card schema and nothing else, following every rule of the instructions.",
  ].join("\n");
}

/**
 * The full texts card URLs may come from (§6.3): the README and every manifest of the filtered set
 * (the build and package manifests of §6.1 and of §4.2 stage 7), in path order.
 */
export async function urlSourcesOf(
  paths: readonly string[],
  readmePath: string | null,
  read: (path: string) => Promise<string>,
): Promise<string[]> {
  const urlSources: string[] = [];
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (path === readmePath || isBuildManifest(path) || isManifest(name)) {
      urlSources.push(await read(path));
    }
  }
  return urlSources;
}

async function validationContext(
  input: GenerateCardInput,
  inputs: CardInputs,
  read: (path: string) => Promise<string>,
): Promise<CardValidationContext> {
  const urlSources = await urlSourcesOf(inputs.paths, inputs.readmePath, read);
  return {
    projectId: input.project.id,
    tier: input.project.tier,
    ownerEmails: input.config.owner.emails,
    allow: input.config.scan.allow,
    paths: inputs.paths,
    collapsed: inputs.collapsed,
    urlSources,
    ownerLinks: (input.project.card?.links ?? []).map((link) => link.url),
    inputText: inputs.text,
    facts: input.facts,
  };
}

/** The size and shape of a card message, for the debug output. */
export function describeInputs(inputs: CardInputs): string {
  const tree =
    inputs.treeLevel === null
      ? "every path"
      : inputs.treeOmitted === 0
        ? `collapsed at level ${inputs.treeLevel}`
        : `collapsed at level ${inputs.treeLevel}, ${inputs.treeOmitted} entries left out`;
  const { tree: entries, readme, samples } = inputs.message;
  return [
    `${Buffer.byteLength(inputs.text, "utf8")} bytes`,
    `tree ${entries.length} entries (${tree})`,
    `README ${readme === null ? "none" : `${Buffer.byteLength(readme.content, "utf8")} bytes`}`,
    `${samples.length} samples`,
  ].join(", ");
}

/** Generates and renders the card of one project; throws `card_invalid` or `llm_unavailable`. */
export async function generateCard(
  input: GenerateCardInput,
  prompt?: CardPrompt,
): Promise<GeneratedCard> {
  const { project } = input;
  const cardPrompt = prompt ?? (await loadCardPrompt(project.tier));
  const local = (path: string) => join(input.filesDir, ...path.split("/"));
  const read = (path: string) => readFile(local(path), "utf8");
  const size = async (path: string) => (await stat(local(path))).size;
  const inputs = await assembleCardInputs({
    project,
    ownerName: input.config.owner.name,
    facts: input.facts,
    paths: input.paths,
    files: { read, size },
  });
  const context = await validationContext(input, inputs, read);
  input.output?.debug(`${project.id}: card message ${describeInputs(inputs)}`);
  const llm = new CardLlm({
    model: input.model,
    providerOptions: input.providerOptions,
    ...(input.output === undefined ? {} : { output: input.output }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
  });
  const request = { projectId: project.id, tier: project.tier, instructions: cardPrompt.body };
  const messages: ModelMessage[] = [{ role: "user", content: inputs.text }];

  let validation: CardValidation | undefined;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const text = await llm.complete({ ...request, messages });
    validation = validateCardText(text, context);
    if (validation.ok) {
      const markdown = renderCard({
        card: validation.card,
        project,
        facts: input.facts,
        cardPromptVersion: cardPrompt.cardPromptVersion,
        cardSource: "api",
        cardModel: input.cardModel,
      });
      return {
        card: validation.card,
        markdown,
        cardPromptVersion: cardPrompt.cardPromptVersion,
        inputs,
        attempts: attempt,
        calls: llm.calls,
        mode: llm.mode,
      };
    }
    input.output?.debug(
      `${project.id}: card attempt ${attempt} failed the ${validation.step} check (${validation.errors.length} errors)`,
    );
    messages.push(
      { role: "assistant", content: text === "" ? "(empty answer)" : text },
      { role: "user", content: repairMessage(validation) },
    );
  }
  const failed = validation as Extract<CardValidation, { ok: false }>;
  throw new CliError(
    "card_invalid",
    `card for ${project.id} failed the ${failed.step} check after one repair attempt:\n${errorList(failed)}`,
  );
}
