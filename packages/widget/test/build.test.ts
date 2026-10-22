// @vitest-environment node
// Acceptance criteria 9 and 10: the built bundle stays within the 40 KB gzip budget of
// docs/08-widget.md §12 and the size check fails when the limit is lowered; the widget imports
// nothing but the root entry of @askfolio/shared and its markdown parser.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "askfolio-widget-build-"));
const bundle = join(outDir, "askfolio-chat.js");
const checkSize = join(packageDir, "scripts/check-size.mjs");

beforeAll(async () => {
  await build({
    root: packageDir,
    configFile: join(packageDir, "vite.config.ts"),
    logLevel: "silent",
    build: { outDir, emptyOutDir: true, sourcemap: false },
  });
}, 60_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

function runCheck(...args: string[]) {
  return spawnSync(process.execPath, [checkSize, bundle, ...args], { encoding: "utf8" });
}

describe("bundle", () => {
  test("one ES module file", () => {
    expect(readdirSync(outDir)).toEqual(["askfolio-chat.js"]);
    const code = readFileSync(bundle, "utf8");
    expect(code).toContain("customElements");
    expect(code).not.toMatch(/\bimport\s*\(|\brequire\(/);
  });

  test("passes the 40 KB gzip budget", () => {
    const result = runCheck();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const size = Number(/(\d+) bytes gzipped/.exec(result.stdout)?.[1]);
    expect(size).toBeGreaterThan(1000);
    expect(size).toBeLessThanOrEqual(40 * 1024);
  });

  test("fails when the limit is lowered", () => {
    const result = runCheck("--limit", "1000");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/over budget/);
  });

  test("contains no schema library: zod stays out of the browser bundle", () => {
    const code = readFileSync(bundle, "utf8");
    expect(code).not.toMatch(/ZodError|\$ZodType|zod\.dev/);
  });
});

describe("dependencies", () => {
  test("package.json: @askfolio/shared and marked only", () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies).sort()).toEqual(["@askfolio/shared", "marked"]);
    expect(manifest.devDependencies).toBeUndefined();
  });

  test("sources import only the root entry of @askfolio/shared, marked and each other", () => {
    const src = join(packageDir, "src");
    for (const name of readdirSync(src)) {
      const text = readFileSync(join(src, name), "utf8");
      for (const match of text.matchAll(/\bfrom\s+"([^"]+)"/g)) {
        const specifier = match[1] ?? "";
        expect(
          specifier === "@askfolio/shared" || specifier === "marked" || specifier.startsWith("./"),
          `${name}: ${specifier}`,
        ).toBe(true);
      }
    }
  });
});
