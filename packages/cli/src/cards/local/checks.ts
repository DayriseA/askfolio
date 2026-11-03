// The checks of a card written by a local agent (docs/04 §6.3, §6.7, docs/07 §2.10), shared by
// `card check` (on the prepared `files/`) and `build --cards local` (on the build's own filtered
// set in `work/`): the validator's every-error mode (`checkCard`) in the local writer's context,
// and its errors as `card check` reports them.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AskfolioConfig, ProjectConfig } from "@askfolio/shared";
import { walk } from "@askfolio/shared/node";
import { byteOrder } from "../../build/filter.js";
import { CARD_PATH } from "../../scan/index.js";
import { urlSourcesOf } from "../index.js";
import { type CardFacts, readmePathOf } from "../inputs.js";
import type { CardJson } from "../schema.js";
import {
  type CardCheckError,
  type CardValidationContext,
  checkCard,
  type ValidationStep,
} from "../validate.js";

/** The steps of docs/07 §2.10, in their order. */
export const CHECK_STEPS = [
  "stale",
  "missing",
  "json",
  "schema",
  "code",
  "url",
  "evidence",
  "number",
  "scan",
  "card-scan",
] as const;
export type CheckStep = (typeof CHECK_STEPS)[number];

/** The step names of the validator, as `card check` reports them. */
const STEP_OF: { readonly [S in ValidationStep]: CheckStep } = Object.freeze({
  schema: "schema",
  "no-code": "code",
  urls: "url",
  evidence: "evidence",
  numbers: "number",
  scan: "scan",
});

/** The `scan.allow` entry that would accept a finding of the card (docs/04 §5.4). */
export type AllowSuggestion = {
  readonly target: string;
  readonly path: string;
  readonly rule: string;
  readonly fingerprint: string;
  readonly reason: "<why>";
};

export type CheckError = {
  readonly step: CheckStep;
  /** The field the error names; `card` for the whole object; `null` for `stale` and `missing`. */
  readonly field: string | null;
  readonly message: string;
  readonly rule?: string;
  readonly fingerprint?: string;
  readonly preview?: string;
  readonly allow?: AllowSuggestion;
};

/** An `injection-phrase` match in the card: reported, never failing. */
export type CheckWarning = {
  readonly step: "scan";
  readonly field: string;
  readonly message: string;
  readonly rule: string;
  readonly fingerprint: string;
  readonly preview: string;
};

export function allowFor(id: string, rule: string, fingerprint: string): AllowSuggestion {
  return { target: id, path: CARD_PATH, rule, fingerprint, reason: "<why>" };
}

/**
 * A validator error as `card check` reports it. A text it quotes from a field that matched a scan
 * rule is not repeated (`matched`: the fields of the card's `scan` errors): only the scan error
 * shows that match, by rule, fingerprint and preview.
 */
function reported(id: string, error: CardCheckError, matched: ReadonlySet<string>): CheckError {
  const step = STEP_OF[error.step];
  if (error.match === undefined) {
    const message =
      error.quoted !== undefined && error.quoted !== "" && matched.has(error.field)
        ? error.message.split(error.quoted).join("[not shown: the field matches a scan rule]")
        : error.message;
    return { step, field: error.field, message };
  }
  const { rule, fingerprint, preview } = error.match;
  return {
    step,
    field: error.field,
    message: `${rule} ${fingerprint} ${preview}`,
    rule,
    fingerprint,
    preview,
    allow: allowFor(id, rule, fingerprint),
  };
}

/** The files of a filtered set: every regular file under `filesDir`, by POSIX path in byte order. */
export async function filteredPaths(filesDir: string): Promise<string[]> {
  return (await walk(filesDir))
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.relative.toString("utf8"))
    .sort(byteOrder);
}

/**
 * The validation context of the local writer (docs/04 §6.3, §6.7), shared by `card check` (the
 * prepared `files/`) and `build --cards local` (the build's own filtered set in `work/`): the
 * filtered set is `paths` under `filesDir`; the number check reads `inputText` (`input.json`) and
 * every file of the set, since the agent may read any of them; the tree is never collapsed.
 */
export async function localValidationContext(input: {
  readonly project: ProjectConfig;
  readonly config: AskfolioConfig;
  readonly filesDir: string;
  readonly paths: readonly string[];
  readonly inputText: string;
  readonly facts: CardFacts;
}): Promise<CardValidationContext> {
  const { project, config, filesDir, paths } = input;
  const read = (path: string) => readFile(join(filesDir, ...path.split("/")), "utf8");
  const texts = [input.inputText];
  for (const path of paths) texts.push(await read(path));
  return {
    projectId: project.id,
    tier: project.tier,
    ownerEmails: config.owner.emails,
    allow: config.scan.allow,
    paths,
    // The tree of input.json is never collapsed (docs/04 §6.7).
    collapsed: new Map<string, string>(),
    urlSources: await urlSourcesOf(paths, readmePathOf(paths), read),
    ownerLinks: (project.card?.links ?? []).map((link) => link.url),
    // Numbers may come from anything the agent received; no number token spans a newline.
    inputText: texts.join("\n"),
    facts: input.facts,
  };
}

/**
 * Every check of a parsed `card.json` (`checkCard`), its errors as `card check` reports them: no
 * URL beyond its scheme, host and path, no text of a field that matched a scan rule.
 */
export function checkLocalCard(
  id: string,
  value: unknown,
  context: CardValidationContext,
): { card: CardJson | null; errors: CheckError[]; warnings: CheckWarning[] } {
  const checked = checkCard(value, context);
  const matched = new Set(
    checked.errors.filter((error) => error.match !== undefined).map((error) => error.field),
  );
  return {
    card: checked.card,
    errors: checked.errors.map((error) => reported(id, error, matched)),
    warnings: checked.warnings.map((warning) => ({
      step: "scan",
      field: warning.field,
      message: `${warning.rule} ${warning.fingerprint} ${warning.preview}`,
      rule: warning.rule,
      fingerprint: warning.fingerprint,
      preview: warning.preview,
    })),
  };
}
