#!/usr/bin/env node
// Dependency-direction check (AGENTS.md, "Repository layout"): `service`, `cli`, `widget` and
// `state` may depend on `shared`; `shared` depends on none of them; `service` and `cli` may
// depend on `state`, which depends on nothing but `shared`; `service` and `cli` never import
// each other; `widget` imports nothing from `service`, `cli` or `state`. Internal dependencies
// must use the `workspace:` protocol. Run by `pnpm lint`; exits 1 on the first violation set.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");

/** Allowed internal dependencies per package. */
const ALLOWED = {
  "@askfolio/shared": [],
  "@askfolio/service": ["@askfolio/shared", "@askfolio/state"],
  "@askfolio/cli": ["@askfolio/shared", "@askfolio/state"],
  "@askfolio/widget": ["@askfolio/shared"],
  "@askfolio/state": ["@askfolio/shared"],
};

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const IMPORT_PATTERN = /\b(?:from|import)\s*\(?\s*["'](@askfolio\/[a-z-]+)(?:\/[^"']*)?["']/g;

const errors = [];

function walk(dir, visit) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "node_modules" && entry !== "dist") walk(path, visit);
    } else {
      visit(path);
    }
  }
}

for (const dir of readdirSync(packagesDir)) {
  const packageDir = join(packagesDir, dir);
  const manifestPath = join(packageDir, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const allowed = ALLOWED[manifest.name];
  if (allowed === undefined) {
    errors.push(`${relative(root, manifestPath)}: unknown package "${manifest.name}"`);
    continue;
  }

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
      if (!name.startsWith("@askfolio/")) continue;
      if (!allowed.includes(name)) {
        errors.push(
          `${relative(root, manifestPath)}: ${manifest.name} must not depend on ${name} (${field})`,
        );
      } else if (!String(spec).startsWith("workspace:")) {
        errors.push(
          `${relative(root, manifestPath)}: ${name} must use the workspace: protocol, got "${spec}"`,
        );
      }
    }
  }

  const srcDir = join(packageDir, "src");
  let hasSrc = false;
  try {
    hasSrc = statSync(srcDir).isDirectory();
  } catch {
    hasSrc = false;
  }
  if (!hasSrc) continue;
  walk(srcDir, (file) => {
    if (!/\.(?:m|c)?[jt]sx?$/.test(file)) return;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const target = match[1];
      if (target !== manifest.name && !allowed.includes(target)) {
        errors.push(`${relative(root, file)}: ${manifest.name} must not import ${target}`);
      }
    }
  });
}

if (errors.length > 0) {
  console.error("Dependency-direction check failed:");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log("Dependency-direction check passed.");
