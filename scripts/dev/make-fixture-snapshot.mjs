#!/usr/bin/env node
// Writes a valid fixture snapshot (docs/04-snapshot-and-manifest.md §3) directly into <dir>, with
// the layout of ASKFOLIO_SNAPSHOT_DIR (docs/02-architecture.md §5.2), validates it and prints its
// snapshot version (the manifest's builtAt as YYYYMMDDTHHMMSSZ). Lets a developer run the service
// without a build or an LLM. Needs `pnpm build` first: it imports the built @askfolio/shared/node.
//
//   node scripts/dev/make-fixture-snapshot.mjs <dir> [--with-private] [--built-at <ISO time>] [--read-only]
//
// Projects: demo-public (public, a few TypeScript files), demo-private (private, with
// --with-private) and demo-summary (summary-only). <dir> is created when missing and must be
// empty. --read-only then sets files to 0444 and directories, <dir> included, to 0555, as in the
// owner image (`chmod -R u+w <dir>` before deleting it). Exits 1 on a usage error or an invalid
// snapshot, with the reason on stderr.

import { chmod, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fixtureProjects, validateSnapshot, writeFixtureSnapshot } from "@askfolio/shared/node";

const USAGE =
  "usage: node scripts/dev/make-fixture-snapshot.mjs <dir> [--with-private] [--built-at <ISO time>] [--read-only]";

/** Files 0444, directories 0555, children before their directory. */
async function makeReadOnly(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeReadOnly(path);
    else await chmod(path, 0o444);
  }
  await chmod(dir, 0o555);
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        "with-private": { type: "boolean", default: false },
        "built-at": { type: "string" },
        "read-only": { type: "boolean", default: false },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 1;
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 1;
  }
  const [dir] = positionals;

  let version;
  try {
    ({ version } = await writeFixtureSnapshot(dir, {
      projects: fixtureProjects({ withPrivate: values["with-private"] }),
      builtAt: values["built-at"],
    }));
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  if (values["read-only"]) await makeReadOnly(dir);

  const result = await validateSnapshot(dir);
  if (!result.ok) {
    console.error("the fixture snapshot is invalid:");
    for (const v of result.violations) console.error(`  rule ${v.rule}  ${v.path}: ${v.message}`);
    return 1;
  }
  console.log(version);
  return 0;
}

process.exitCode = await main();
