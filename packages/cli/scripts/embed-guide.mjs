#!/usr/bin/env node
// Embeds the operator guide in the CLI package (docs/07-maintainer-cli.md §2.11): copies
// docs/12-operator-guide.md of the repository, byte for byte, to packages/cli/guide/, which the
// package ships (`files`) and `askfolio guide` prints. Run by `pnpm build` before `tsc`, and by
// the test suite's global setup, so the copy always comes from the docs of the same checkout.
// `guide/` is git-ignored: docs/12 is the only source.
// Usage: `node scripts/embed-guide.mjs`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("../../../docs/12-operator-guide.md", import.meta.url));
const TARGET_DIR = fileURLToPath(new URL("../guide/", import.meta.url));
const TARGET = fileURLToPath(new URL("../guide/12-operator-guide.md", import.meta.url));

if (!existsSync(SOURCE)) {
  process.stderr.write(`embed-guide: ${SOURCE} not found; build the CLI from the repository\n`);
  process.exit(1);
}
mkdirSync(TARGET_DIR, { recursive: true });
// Read and write, not `copyFileSync`: libuv's copyfile `fchmod`s the target, which fails with
// EPERM in the dev container when the Windows host last wrote the copy (a host-created file on the
// bind mount is owned by root there). Either side may own the file; a plain write works for both.
writeFileSync(TARGET, readFileSync(SOURCE));
