// Output of a CLI run (docs/07-maintainer-cli.md §1.1). Human lines go to stdout, unless `--json`
// is set: then exactly one JSON document is written to stdout when the run ends, and nothing else.
// Logs (warnings, `--verbose` debug lines, human-mode errors) always go to stderr. Every line is
// passed through `redactCredentials` first, so no URL carrying credentials is ever printed, even
// when it comes from a git error message.

/** Where a run writes: `process.stdout` and `process.stderr`, or buffers in tests. */
export type TextSink = { write(chunk: string): unknown };

const USERINFO_WITH_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]*@/gi;
const HTTP_USERINFO = /\b(https?:\/\/)[^\s/@]+@/gi;

/**
 * Replaces the user information of URLs that carry credentials with `***`: any `user:password@`,
 * and any user information at all on `http(s)` URLs (a token). `ssh://git@host` and
 * `git@host:path` keep their user name, which is not a secret.
 */
export function redactCredentials(text: string): string {
  return text.replace(USERINFO_WITH_PASSWORD, "$1***@").replace(HTTP_USERINFO, "$1***@");
}

export class Output {
  #json: boolean;
  #verbose: boolean;
  readonly #stdout: TextSink;
  readonly #stderr: TextSink;
  #result: unknown = null;

  constructor(options: { json: boolean; verbose: boolean; stdout: TextSink; stderr: TextSink }) {
    this.#json = options.json;
    this.#verbose = options.verbose;
    this.#stdout = options.stdout;
    this.#stderr = options.stderr;
  }

  /** Whether `--json` applies to this run. */
  get json(): boolean {
    return this.#json;
  }

  /**
   * Makes `--json` have no effect for the rest of the run, for a command whose output is already
   * a machine-readable document written straight to stdout (`log export`): no JSON document at
   * the end, and errors on stderr as in human mode.
   */
  ignoreJson(): void {
    this.#json = false;
  }

  get verbose(): boolean {
    return this.#verbose;
  }

  /** Turns debug lines on (`ASKFOLIO_LOG_LEVEL=debug`). */
  enableDebug(): void {
    this.#verbose = true;
  }

  /** A human output line on stdout; suppressed with `--json`. */
  line(text: string): void {
    if (!this.json) this.#stdout.write(`${redactCredentials(text)}\n`);
  }

  /** A warning on stderr, in both modes. */
  warn(text: string): void {
    this.#stderr.write(`warning: ${redactCredentials(text)}\n`);
  }

  /** A progress line on stderr, in both modes, for a long command (`eval`). */
  progress(text: string): void {
    this.#stderr.write(`${redactCredentials(text)}\n`);
  }

  /** A debug line on stderr, with `--verbose` only. */
  debug(text: string): void {
    if (this.#verbose) this.#stderr.write(`debug: ${redactCredentials(text)}\n`);
  }

  /** The JSON document of a successful run, written by `finish`. */
  setResult(value: unknown): void {
    this.#result = value;
  }

  /** Ends a successful run: writes the JSON document in `--json` mode. */
  finish(): void {
    if (this.json) this.#writeJson(this.#result ?? {});
  }

  /**
   * Ends a failed run: the error shape on stdout with `--json` (merged into `result` when the
   * command still produced its document), else the message on stderr.
   */
  fail(code: string, message: string, result?: Readonly<Record<string, unknown>>): void {
    if (this.json) {
      this.#writeJson({ ...(result ?? {}), error: { code, message } });
    } else {
      for (const line of message.split("\n")) {
        this.#stderr.write(`${redactCredentials(line)}\n`);
      }
      this.#stderr.write(`✖ ${code}\n`);
    }
  }

  #writeJson(value: unknown): void {
    this.#stdout.write(`${redactCredentials(JSON.stringify(value, null, 2))}\n`);
  }
}
