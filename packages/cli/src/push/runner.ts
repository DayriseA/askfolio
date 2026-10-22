// Child processes of `askfolio push --target fly` (docs/07-maintainer-cli.md §2.6): `docker`, the
// Convex CLI and `fly`. Every step goes through one injectable `CommandRunner`, so tests replace
// the real tools with fakes that record the argument arrays, working directories and
// environments. The default runner spawns without a shell, passes the environment it is given
// as is (the owner's, so `CONVEX_DEPLOY_KEY` reaches the Convex CLI without `askfolio` reading
// it), and either captures the output (`docker image inspect`) or streams it to stderr while
// keeping its last lines for the error message (the deploy commands, which take a while).
import { spawn } from "node:child_process";
import type { EnvInput } from "@askfolio/shared";
import type { TextSink } from "../output.js";

export type RunRequest = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: EnvInput;
  /** Stream the child's stdout and stderr to this sink as they come; otherwise capture them. */
  readonly stream: TextSink | null;
};

export type RunResult = {
  /** The exit code; `null` when the child was killed by a signal. */
  readonly code: number | null;
  /** The captured stdout; empty when streamed. */
  readonly stdout: string;
  /** The captured stderr, or its last lines when streamed. */
  readonly stderr: string;
};

/**
 * Runs one command. Resolves `null` when the command is not found (`ENOENT`), so the caller can
 * name the missing tool; rejects on any other spawn error.
 */
export type CommandRunner = (request: RunRequest) => Promise<RunResult | null>;

/** Characters of streamed stderr kept for the error message. */
const STREAM_TAIL_CHARS = 2000;

export const spawnRunner: CommandRunner = (request) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (request.stream === null) stdout.push(chunk);
      else request.stream.write(chunk.toString("utf8"));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (request.stream === null) {
        stderr += text;
      } else {
        request.stream.write(text);
        stderr = (stderr + text).slice(-STREAM_TAIL_CHARS);
      }
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") resolvePromise(null);
      else reject(error);
    });
    child.on("close", (code) => {
      resolvePromise({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr });
    });
  });

/** The last non-empty line of a command's stderr, for an error message; `""` when none. */
export function lastLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? "";
}
