// The CLI version (`askfolio --version`, `lock.json` `cliVersion`): the `version` of
// packages/cli/package.json, read next to `src/` or `dist/`.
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
