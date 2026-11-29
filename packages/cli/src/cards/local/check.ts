// `askfolio card check (<id>... | --all)` (docs/07-maintainer-cli.md §2.10, docs/04 §6.3, §6.7):
// the checks `build` applies to a prepared `card.json`, with every error reported. For each card:
// staleness against `askfolio.yaml`, `lock.json`, the CLI's card prompt and the prepared `files/`;
// the JSON parse; then the checks of the build (`checkCard`): the filtered set is the prepared
// `files/` and the number check reads `input.json` and every file of it; then, once the card's own
// scan passed, the card is rendered as the build renders it (provenance line included) and the
// rendered `CARD.md` is scanned like any card and measured against `limits.maxCardChars` (D24),
// its size reported in characters and estimated tokens. The result of each card is
// written to `check.json`, and `CARD.preview.md` when the card passed. No model call, no lock:
// the command only refuses while another command holds `.askfolio/.busy` (checked before and
// again before anything is written), so one agent per card may run it in parallel.
//
// Decisions (this module, docs/07 §2.10): `check.json` is written only into a prepared directory
// (a project never prepared gets none); a failing card's previous `CARD.preview.md` is deleted,
// so a preview always shows a card that passed; a `card-scan` error names the field `CARD.md`
// and its line in the message; a scanner failure on the rendered card is a `card-scan` error too
// (exit 5, as in the build); the owner notes of each card are read once, and notes that cannot be
// used fail that card with a `notes` error (field `card.notes`) and the command with
// `invalid_config` (exit 3, whatever the other cards give), every other card still checked; that
// card's `check.json` is rewritten and its older preview deleted; a card over
// `limits.maxCardChars` is one `size` error, field `CARD.md`;
// `chars` and `estimatedTokens` are those of the rendered card, `null` when it was not rendered;
// a term of `card.forbiddenTerms` in the rendered card or its line of `index.md` is one `terms`
// error per term, field `card.forbiddenTerms[<n>]`, checked whenever the card passed the schema
// (D25), its message naming where the term is and never the term.
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AskfolioConfig,
  CARD_MAX_LISTED_ERRORS,
  CARD_PROMPT_VERSIONS,
  type LockFile,
  type ProjectConfig,
  type Tier,
} from "@askfolio/shared";
import { writeFileAtomic } from "../../atomic-write.js";
import { filesKeyOf } from "../../build/filter.js";
import { type BuildServices, mostSevere } from "../../build/orchestrate.js";
import type { CliContext } from "../../environment.js";
import { CliError, type CliErrorCode } from "../../errors.js";
import type { Output } from "../../output.js";
import { CARD_PATH, type ScanContext, scanTarget } from "../../scan/index.js";
import { suggestedAllowEntry } from "../../scan/report.js";
import { refuseWhileBusy, type WorkspacePaths } from "../../workspace.js";
import { cardTermFindings, termErrors } from "../limits.js";
import { type OwnerNotes, readOwnerNotes } from "../notes.js";
import { cardSize, cardSizeLine, cardTooLarge, renderCard } from "../render.js";
import { foldedTerms, shownPreview } from "../terms.js";
import {
  allowFor,
  type CheckError,
  type CheckWarning,
  checkLocalCard,
  filteredPaths,
  localValidationContext,
} from "./checks.js";
import {
  incompatibleMessage,
  inputJsonText,
  noCardMessage,
  notPreparedMessage,
  PREPARED_FILES,
  parseCardJson,
  preparedDir,
  preparedFilesHash,
  preparedLabel,
  preparedNotesHash,
  preparedStaleness,
  readCardText,
  readPreparedDir,
  staleMessage,
} from "./prepared.js";

