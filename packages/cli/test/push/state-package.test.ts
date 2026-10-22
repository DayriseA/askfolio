// S55, checked offline: the installed `@askfolio/state` package is resolved at run time, holds
// `convex/`, and the Convex CLI of its own dependency runs from that directory with
// `process.execPath` (`--version`: no network, no deploy key). The real deploy is task 25.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { resolveStatePackage } from "../../src/push/target-fly.js";
import { testEnv } from "../helpers.js";

test("resolves the installed @askfolio/state package and runs its Convex CLI from it", async () => {
  const statePackage = resolveStatePackage();
  const manifest = createRequire(import.meta.url).resolve("@askfolio/state/package.json");
  expect(statePackage.dir).toBe(dirname(manifest));
  expect(existsSync(join(statePackage.dir, "convex", "schema.ts"))).toBe(true);
  expect(readdirSync(join(statePackage.dir, "convex", "_generated")).length).toBeGreaterThan(0);

  const stateManifest = JSON.parse(readFileSync(manifest, "utf8")) as {
    dependencies: Record<string, string>;
    files: string[];
  };
  // The published package carries the functions and the rules they import (S55).
  expect(stateManifest.files).toEqual(expect.arrayContaining(["convex", "src"]));
  const result = spawnSync(process.execPath, [statePackage.convexBin, "--version"], {
    cwd: statePackage.dir,
    encoding: "utf8",
    env: await testEnv(),
    timeout: 60_000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe(stateManifest.dependencies.convex);
});
