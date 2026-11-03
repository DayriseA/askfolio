// `askfolio card check (<id>... | --all)` (docs/07-maintainer-cli.md §2.10, docs/04 §6.3, §6.7):
// the checks `build --cards local` applies to a prepared `card.json`, with every error reported.
// For each card: staleness against `askfolio.yaml`, `lock.json`, the CLI's card prompt and the
// prepared `files/`; the JSON parse; then the checks of the build (`checkCard`, the validator of
// the API writer in its every-error mode), with the inputs of the local writer: the filtered set
// is the prepared `files/` and the number check reads `input.json` and every file of it; then,
// once the card's own scan passed, the card is rendered as the build renders it (local
// provenance line) and the rendered `CARD.md` is scanned like any card. The result of each card is
// written to `check.json`, and `CARD.preview.md` when the card passed. No model call, no lock:
// the command only refuses while another command holds `.askfolio/.busy` (checked before and
// again before anything is written), so one agent per card may run it in parallel.
//
// Decisions (this module, docs/07 §2.10): `check.json` is written only into a prepared directory
// (a project never prepared gets none); a failing card's previous `CARD.preview.md` is deleted,
// so a preview always shows a card that passed; a `card-scan` error names the field `CARD.md`
// and its line in the message; a scanner failure on the rendered card is a `card-scan` error too
// (exit 5, as in the build).
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AskfolioConfig,
  CARD_MAX_LISTED_ERRORS,
  CARD_PROMPT_VERSIONS,
  LOCAL_AGENT_CARD_MODEL,
  type LockFile,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import { walk } from "@askfolio/shared/node";
import { writeFileAtomic } from "../../atomic-write.js";
import { byteOrder, filesKeyOf } from "../../build/filter.js";
import { type BuildServices, mostSevere } from "../../build/orchestrate.js";
import type { CliContext } from "../../environment.js";
import { CliError, type CliErrorCode } from "../../errors.js";
import type { Output } from "../../output.js";
import { CARD_PATH, type ScanContext, scanTarget } from "../../scan/index.js";
import { suggestedAllowEntry } from "../../scan/report.js";
import { refuseWhileBusy, type WorkspacePaths } from "../../workspace.js";
import { urlSourcesOf } from "../index.js";
import { readmePathOf } from "../inputs.js";
import { renderCard } from "../render.js";
import { type CardCheckError, checkCard, type ValidationStep } from "../validate.js";
import {
  noCardMessage,
  notPreparedMessage,
  PREPARED_FILES,
  type Prepared,
  parseCardJson,
  preparedFilesHash,
  preparedLabel,
  preparedStaleness,
  readPrepared,
  staleMessage,
} from "./prepared.js";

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

/** One card of the `--json` document, and the content of its `check.json` (docs/07 §2.10). */
export type CardCheckEntry = {
  readonly id: string;
  readonly tier: Tier;
  readonly cardPromptVersion: string;
  readonly status: "passed" | "failed" | "missing" | "stale";
  readonly card: string;
  readonly errorCount: number;
  readonly errors: readonly CheckError[];
  readonly warnings: readonly CheckWarning[];
  readonly preview: string | null;
};

export type CheckResult = { readonly passed: boolean; readonly cards: readonly CardCheckEntry[] };

export type CheckInput = {
  readonly paths: WorkspacePaths;
  readonly config: AskfolioConfig;
  readonly lock: LockFile | null;
  readonly context: CliContext;
  readonly output: Output;
  readonly services: Pick<BuildServices, "scannerRunner">;
  /** The selected projects, in `askfolio.yaml` order. */
  readonly projects: readonly ProjectConfig[];
};

type Checked = {
  readonly entry: CardCheckEntry;
  /** Every error (the entry lists at most `CARD_MAX_LISTED_ERRORS`). */
  readonly errors: readonly CheckError[];
  /** The rendered card, when it passed. */
  readonly markdown: string | null;
  /** The prepared directory, when there is one to write `check.json` into. */
  readonly dir: string | null;
};

function allowFor(id: string, rule: string, fingerprint: string): AllowSuggestion {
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

/** The prepared files: every regular file of `files/`, by POSIX path in byte order. */
async function preparedFiles(dir: string): Promise<string[]> {
  return (await walk(join(dir, PREPARED_FILES.files)))
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.relative.toString("utf8"))
    .sort(byteOrder);
}

class Checker {
  readonly #input: CheckInput;
  readonly #scan: ScanContext;