export { CHECK_STEPS, type CheckError, type CheckStep, type CheckWarning } from "./checks.js";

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
  /** Characters (code points) of the rendered card; `null` when it was not rendered. */
  readonly chars: number | null;
  /** `chars / 4`, rounded to the hundred; `null` when the card was not rendered. */
  readonly estimatedTokens: number | null;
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

  async card(project: ProjectConfig, notesRead: OwnerNotes | null | CliError): Promise<Checked> {
    const { paths, config, lock } = this.#input;
    const { id, tier } = project;
    const cardPromptVersion = CARD_PROMPT_VERSIONS[tier];
    const entryOf = (
      status: CardCheckEntry["status"],
      errors: readonly CheckError[],
      warnings: readonly CheckWarning[] = [],
      preview: string | null = null,
      size: { chars: number; estimatedTokens: number } | null = null,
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
      chars: size?.chars ?? null,
      estimatedTokens: size?.estimatedTokens ?? null,
    });

    const read = await readPreparedDir(paths, id);
    if (notesRead instanceof CliError) {
      // Notes that cannot be used: the card's earlier result and preview must not survive.
      const errors: CheckError[] = [
        { step: "notes", field: "card.notes", message: notesRead.message },
      ];
      const dir =
        read.kind === "missing"
          ? await existingDir(preparedDir(paths, id))
          : read.kind === "incompatible"
            ? read.dir
            : read.prepared.dir;
      return { entry: entryOf("failed", errors), errors, markdown: null, dir };
    }
    const notes = notesRead;
    if (read.kind === "missing") {
      const errors: CheckError[] = [
        { step: "missing", field: null, message: notPreparedMessage(id) },
      ];
      return { entry: entryOf("missing", errors), errors, markdown: null, dir: null };
    }
    if (read.kind === "incompatible") {
      const errors: CheckError[] = [
        { step: "stale", field: null, message: incompatibleMessage(id) },
      ];
      return { entry: entryOf("stale", errors), errors, markdown: null, dir: read.dir };
    }
    const { prepared } = read;
    const lockEntry = lock?.projects[id];
    const filesTreeHash = await preparedFilesHash(prepared.dir);
    const detail = preparedStaleness({
      prepare: prepared.prepare,
      project,
      config,
      notes,
      preparedNotesSha256: await preparedNotesHash(prepared.dir),
      entry: lockEntry,
      filesKey:
        lockEntry === undefined ? null : filesKeyOf(config, project, lockEntry.commit, paths.root),
      filesTreeHash,
    });
    if (detail !== null) {
      const errors: CheckError[] = [
        { step: "stale", field: null, message: staleMessage(id, detail) },
      ];
      return { entry: entryOf("stale", errors), errors, markdown: null, dir: prepared.dir };
    }

    const text = await readCardText(prepared.dir);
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

    const filesDir = join(prepared.dir, PREPARED_FILES.files);
    const kept = await filteredPaths(filesDir);
    const checked = checkLocalCard(
      id,
      parsed.value,
      await localValidationContext({
        project,
        config,
        filesDir,
        paths: kept,
        // input.json as card prepare writes it, computed as the build computes it: an edit of
        // the file on disk cannot add numbers the build would not accept.
        inputText: inputJsonText(project, config.owner.name, prepared.facts, kept, notes !== null),
        notesText: notes?.text ?? null,
        facts: prepared.facts,
      }),
    );
    const { errors, warnings } = checked;
    let markdown: string | null = null;
    let size: { chars: number; estimatedTokens: number } | null = null;
    if (checked.card !== null) {
      const rendered = renderCard({
        card: checked.card,
        project,
        facts: prepared.facts,
        cardPromptVersion,
      });
      if (!errors.some((error) => error.step === "scan")) {
        // The card's own text passed the scan: scan the rendered card as the build would and
        // measure it against the guardrail.
        errors.push(...(await this.#scanRendered(project, rendered)));
        size = cardSize(rendered);
        const tooLarge = cardTooLarge(size, config.defaults.limits.maxCardChars);
        if (tooLarge !== null) errors.push({ step: "size", field: CARD_PATH, message: tooLarge });
      }
      // The owner's limit (D25): the rendered card and the project's line of index.md hold no
      // term of card.forbiddenTerms; the message names the term's key, never the term.
      errors.push(
        ...termErrors(id, cardTermFindings(project, rendered, prepared.facts, checked.card)).map(
          (error): CheckError => ({ step: "terms", field: error.key, message: error.message }),
        ),
      );
      if (errors.length === 0) markdown = rendered;
    }
    const status = errors.length === 0 ? "passed" : "failed";
    const preview = status === "passed" ? preparedLabel(id, PREPARED_FILES.preview) : null;
    return {
      entry: entryOf(status, errors, warnings, preview, size),
      errors,
      markdown,
      dir: prepared.dir,
    };
  }

  /** Scans the rendered card as the build scans `CARD.md`, without writing a report. */
  async #scanRendered(project: ProjectConfig, markdown: string): Promise<CheckError[]> {
    const { id } = project;
    // A preview is the start of the matched text: not shown when its line holds a term of
    // card.forbiddenTerms, or when it is part of one (D25).
    const terms = foldedTerms(project.card?.forbiddenTerms);
    const lines = markdown.split("\n");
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
            message: `line ${finding.line}: ${rule} ${finding.fingerprint} ${shownPreview(finding.preview, lines[finding.line - 1] ?? "", terms)}`,
            rule,
            fingerprint: finding.fingerprint,
            preview: shownPreview(finding.preview, lines[finding.line - 1] ?? "", terms),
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

/** `true` for a card whose owner notes could not be used (step `notes`). */
function notesFailed(checked: Checked): boolean {
  return checked.errors.some((error) => error.step === "notes");
}

/** `dir` when it is a directory, else `null`. */
async function existingDir(dir: string): Promise<string | null> {
  try {
    return (await lstat(dir)).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/** The error code of a card that did not pass. */
function codeOf(checked: Checked): CliErrorCode {
  const { status } = checked.entry;
  if (status === "missing") return "card_missing";
  if (status === "stale") return "card_stale";
  if (checked.errors.some((error) => error.step === "notes")) return "invalid_config";
  return checked.errors.some((error) => error.step === "card-scan")
    ? "secrets_found"
    : "card_invalid";
}

function printCard(checked: Checked, width: number, output: Output): void {
  const { entry, errors } = checked;
  const id = entry.id.padEnd(width);
  const sizeLine =
    entry.chars === null || entry.estimatedTokens === null
      ? null
      : `    ${cardSizeLine({ chars: entry.chars, estimatedTokens: entry.estimatedTokens })}`;
  if (entry.status === "passed") {
    output.line(
      `✔ ${id}passed (${entry.cardPromptVersion}); review ${entry.preview ?? preparedLabel(entry.id, PREPARED_FILES.preview)}`,
    );
    if (sizeLine !== null) output.line(sizeLine);
  } else if (entry.status === "missing" || entry.status === "stale" || notesFailed(checked)) {
    output.line(`✖ ${id}${codeOf(checked)}: ${errors[0]?.message ?? ""}`);
  } else {
    const count = `${errors.length} ${errors.length === 1 ? "check" : "checks"}`;
    output.line(`✖ ${id}card.json failed ${count} (${entry.cardPromptVersion})`);
    if (sizeLine !== null) output.line(sizeLine);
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
  for (const project of input.projects) {
    // Notes that cannot be used fail their card (exit 3); the other cards are still checked.
    let notes: OwnerNotes | null | CliError;
    try {
      notes = await readOwnerNotes(paths, input.config, project);
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== "invalid_config") throw error;
      notes = error;
    }
    results.push(await checker.card(project, notes));
  }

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
    // Owner notes that cannot be used are a configuration error: exit 3 whatever the other cards.
    const notes = failures.find(({ checked }) => notesFailed(checked));
    throw new CliError(
      notes === undefined ? mostSevere(failures).error.code : "invalid_config",
      failures
        .map(({ checked }) => {
          const code = codeOf(checked);
          return checked.entry.status === "failed" && !notesFailed(checked)
            ? `${checked.entry.id}: ${code}: card.json failed ${checked.errors.length} ${checked.errors.length === 1 ? "check" : "checks"}`
            : `${checked.entry.id}: ${code}: ${checked.errors[0]?.message ?? ""}`;
        })
        .join("\n"),
      { result },
    );
  }
  return result;
}
