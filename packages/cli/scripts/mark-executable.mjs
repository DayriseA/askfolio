#!/usr/bin/env node
// Makes dist/bin.js executable once the compiler has written it. `clean-dist.mjs` deletes the
// previous file with its mode and the compiler writes 0644, so without this step a linked
// `askfolio` (the package's `bin`) fails with "Permission denied" on POSIX after a rebuild.
// Run by `pnpm build` last. On Windows the mode has no executable bit and the call changes nothing.
import { chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";

chmodSync(fileURLToPath(new URL("../dist/bin.js", import.meta.url)), 0o755);