  constructor(input: CheckInput) {
    this.#input = input;
    this.#scan = {
      config: input.config,
      env: input.context.env,
      output: input.output,
      ...(input.services.scannerRunner === undefined
        ? {}
        : { runner: input.services.scannerRunner }),
    };
  }

  async card(project: ProjectConfig): Promise<Checked> {
    const { paths, config, lock } = this.#input;
    const { id, tier } = project;
    const cardPromptVersion = CARD_PROMPT_VERSIONS[tier];
    const entryOf = (
      status: CardCheckEntry["status"],
      errors: readonly CheckError[],
      warnings: readonly CheckWarning[] = [],
      preview: string | null = null,
    ): CardCheckEntry => ({
      id,
      tier,
      cardPromptVersion,
      status,
      card: preparedLabel(id, PREPARED_FILES.card),
      errorCount: errors.length,
      errors: errors.slice(0, CARD_MAX_LISTED_ERRORS),
      warnings,
      preview,
    });

    const prepared = await readPrepared(paths, id);
    if (prepared === null) {
      const errors: CheckError[] = [
        { step: "missing", field: null, message: notPreparedMessage(id) },
      ];
      return { entry: entryOf("missing", errors), errors, markdown: null, dir: null };
    }
    const lockEntry = lock?.projects[id];
    const filesTreeHash = await preparedFilesHash(prepared.dir);
    const detail = preparedStaleness({
      prepare: prepared.prepare,
      project,
      config,
      entry: lockEntry,
      filesKey: lockEntry === undefined ? null : filesKeyOf(config, project, lockEntry.commit),
      filesTreeHash,
    });
    if (detail !== null) {
      const errors: CheckError[] = [
        { step: "stale", field: null, message: staleMessage(id, detail) },
      ];
      return { entry: entryOf("stale", errors), errors, markdown: null, dir: prepared.dir };
    }

    const cardPath = join(prepared.dir, PREPARED_FILES.card);
    let text: string | null = null;
    try {
      if ((await lstat(cardPath)).isFile()) text = await readFile(cardPath, "utf8");
    } catch {
      text = null;
    }
    if (text === null) {
      const errors: CheckError[] = [{ step: "missing", field: null, message: noCardMessage(id) }];
      return { entry: entryOf("missing", errors), errors, markdown: null, dir: prepared.dir };
    }
    const parsed = parseCardJson(text);
    if ("error" in parsed) {
      const errors: CheckError[] = [{ step: "json", field: "card", message: parsed.error }];
      return { entry: entryOf("failed", errors), errors, markdown: null, dir: prepared.dir };
    }
    if (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
      const errors: CheckError[] = [
        { step: "json", field: "card", message: "card.json is not a JSON object" },
      ];
      return { entry: entryOf("failed", errors), errors, markdown: null, dir: prepared.dir };
    }

    const checked = checkCard(parsed.value, await this.#context(project, prepared));
    const matched = new Set(
      checked.errors.filter((error) => error.match !== undefined).map((error) => error.field),
    );
    const errors = checked.errors.map((error) => reported(id, error, matched));
    const warnings: CheckWarning[] = checked.warnings.map((warning) => ({
      step: "scan",
      field: warning.field,
      message: `${warning.rule} ${warning.fingerprint} ${warning.preview}`,
      rule: warning.rule,
      fingerprint: warning.fingerprint,
      preview: warning.preview,
    }));
    let markdown: string | null = null;
    if (checked.card !== null && !errors.some((error) => error.step === "scan")) {
      // The card's own text passed the scan: render it as the build would, and scan the result.
      const rendered = renderCard({
        card: checked.card,
        project,
        facts: prepared.facts,
        cardPromptVersion,
        cardSource: "local",
        cardModel: LOCAL_AGENT_CARD_MODEL,
      });
      errors.push(...(await this.#scanRendered(id, rendered)));
      if (errors.length === 0) markdown = rendered;
    }
    const status = errors.length === 0 ? "passed" : "failed";
    const preview = status === "passed" ? preparedLabel(id, PREPARED_FILES.preview) : null;
    return {
      entry: entryOf(status, errors, warnings, preview),
      errors,
      markdown,
      dir: prepared.dir,
    };
  }

  /** The validation context of the local writer (docs/04 §6.3): the prepared copy is the set. */
  async #context(project: ProjectConfig, prepared: Prepared) {
    const { config } = this.#input;
    const filesDir = join(prepared.dir, PREPARED_FILES.files);
    const paths = await preparedFiles(prepared.dir);
    const read = (path: string) => readFile(join(filesDir, ...path.split("/")), "utf8");
    const texts = [prepared.inputText];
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
      facts: prepared.facts,
    };
  }

  /** Scans the rendered card as the build scans `CARD.md`, without writing a report. */
  async #scanRendered(id: string, markdown: string): Promise<CheckError[]> {
    const dir = await mkdtemp(join(tmpdir(), "askfolio-card-check-"));
    try {
      await writeFile(join(dir, CARD_PATH), markdown);
      const result = await scanTarget(
        { target: id, root: dir, files: [CARD_PATH], kind: "card" },
        this.#scan,
      );
      return result.findings.flatMap((finding) =>
        finding.rules.map(
          (rule): CheckError => ({
            step: "card-scan",
            field: CARD_PATH,
            message: `line ${finding.line}: ${rule} ${finding.fingerprint} ${finding.preview}`,
            rule,
            fingerprint: finding.fingerprint,
            preview: finding.preview,
            allow: allowFor(id, rule, finding.fingerprint),
          }),
        ),
      );
    } catch (error) {
      if (error instanceof CliError && error.code === "secrets_found") {
        return [{ step: "card-scan", field: CARD_PATH, message: error.message }];
      }
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

/** The error code of a card that did not pass. */
function codeOf(checked: Checked): CliErrorCode {
  const { status } = checked.entry;
  if (status === "missing") return "card_missing";
  if (status === "stale") return "card_stale";
  return checked.errors.some((error) => error.step === "card-scan")
    ? "secrets_found"
    : "card_invalid";
}

function printCard(checked: Checked, width: number, output: Output): void {
  const { entry, errors } = checked;
  const id = entry.id.padEnd(width);
  if (entry.status === "passed") {
    output.line(
      `✔ ${id}passed (${entry.cardPromptVersion}); review ${entry.preview ?? preparedLabel(entry.id, PREPARED_FILES.preview)}`,
    );
  } else if (entry.status === "missing" || entry.status === "stale") {
    output.line(`✖ ${id}${codeOf(checked)}: ${errors[0]?.message ?? ""}`);
  } else {
    const count = `${errors.length} ${errors.length === 1 ? "check" : "checks"}`;
    output.line(`✖ ${id}card.json failed ${count} (${entry.cardPromptVersion})`);
    for (const error of entry.errors) {
      // A scan match is printed as the scan report prints it: rule, fingerprint, preview.
      const message =
        error.rule === undefined
          ? error.message
          : error.message.replace(
              `${error.rule} ${error.fingerprint} ${error.preview}`,
              `${error.rule}  ${error.fingerprint}  ${error.preview}`,
            );
      output.line(`    ${error.step.padEnd(10)}${error.field ?? ""}: ${message}`);
    }
    if (errors.length > entry.errors.length) {
      output.line(`    … and ${errors.length - entry.errors.length} more (see check.json)`);
    }
    const suggestions = entry.errors.flatMap((error) => (error.allow === undefined ? [] : [error]));
    if (suggestions.length > 0) {
      output.line("  To accept a false positive, add to askfolio.yaml under scan.allow:");
      for (const error of suggestions) {
        output.line(
          `  ${suggestedAllowEntry(entry.id, CARD_PATH, error.rule ?? "", error.fingerprint ?? "")}`,
        );
      }
    }
    output.line(`  Fix ${entry.card}, then run: askfolio card check ${entry.id}`);
  }
  for (const warning of entry.warnings) {
    output.warn(
      `${entry.id}: card.json ${warning.field}: possible prompt-injection phrase (${warning.message})`,
    );
  }
}

/**
 * Runs `card check` on the selected projects. Returns the document when every card passed;
 * otherwise throws a `CliError` carrying it, with the code of the highest-priority failure (5 for
 * a finding in a rendered card, then 6).
 */
export async function runCheck(input: CheckInput): Promise<CheckResult> {
  const { paths, output } = input;
  const checker = new Checker(input);
  const results: Checked[] = [];
  for (const project of input.projects) results.push(await checker.card(project));

  // A card prepare or a build may have started meanwhile: write nothing under its feet.
  await refuseWhileBusy(paths);
  for (const checked of results) {
    if (checked.dir === null) continue;
    await writeFileAtomic(
      join(checked.dir, PREPARED_FILES.check),
      `${JSON.stringify(checked.entry, null, 2)}\n`,
      output,
    );
    const preview = join(checked.dir, PREPARED_FILES.preview);
    if (checked.markdown !== null) await writeFileAtomic(preview, checked.markdown, output);
    else await rm(preview, { force: true });
  }

  const width = Math.max(0, ...input.projects.map((project) => project.id.length)) + 3;
  for (const checked of results) printCard(checked, width, output);
  const cards = results.map((checked) => checked.entry);
  const result: CheckResult = { passed: cards.every((card) => card.status === "passed"), cards };
  const failures = results
    .filter((checked) => checked.entry.status !== "passed")
    .map((checked) => ({ checked, error: new CliError(codeOf(checked), checked.entry.id) }));
  if (failures.length > 0) {
    throw new CliError(
      mostSevere(failures).error.code,
      failures
        .map(({ checked }) => {
          const code = codeOf(checked);
          return checked.entry.status === "failed"
            ? `${checked.entry.id}: ${code}: card.json failed ${checked.errors.length} ${checked.errors.length === 1 ? "check" : "checks"}`
            : `${checked.entry.id}: ${code}: ${checked.errors[0]?.message ?? ""}`;
        })
        .join("\n"),
      { result },
    );
  }
  return result;
}
