// The built package (`dist/`), for the tests that check what the build emits (task 04
// acceptance criteria 8 and 9). `ensureDistBuilt` runs the package build when `dist/` is missing or
// older than a source, so those tests never depend on a `pnpm build` having run first. Only
// built-package.test.ts calls it: one test file writes `dist/`, so test workers never race.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const packageDir = new URL("../", import.meta.url);
const srcDir = new URL("src/", packageDir);
const distDir = new URL("dist/", packageDir);
const tsc = new URL("../../node_modules/typescript/bin/tsc", packageDir);

/** Every `.ts` file under `src/`, as paths relative to it. */
function sourceFiles(dir = srcDir, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sourceFiles(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`)
      : entry.name.endsWith(".ts")
        ? [`${prefix}${entry.name}`]
        : [],
  );
}

/** Why `dist/` must be rebuilt, or `null` when every source has a newer emitted file. */
export function distStaleReason(): string | null {
  for (const source of sourceFiles()) {
    const emitted = new URL(source.replace(/\.ts$/, ".js"), distDir);
    if (!existsSync(emitted)) return `dist/${source.replace(/\.ts$/, ".js")} missing`;
    if (statSync(emitted).mtimeMs < statSync(new URL(source, srcDir)).mtimeMs) {
      return `dist is older than src/${source}`;
    }
  }
  return null;
}

/** Runs `tsc -p tsconfig.build.json` (the package `build` script) when `dist/` is stale. */
export function ensureDistBuilt(): void {
  const reason = distStaleReason();
  if (reason === null) return;
  console.info(`building @askfolio/shared for the dist tests: ${reason}`);
  execFileSync(process.execPath, [fileURLToPath(tsc), "-p", "tsconfig.build.json"], {
    cwd: fileURLToPath(packageDir),
    stdio: "inherit",
  });
  const after = distStaleReason();
  if (after !== null) throw new Error(`dist still stale after the build: ${after}`);
}

/**
 * Every module reachable from `entry` through relative imports, with its import specifiers.
 * With `sources`, `./x.js` specifiers are read as `./x.ts`, as the sources are on disk.
 */
export function importGraph(entry: URL, sources = false): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const pending = [entry];
  while (pending.length > 0) {
    const url = pending.pop() as URL;
    if (graph.has(url.href)) continue;
    const text = readFileSync(url, "utf8");
    const specifiers = [
      ...text.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
      ...text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g),
    ].map((match) => match[1] ?? "");
    graph.set(url.href, specifiers);
    for (const specifier of specifiers) {
      if (!specifier.startsWith(".")) continue;
      pending.push(new URL(sources ? specifier.replace(/\.js$/, ".ts") : specifier, url));
    }
  }
  return graph;
}
