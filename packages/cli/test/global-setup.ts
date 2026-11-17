// Runs once before the suite: embeds docs/12-operator-guide.md, docs/13-integration-guide.md and
// docs/14-headless-client.md in the package with the build's own script (scripts/embed-guide.mjs), so the tests of
// `askfolio guide` read the copies the package ships, from the docs of this checkout.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export default function setup(): void {
  const script = fileURLToPath(new URL("../scripts/embed-guide.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`embed-guide failed: ${result.stderr}`);
}
