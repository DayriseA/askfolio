// The CLI's configuration module: the only place that reads `process.env` (AGENTS.md rule 11,
// task 07 criterion 9). `processContext` captures the environment once, in `bin.ts`; everything
// else receives it explicitly: `loadCliConfig` validates the `ASKFOLIO_*` variables a command reads
// through `parseCliConfig` of `@askfolio/shared` (S13), and the git layer passes the same
// environment to its child processes so the owner's git configuration applies as is.
import {
  type CliCommand,
  type CliConfig,
  type EnvInput,
  formatConfigError,
  parseCliConfig,
} from "@askfolio/shared";
import { CliError } from "./errors.js";
import type { Output, TextSink } from "./output.js";

/** Everything a run reads from its process: injected, so tests run the CLI in-process. */
export type CliContext = {
  /** The whole environment, as given to child processes. Only `loadCliConfig` interprets it. */
  readonly env: EnvInput;
  readonly cwd: string;
  readonly stdout: TextSink;
  readonly stderr: TextSink;
  /** The clock; UTC times are derived from it. */
  readonly now: () => Date;
};

/** The context of the running process. */
export function processContext(): CliContext {
  return {
    env: process.env,
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
    now: () => new Date(),
  };
}

/**
 * Validates the variables `command` reads. An unknown `ASKFOLIO_*` name (a typo) is a warning on
 * stderr; a name another component reads is a debug line (`--verbose` or `ASKFOLIO_LOG_LEVEL=debug`),
 * since the documented path loads the local stack's `.env` for the CLI too (docs/10 §7). An invalid
 * variable fails with exit 2, one line per variable, naming the variable and its rule but never
 * its value.
 */
export function loadCliConfig<C extends CliCommand>(
  env: EnvInput,
  command: C,
  output: Output,
): CliConfig<C> {
  const result = parseCliConfig(env, command);
  if (result.ok && result.config.logLevel === "debug") output.enableDebug();
  for (const warning of result.warnings) {
    if (warning.code === "other_component_variable") output.debug(warning.message);
    else output.warn(warning.message);
  }
  if (!result.ok) {
    throw new CliError("invalid_request", result.errors.map(formatConfigError).join("\n"));
  }
  return result.config;
}
