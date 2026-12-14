// CLI errors and exit codes (docs/07-maintainer-cli.md §1.2). `CLI_EXIT_CODES` is the single
// mapping from an error code to the process exit code; every failure of a command is a `CliError`
// and leaves the process with the code of its error code. `mostSevere` picks, among the failures
// of a command that handles several projects, the one whose exit code the command returns.
import { schemaIssues } from "@askfolio/shared";
import type { z } from "zod";

/** Error code → exit code, the table of docs/07 §1.2. */
export const CLI_EXIT_CODES = Object.freeze({
  internal_error: 1,
  invalid_request: 2,
  invalid_config: 3,
  workspace_not_found: 3,
  source_unreachable: 4,
  ref_not_found: 4,
  secrets_found: 5,
  card_invalid: 6,
  card_missing: 6,
  card_stale: 6,
  verdicts_missing: 6,
  verdicts_invalid: 6,
  project_too_large: 7,
  snapshot_invalid: 8,
  deploy_failed: 9,
  state_unreachable: 9,
  service_unreachable: 9,
  build_stale: 10,
  card_pending: 10,
  version_mismatch: 10,
  target_not_snapshot: 10,
  eval_failed: 11,
  workspace_busy: 12,
} as const);

export type CliErrorCode = keyof typeof CLI_EXIT_CODES;
export type ExitCode = 0 | (typeof CLI_EXIT_CODES)[CliErrorCode];

/**
 * A failure reported to the owner: printed as a message on stderr (human mode) or as
 * `{ "error": { "code", "message" } }` on stdout (`--json`). The exit code follows from the code.
 * A multi-line message holds one problem per line (for example one per `askfolio.yaml` issue).
 */
export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly exitCode: ExitCode;
  /**
   * The command's result document when it still produced one (a `build` in which some projects
   * failed): with `--json`, written with the `error` member added.
   */
  readonly result: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: CliErrorCode,
    message: string,
    options?: { cause?: unknown; result?: Readonly<Record<string, unknown>> },
  ) {
    super(message, options);
    this.name = "CliError";
    this.code = code;
    this.exitCode = CLI_EXIT_CODES[code];
    this.result = options?.result;
  }
}

/** A usage error: unknown command or flag, missing or extra argument (exit 2). */
export function usageError(message: string): CliError {
  return new CliError("invalid_request", message);
}

/** The internal error of a file about to be written that its schema refuses: `what` names it. */
export function invalidToWrite(what: string, error: z.ZodError): CliError {
  return new CliError(
    "internal_error",
    `refusing to write an invalid ${what}: ${schemaIssues(error)
      .map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`)
      .join("; ")}`,
  );
}

export function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError("internal_error", `unexpected error: ${(error as Error)?.message ?? error}`, {
    cause: error,
  });
}

/** The exit priority of failures (docs/07 §2.5: 5, then 7, 6, 4), then the others. */
const EXIT_PRIORITY: readonly number[] = [5, 7, 6, 4, 8, 3, 2, 1];

export function priority(error: CliError): number {
  const index = EXIT_PRIORITY.indexOf(CLI_EXIT_CODES[error.code]);
  return index === -1 ? EXIT_PRIORITY.length : index;
}

/** The failure whose exit code comes first in the build's exit priority (5, 7, 6, 4, 8, …). */
export function mostSevere<T extends { readonly error: CliError }>(failures: readonly T[]): T {
  const first = [...failures].sort((a, b) => priority(a.error) - priority(b.error))[0];
  if (first === undefined) throw new Error("mostSevere: no failure");
  return first;
}
