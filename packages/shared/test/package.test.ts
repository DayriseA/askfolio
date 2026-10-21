// The root entry runs in the browser and inside Convex: zod is its only runtime dependency, and
// no source file imports a Node built-in or reads process.env.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import * as shared from "../src/index.js";

const srcDir = new URL("../src/", import.meta.url);
const sources = readdirSync(srcDir)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, text: readFileSync(new URL(name, srcDir), "utf8") }));

test("zod is the only runtime dependency", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(Object.keys(manifest.dependencies ?? {})).toEqual(["zod"]);
  expect(manifest.peerDependencies).toBeUndefined();
  expect(manifest.optionalDependencies).toBeUndefined();
});

test("sources import only zod and each other", () => {
  expect(sources.length).toBeGreaterThan(10);
  for (const { name, text } of sources) {
    const specifiers = [
      ...text.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
      ...text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g),
    ].map((match) => match[1]);
    for (const specifier of specifiers) {
      expect(specifier === "zod" || specifier?.startsWith("./"), `${name}: ${specifier}`).toBe(
        true,
      );
    }
  }
});

test("no source reads process.env or another Node global", () => {
  for (const { name, text } of sources) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(/\bprocess\.|\bBuffer\b|\b__dirname\b|\brequire\(/.test(code), name).toBe(false);
  }
});

test("the root entry exports every module", () => {
  for (const name of [
    "parseScope",
    "TierSchema",
    "ErrorCodeSchema",
    "HealthResponseSchema",
    "SseParser",
    "renderReportText",
    "normaliseVisitorText",
    "SUPPORTED_FORMAT_VERSIONS",
    "LIMIT_DEFAULTS",
    "parseServiceConfig",
    "parseCliConfig",
    "convexEnvSchema",
    "parseConvexEnv",
    "AskfolioConfigSchema",
    "LockFileSchema",
    "ResolvedManifestSchema",
    "ProjectMetaSchema",
    "PushDescriptorSchema",
    "snapshotVersionOf",
    "SNAPSHOT_VERSION_PATTERN",
    "PUSH_ID_PATTERN",
  ]) {
    expect(shared, name).toHaveProperty(name);
  }
});

test("the ./node subpath is exported and holds the Node-only helpers", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(manifest.exports["./node"]).toEqual({
    "askfolio-source": "./src/node/index.ts",
    types: "./dist/node/index.d.ts",
    default: "./dist/node/index.js",
  });
  const node = await import("../src/node/index.js");
  for (const name of ["treeHash", "sha256File", "validateSnapshot", "writeFixtureSnapshot"]) {
    expect(node, name).toHaveProperty(name);
  }
  for (const name of ["treeHash", "validateSnapshot", "writeFixtureSnapshot"]) {
    expect(shared, name).not.toHaveProperty(name);
  }
});

/** Every module reachable from `entry` through relative imports, with its import specifiers. */
function importGraph(entry: URL, sourceFiles = false): Map<string, string[]> {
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
      // Sources import `./x.js`, which is `./x.ts` on disk.
      pending.push(new URL(sourceFiles ? specifier.replace(/\.js$/, ".ts") : specifier, url));
    }
  }
  return graph;
}

test("the built root entry imports no node: module (dist/index.js and its imports)", (context) => {
  const entry = new URL("../dist/index.js", import.meta.url);
  if (!existsSync(entry)) {
    console.warn("built root entry check skipped: dist/index.js missing (run pnpm build)");
    context.skip();
  }
  const graph = importGraph(entry);
  expect(graph.size).toBeGreaterThan(10);
  for (const [module, specifiers] of graph) {
    expect(module).not.toMatch(/\/dist\/node\//);
    for (const specifier of specifiers) {
      expect(specifier === "zod" || specifier.startsWith("./"), `${module}: ${specifier}`).toBe(
        true,
      );
    }
  }
});

test("the root entry's sources never reach src/node/", () => {
  const graph = importGraph(new URL("../src/index.ts", import.meta.url), true);
  expect(graph.size).toBeGreaterThan(10);
  for (const [module, specifiers] of graph) {
    expect(module).not.toMatch(/\/src\/node\//);
    for (const specifier of specifiers) {
      expect(specifier === "zod" || specifier.startsWith("./"), `${module}: ${specifier}`).toBe(
        true,
      );
    }
  }
});
