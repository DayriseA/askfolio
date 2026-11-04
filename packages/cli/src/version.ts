// The CLI version (`askfolio --version`, `lock.json` `cliVersion`): the `version` of
// packages/cli/package.json, read next to `src/` or `dist/`. The CLI revision (`push --target
// fly`, docs/07-maintainer-cli.md §2.6 step 1): the git commit `pnpm build` recorded in
// `dist/revision.json` (scripts/embed-revision.mjs); nothing runs git at run time.
import { readFileSync } from "node:fs";

let cached: string | undefined;

export function cliVersion(): string {
  if (cached === undefined) {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown };
    if (typeof manifest.version !== "string") throw new Error("package.json has no version");
    cached = manifest.version;
  }
  return cached;
}

/** The revision of a CLI built without git and without `REVISION`: a missing revision. */
export const UNKNOWN_REVISION = "unknown";

/** `dist/revision.json` from `dist/`; from `src/` (the tests) it does not exist. */
export const REVISION_URL = new URL("./revision.json", import.meta.url);

let cachedRevision: string | undefined;

/**
 * The revision recorded at build time, or `unknown` when the file is missing or unreadable (a
 * CLI run from its sources, or built without git and without `REVISION`).
 */
export function readRevision(url: URL): string {
  try {
    const recorded = (JSON.parse(readFileSync(url, "utf8")) as { revision?: unknown }).revision;
    return typeof recorded === "string" && recorded.trim() !== "" ? recorded : UNKNOWN_REVISION;
  } catch {
    return UNKNOWN_REVISION;
  }
}

export function cliRevision(): string {
  cachedRevision ??= readRevision(REVISION_URL);
  return cachedRevision;
}
