#!/usr/bin/env node
// Embeds the guides in the CLI package (docs/07-maintainer-cli.md §2.11): copies
// docs/12-operator-guide.md, docs/13-integration-guide.md and docs/14-headless-client.md of the
// repository, byte for byte, to
// packages/cli/guide/, which the package ships (`files`) and `askfolio guide` prints. Run by
// `pnpm build` before `tsc`, and by the test suite's global setup, so the copies always come from
// the docs of the same checkout. `guide/` is git-ignored: the docs are the only source.
// Usage: `node scripts/embed-guide.mjs`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GUIDES = ["12-operator-guide.md", "13-integration-guide.md", "14-headless-client.md"];
const DOCS = new URL("../../../docs/", import.meta.url);
const TARGET_DIR = new URL("../guide/", import.meta.url);

for (const name of GUIDES) {
  const source = fileURLToPath(new URL(name, DOCS));
  if (!existsSync(source)) {
    process.stderr.write(`embed-guide: ${source} not found; build the CLI from the repository\n`);
    process.exit(1);
  }
}
mkdirSync(fileURLToPath(TARGET_DIR), { recursive: true });
for (const name of GUIDES) {
  // Read and write, not `copyFileSync`: libuv's copyfile `fchmod`s the target, which fails with
  // EPERM in the dev container when the Windows host last wrote the copy (a host-created file on
  // the bind mount is owned by root there). Either side may own the file; a plain write works for
  // both.
  writeFileSync(
    fileURLToPath(new URL(name, TARGET_DIR)),
    readFileSync(fileURLToPath(new URL(name, DOCS))),
  );
}
