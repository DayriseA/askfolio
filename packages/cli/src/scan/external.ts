// What gitleaks and trufflehog share (docs/04 §5.2, docs/07 §1.3): the subprocess runner, the
// mapping of reported paths back to the scanned set, and scanner errors. Scanners are spawned with
// an argument array, never through a shell, from a private temporary directory (Windows also looks
// for an executable in the working directory). Their output is never printed: trufflehog writes
// raw secrets to stdout, which stays in memory until parsed and is then dropped.
import { spawn } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { EnvInput } from "@askfolio/shared";
import { CliError } from "../errors.js";

export type ScannerName = "gitleaks" | "trufflehog";

/** The exit code and standard output of a scanner run. Standard error is not kept. */
export type ScannerRun = { readonly code: number; readonly stdout: string };

/**
 * Runs `command` (resolved through `PATH`) with `args`; `null` when no such executable exists.
 * Injected in tests.
 */
export type ScannerRunner = (
  command: ScannerName,
  args: readonly string[],
  options: { readonly env: EnvInput; readonly cwd: string },
) => Promise<ScannerRun | null>;

/** A raw finding of any scanner, before the allowlist: `rule` is `<scanner>:<id>`. */
export type RawFinding = {
  readonly path: string;
  readonly line: number;
  readonly rule: string;
  readonly fingerprint: string;
  readonly preview: string;
};

/** The default runner: `spawn` without a shell; `ENOENT` means the scanner is not installed. */
export const spawnScanner: ScannerRunner = (command, args, options) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") resolvePromise(null);
      else reject(error);
    });
    child.on("close", (code, signal) => {
      resolvePromise({
        code: code ?? (signal === null ? 1 : -1),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });

/**
 * A scanner that failed, ran but could not be trusted, or is `required` and missing. The scan
 * cannot pass, so it fails like a finding (`secrets_found`, exit 5, S67).
 */
export function scannerError(name: ScannerName, target: string, detail: string): CliError {
  return new CliError(
    "secrets_found",
    `secret scan of ${target} failed: ${name} ${detail}; the scan cannot pass without it`,
  );
}

/** A scanner's view of the scanned set: where it ran and how its paths map back. */
export type ScanView = {
  /** The directory given to the scanner. */
  readonly dir: string;
  /** `realpath` of `dir`, when it differs (`/tmp` → `/private/tmp`). */
  readonly realDir: string;
  /** POSIX path inside `dir` → the path reported in findings; identity when absent. */
  readonly paths?: ReadonlyMap<string, string>;
};

/**
 * The finding path of a path a scanner reported, absolute or relative to `view.dir`; `null` when
 * it lies outside the scanned directory.
 */
export function mapReportedPath(view: ScanView, reported: string): string | null {
  for (const base of new Set([view.dir, view.realDir])) {
    const inside = relative(base, resolve(base, reported));
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      continue;
    }
    const posixPath = inside.split(sep).join("/");
    if (view.paths === undefined) return posixPath;
    const mapped = view.paths.get(posixPath);
    if (mapped !== undefined) return mapped;
  }
  return null;
}
