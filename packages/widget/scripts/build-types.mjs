#!/usr/bin/env node
// The type declarations of the headless client (D22, task 44): `tsc` emits the declarations of
// `src/client.ts` and `src/markdown-entry.ts` (tsconfig.types.json) into a directory under
// os.tmpdir(), and they are copied to `dist/askfolio-client.d.ts` and `dist/askfolio-markdown.d.ts`.
// An integrator copies one declaration file next to one script, so each must be self-contained:
// this script fails when either contains an `import`, an `export … from` or a reference directive.
// That holds because every public type is declared in the entry file and every public member is
// typed explicitly; a public member typed with another module's type would make `tsc` emit an
// import, which this check reports.
// Usage: `node scripts/build-types.mjs [--out-dir <dir>]` (the tests write into os.tmpdir()).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Each emitted declaration (relative to the repository root) and the file it ships as. */
export const DECLARATIONS = [
  { emitted: "packages/widget/src/client.d.ts", file: "askfolio-client.d.ts" },
  { emitted: "packages/widget/src/markdown-entry.d.ts", file: "askfolio-markdown.d.ts" },
];

/** The lines of `text` that make a declaration file depend on another file. */
export function dependencyLines(text) {
  return text
    .split("\n")
    .filter(
      (line) =>
        /^\s*import\b/.test(line) ||
        /\bimport\s*\(/.test(line) ||
        /^\s*export\b[^;]*\bfrom\s*["']/.test(line) ||
        /^\s*\/\/\/\s*<reference\b/.test(line),
    );
}

function parseArgs(argv) {
  let outDir = join(packageDir, "dist");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out-dir" && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    } else {
      throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return { outDir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const emitDir = mkdtempSync(join(tmpdir(), "askfolio-types-"));
  try {
    const { outDir } = parseArgs(process.argv.slice(2));
    const require = createRequire(import.meta.url);
    const tsc = join(dirname(require.resolve("typescript/package.json")), "bin/tsc");
    const result = spawnSync(
      process.execPath,
      [tsc, "-p", join(packageDir, "tsconfig.types.json"), "--outDir", emitDir],
      { stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("tsc failed to emit the declarations");
    mkdirSync(outDir, { recursive: true });
    const failures = [];
    for (const { emitted, file } of DECLARATIONS) {
      const source = join(emitDir, emitted);
      if (!existsSync(source)) throw new Error(`tsc emitted no ${emitted}`);
      const lines = dependencyLines(readFileSync(source, "utf8"));
      if (lines.length > 0)
        failures.push(`${file} is not self-contained:\n  ${lines.join("\n  ")}`);
      copyFileSync(source, join(outDir, file));
    }
    if (failures.length > 0) {
      throw new Error(
        `${failures.join("\n")}\nDeclare every public type in the entry file and type every public member explicitly.`,
      );
    }
    for (const { file } of DECLARATIONS) console.log(`${file}: written, self-contained`);
  } catch (error) {
    console.error(`build-types: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  } finally {
    rmSync(emitDir, { recursive: true, force: true });
  }
}
