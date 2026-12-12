#!/usr/bin/env node
// The three files of `dist/` (docs/08-widget.md section 1; D13, task 44): the widget
// `askfolio-chat.js`, the headless client `askfolio-client.js` and its Markdown renderer
// `askfolio-markdown.js`. Each is built by its own Vite build from `vite.config.ts`, so each is
// one ES module with no import: one multi-entry build would split the code they share into chunks.
// The widget's build is `vite.config.ts` unchanged (and empties the output directory); the other
// two override only the entry, the file name and `emptyOutDir`.
// Usage: `node scripts/build.mjs [--out-dir <dir>] [--silent]` (the tests build into os.tmpdir()).
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const configFile = join(packageDir, "vite.config.ts");

/** The entries built after the widget, each into its own file. */
export const CLIENT_ENTRIES = [
  { entry: "src/client.ts", file: "askfolio-client.js" },
  { entry: "src/markdown-entry.ts", file: "askfolio-markdown.js" },
];

function parseArgs(argv) {
  let outDir = join(packageDir, "dist");
  let silent = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out-dir") {
      const value = argv[i + 1];
      if (!value) throw new Error("--out-dir takes a path");
      outDir = resolve(value);
      i += 1;
    } else if (argv[i] === "--silent") {
      silent = true;
    } else {
      throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return { outDir, silent };
}

try {
  const { outDir, silent } = parseArgs(process.argv.slice(2));
  const common = { root: packageDir, configFile, logLevel: silent ? "silent" : "info" };
  await build({ ...common, build: { outDir } });
  for (const { entry, file } of CLIENT_ENTRIES) {
    await build({
      ...common,
      build: { outDir, emptyOutDir: false, lib: { entry, fileName: () => file } },
    });
  }
} catch (error) {
  console.error(`build: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
