// The checks of a card (docs/04 §6.3, §6.7, docs/07 §2.10), shared by `card check` (on the
// prepared `files/`) and `build` (on the build's own filtered set in `work/`): the validator
// (`checkCard`) in the context of the files the agent received, and its errors as `card check`
// reports them.
//
// docs/04 §6.3: the texts card URLs may come from are the README and every
// manifest of the filtered set: the build and package manifests of `isBuildManifest` and the
// manifests of §4.2 stage 7 (`isManifest`).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AskfolioConfig, ProjectConfig } from "@askfolio/shared";
import { walk } from "@askfolio/shared/node";
import { byteOrder } from "../../build/filter.js";
import { isManifest } from "../../build/filter-rules.js";
import { CARD_PATH } from "../../scan/index.js";
import { type CardFacts, readmePathOf } from "../inputs.js";
import type { CardJson } from "../schema.js";
import {
  holdsForbiddenTerm,
  type LimitMatcher,
  limitMatchers,
  TERM_PLACEHOLDER,
} from "../terms.js";
import {
  type CardCheckError,
  type CardValidationContext,
  checkCard,
  type ValidationStep,
} from "../validate.js";

/** Build and package manifests by name (docs/04 §6.3). */
const BUILD_MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "composer.json",
  "Gemfile",
  "Dockerfile",
  "Makefile",
  "tsconfig.json",
]);

/**
 * `true` for a build or package manifest of docs/04 §6.3: the names above, `build.gradle*`,
 * `*.csproj`, `docker-compose*.yml` and `.github/workflows/*.yml`.
 */
export function isBuildManifest(path: string): boolean {
  const segments = path.split("/");
  const name = segments[segments.length - 1] ?? "";
  if (BUILD_MANIFEST_NAMES.has(name)) return true;
  if (name.startsWith("build.gradle") || name.endsWith(".csproj")) return true;
  if (name.startsWith("docker-compose") && name.endsWith(".yml")) return true;
  return (
    segments.length === 3 &&
    segments[0] === ".github" &&
    segments[1] === "workflows" &&
    name.endsWith(".yml")
  );
}

/**
 * The full texts card URLs may come from (§6.3): the README and every manifest of the filtered set
 * (the build and package manifests and those of §4.2 stage 7), in path order.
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

/** The steps of docs/07 §2.10, in their order. */
export const CHECK_STEPS = [
  "notes",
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
  "size",
  "terms",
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
 * shows that match, by rule, fingerprint and preview. Nor is a quoted text that holds a term of
 * `card.forbiddenTerms` or matches a pattern of `card.forbiddenPatterns` (D6: no message holds
 * either).
 */
function reported(
  id: string,
  error: CardCheckError,
  matched: ReadonlySet<string>,
  terms: readonly LimitMatcher[],
): CheckError {
  const step = STEP_OF[error.step];
  if (error.match === undefined) {
    const quoted = error.quoted ?? "";
    const message =
      // A `numbers` error is not masked for a scan match (its message stays as written); a
      // forbidden term in it still is.
      quoted !== "" && error.step !== "numbers" && matched.has(error.field)
        ? error.message.split(quoted).join("[not shown: the field matches a scan rule]")
        : quoted !== "" && holdsForbiddenTerm(quoted, terms)
          ? error.message.split(quoted).join(TERM_PLACEHOLDER)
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
 * The validation context of a card (docs/04 §6.3, §6.7), shared by `card check` (the prepared
 * `files/`) and `build` (the build's own filtered set in `work/`): the filtered set is `paths`
 * under `filesDir`; the number check reads `inputText` (`input.json`), the owner notes and every
 * file of the set, since the agent may read any of them.
 */
export async function localValidationContext(input: {
  readonly project: ProjectConfig;
  readonly config: AskfolioConfig;
  readonly filesDir: string;
  readonly paths: readonly string[];
  readonly inputText: string;
  /** The text of the owner notes (D6), `null` when the project has none. */
  readonly notesText: string | null;
  readonly facts: CardFacts;
}): Promise<CardValidationContext> {
  const { project, config, filesDir, paths } = input;
  const read = (path: string) => readFile(join(filesDir, ...path.split("/")), "utf8");
  const texts = [input.inputText];
  if (input.notesText !== null) texts.push(input.notesText);
  for (const path of paths) texts.push(await read(path));
  return {
    projectId: project.id,
    tier: project.tier,
    ownerEmails: config.owner.emails,
    allow: config.scan.allow,
    paths,
    urlSources: await urlSourcesOf(paths, readmePathOf(paths), read),
    ownerLinks: (project.card?.links ?? []).map((link) => link.url),
    forbiddenTerms: project.card?.forbiddenTerms ?? [],
    forbiddenPatterns: project.card?.forbiddenPatterns ?? [],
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
  const terms = limitMatchers(context);
  return {
    card: checked.card,
    errors: checked.errors.map((error) => reported(id, error, matched, terms)),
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
