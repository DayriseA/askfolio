// The root entry runs in the browser and inside Convex: zod is its only runtime dependency, and
// no source file imports a Node built-in or reads process.env.
import { readdirSync, readFileSync } from "node:fs";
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
  ]) {
    expect(shared, name).toHaveProperty(name);
  }
});
