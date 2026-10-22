// Programmatic entry of @askfolio/cli: the dispatcher and the error table, for tests and tools.
export const PACKAGE_NAME = "@askfolio/cli";

export { CLI_EXIT_CODES, CliError, type CliErrorCode } from "./errors.js";
export { run } from "./main.js";
