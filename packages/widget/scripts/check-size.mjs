#!/usr/bin/env node
// Size budget of the widget (docs/08-widget.md section 12): `dist/askfolio-chat.js` must stay at or
// under 40 KB gzipped, markdown parser included. Run by `pnpm build` after `vite build`; exits 1
// above the budget. Usage: `node scripts/check-size.mjs [file] [--limit <bytes>]` (the test suite
// lowers the limit to check that the build fails).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** 40 KB, the budget of docs/08-widget.md section 12. */
export const GZIP_BUDGET_BYTES = 40 * 1024;

const DEFAULT_FILE = fileURLToPath(new URL("../dist/askfolio-chat.js", import.meta.url));

/** Gzipped size of `file`, at the default level of the `gzip` command. */
export function gzipSize(file) {
  return gzipSync(readFileSync(file), { level: 6 }).length;
}

function parseArgs(argv) {
  let file = DEFAULT_FILE;
  let limit = GZIP_BUDGET_BYTES;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--limit") {
      limit = Number(argv[i + 1]);
      i += 1;
    } else {
      file = argv[i];
    }
  }
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("--limit takes a positive integer");
  return { file, limit };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { file, limit } = parseArgs(process.argv.slice(2));
  const size = gzipSize(file);
  const summary = `askfolio-chat.js: ${size} bytes gzipped, budget ${limit} bytes`;
  if (size > limit) {
    console.error(`${summary}: over budget by ${size - limit} bytes`);
    process.exit(1);
  }
  console.log(summary);
}
