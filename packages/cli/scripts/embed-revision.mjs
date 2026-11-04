#!/usr/bin/env node
// Embeds the git revision the CLI is built from (docs/07-maintainer-cli.md §2.6 step 1): writes
// `{ "revision": "<sha>" }` to packages/cli/dist/revision.json, which the package ships (`dist`)
// and `push --target fly` compares with the `org.opencontainers.image.revision` label of the
// generic image. Run by `pnpm build` before `tsc`. Nothing runs git at run time.
//
// The revision is, in this order: the `REVISION` environment variable when set and not empty;
// else `git rev-parse HEAD` of the checkout, with `-dirty` appended when `git status --porcelain`
// lists a change (an image is built with `git rev-parse HEAD`, so a dirty CLI matches no image);
// else `unknown` (no git, a worktree in the development container, or a git work tree whose top
// is not the workspace root, such as a copy of the sources inside another repository), which
// `push` treats as a missing revision.
// Usage: `node scripts/embed-revision.mjs [<file>]` (the tests write `<file>` elsewhere).
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
/** The workspace root, packages/cli/scripts/../../..: it must be the top of the git work tree. */
const WORKSPACE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TARGET =
  process.argv[2] === undefined
    ? fileURLToPath(new URL("../dist/revision.json", import.meta.url))
    : resolve(process.argv[2]);

function git(args) {
  const result = spawnSync("git", args, { cwd: PACKAGE_DIR, encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

/** A path in a comparable form: absolute, real when it exists, case-folded on Windows. */
function comparable(path) {
  let real = resolve(path);
  try {
    real = realpathSync.native(real);
  } catch {
    // Kept as resolved.
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function revision() {
  const fromEnv = process.env.REVISION?.trim();
  if (fromEnv) return fromEnv;
  // The commit of an enclosing repository says nothing about these sources.
  const top = git(["rev-parse", "--show-toplevel"])?.trim();
  if (!top || comparable(top) !== comparable(WORKSPACE_ROOT)) return null;
  const head = git(["rev-parse", "HEAD"])?.trim();
  if (head === undefined || !/^[0-9a-f]{40}$/.test(head)) return null;
  const status = git(["status", "--porcelain"]);
  if (status === null) return null;
  return status.trim() === "" ? head : `${head}-dirty`;
}

const value = revision();
if (value === null) {
  process.stderr.write(
    `embed-revision: REVISION is not set and git is unavailable, or its work tree is not ${WORKSPACE_ROOT}: the CLI revision is unknown, and push --target fly refuses every base image\n`,
  );
} else if (value.endsWith("-dirty")) {
  process.stderr.write(
    `embed-revision: the working tree has uncommitted changes: the CLI revision is ${value}, and push --target fly refuses every base image until they are committed and the CLI rebuilt\n`,
  );
}
mkdirSync(dirname(TARGET), { recursive: true });
// A plain write, as embed-guide.mjs, so either side of the dev container's bind mount may own it.
writeFileSync(TARGET, `${JSON.stringify({ revision: value ?? "unknown" })}\n`);
