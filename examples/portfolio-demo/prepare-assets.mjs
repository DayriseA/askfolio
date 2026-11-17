#!/usr/bin/env node
// Copies the local widget build (`packages/widget/dist/askfolio-chat.js` and its source map) into
// `examples/portfolio-demo/assets/`, which is gitignored, so that the dev server of this folder and
// the compose `demo` service serve the same files (S17). It copies the headless client's files too
// (`askfolio-client.js`, `askfolio-markdown.js` and their maps), which `headless/`, the reference
// example of docs/14-headless-client.md, loads; they are absent while only the widget is built
// (`dev`). Run `pnpm --filter @askfolio/widget build` (or its `dev` watch) first.
// Usage: `node prepare-assets.mjs`; exits 1 when the widget build is missing.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../../packages/widget/dist");
export const ASSETS_DIR = join(here, "assets");
export const FILES = [
  "askfolio-chat.js",
  "askfolio-chat.js.map",
  "askfolio-client.js",
  "askfolio-client.js.map",
  "askfolio-markdown.js",
  "askfolio-markdown.js.map",
];

/**
 * Copies each build file that is newer than its copy. Returns `false` when the widget is not
 * built yet.
 */
export function copyAssets() {
  if (!existsSync(join(dist, FILES[0]))) return false;
  mkdirSync(ASSETS_DIR, { recursive: true });
  for (const name of FILES) {
    const source = join(dist, name);
    const target = join(ASSETS_DIR, name);
    if (!existsSync(source)) continue;
    if (existsSync(target) && statSync(target).mtimeMs >= statSync(source).mtimeMs) continue;
    copyFileSync(source, target);
  }
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!copyAssets()) {
    console.error("packages/widget/dist/askfolio-chat.js is missing: build the widget first");
    process.exit(1);
  }
  console.log(`widget copied to ${ASSETS_DIR}`);
}
