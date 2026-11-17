// `askfolio guide`, `askfolio guide integration` and `askfolio guide headless`
// (docs/07-maintainer-cli.md §2.11): print the operator guide, docs/12-operator-guide.md, the
// integration guide, docs/13-integration-guide.md, or the headless client's guide,
// docs/14-headless-client.md, of the CLI's own version, byte for byte. `pnpm build` copies them
// into the package (`scripts/embed-guide.mjs`, `files`), so they are available without a clone. No
// workspace, no variable, no network, no file written; `--json` has no effect.
import { readFileSync } from "node:fs";
import { CliError } from "../errors.js";
import type { TextSink } from "../output.js";

/** `packages/cli/guide/12-operator-guide.md`, from `src/commands/` and `dist/commands/` alike. */
export const GUIDE_URL = new URL("../../guide/12-operator-guide.md", import.meta.url);

/** `packages/cli/guide/13-integration-guide.md`, from `src/commands/` and `dist/commands/` alike. */
export const INTEGRATION_GUIDE_URL = new URL(
  "../../guide/13-integration-guide.md",
  import.meta.url,
);

/** `packages/cli/guide/14-headless-client.md`, from `src/commands/` and `dist/commands/` alike. */
export const HEADLESS_GUIDE_URL = new URL("../../guide/14-headless-client.md", import.meta.url);

/** The argument of `askfolio guide` for the integration guide. */
export const INTEGRATION_TOPIC = "integration";

/** The argument of `askfolio guide` for the headless client's guide. */
export const HEADLESS_TOPIC = "headless";

/**
 * An embedded guide, decoded as UTF-8. A guide is UTF-8 text (a test checks that it survives the
 * round trip), so writing the string back gives the file's bytes.
 */
export function readGuide(url: URL = GUIDE_URL, name = "operator guide"): string {
  try {
    return readFileSync(url, "utf8");
  } catch (error) {
    throw new CliError(
      "internal_error",
      `the ${name} is missing from the package (${(error as Error).message}); rebuild the CLI`,
    );
  }
}

type ErrorSink = TextSink & { on(event: "error", listener: (error: unknown) => void): unknown };

/**
 * Writes a guide to stdout as is, without the redaction of human output lines: it is the package's
 * own text. A reader that closes the pipe early (`askfolio guide | head`, `EPIPE`) ends the command
 * quietly.
 */
export function guide(stdout: TextSink, url: URL = GUIDE_URL, name = "operator guide"): void {
  const text = readGuide(url, name);
  const events = stdout as Partial<ErrorSink>;
  if (typeof events.on === "function") {
    events.on("error", (error) => {
      if ((error as { code?: unknown }).code !== "EPIPE") throw error;
    });
  }
  stdout.write(text);
}
