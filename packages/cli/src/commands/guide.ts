// `askfolio guide` (docs/07-maintainer-cli.md §2.11): prints the operator guide,
// docs/12-operator-guide.md of the CLI's own version, byte for byte. `pnpm build` copies it into
// the package (`scripts/embed-guide.mjs`, `files`), so it is available without a clone. No
// workspace, no variable, no network, no file written; `--json` has no effect.
import { readFileSync } from "node:fs";
import { CliError } from "../errors.js";
import type { TextSink } from "../output.js";

/** `packages/cli/guide/12-operator-guide.md`, from `src/commands/` and `dist/commands/` alike. */
export const GUIDE_URL = new URL("../../guide/12-operator-guide.md", import.meta.url);

/**
 * The embedded guide, decoded as UTF-8. The guide is UTF-8 text (a test checks that it survives
 * the round trip), so writing the string back gives the file's bytes.
 */
export function readGuide(url: URL = GUIDE_URL): string {
  try {
    return readFileSync(url, "utf8");
  } catch (error) {
    throw new CliError(
      "internal_error",
      `the operator guide is missing from the package (${(error as Error).message}); rebuild the CLI`,
    );
  }
}

type ErrorSink = TextSink & { on(event: "error", listener: (error: unknown) => void): unknown };

/**
 * Writes the guide to stdout as is, without the redaction of human output lines: it is the
 * package's own text. A reader that closes the pipe early (`askfolio guide | head`, `EPIPE`) ends
 * the command quietly.
 */
export function guide(stdout: TextSink, url: URL = GUIDE_URL): void {
  const text = readGuide(url);
  const events = stdout as Partial<ErrorSink>;
  if (typeof events.on === "function") {
    events.on("error", (error) => {
      if ((error as { code?: unknown }).code !== "EPIPE") throw error;
    });
  }
  stdout.write(text);
}
