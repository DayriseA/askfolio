#!/usr/bin/env node
// Deletes packages/cli/dist before a build, so the package (which ships the whole `dist`) never
// keeps the output of a source file that no longer exists. Run by `pnpm build` first, before
// `embed-revision.mjs` writes dist/revision.json. Node only, so it runs the same in the
// development container and on a Windows host.
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

rmSync(fileURLToPath(new URL("../dist", import.meta.url)), {
  recursive: true,
  force: true,
  maxRetries: 3,
});
