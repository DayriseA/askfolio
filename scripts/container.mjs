#!/usr/bin/env node
// Runs a command in the Linux development container (deploy/dev, task 02a): the environment in
// which every development command of this repository runs (AGENTS.md, "Development environment").
// Works from Git Bash, PowerShell and cmd on Windows and from any shell on Linux and macOS; needs
// only Node and Docker with compose on the host. Builds the image when it is missing, never needs
// a TTY, and exits with the exit code of the command.
//
//   node scripts/container.mjs <command> [args...]    run one command, e.g. `pnpm test`
//   node scripts/container.mjs -c '<bash script>'      run a bash script given as one argument
//   node scripts/container.mjs < script.sh             run a bash script read from stdin
//   node scripts/container.mjs shell                   interactive bash (needs a terminal)
//   node scripts/container.mjs build                   rebuild the image
//   node scripts/container.mjs reset                   remove the container volumes (node_modules, store)
//
// Options before the command: `--ports` publishes 8787 (service) and 5173 (demo) on the host;
// `--build` rebuilds the image first. Inside the container the script runs the command directly,
// so the same invocation works in both places. Git Bash rewrites arguments that start with `/`
// (`/tmp` becomes `C:/.../Temp`) before Node sees them: there, prefer `-c '...'` or stdin, or set
// MSYS_NO_PATHCONV=1.
//
// Every workspace project of pnpm-workspace.yaml needs its own node_modules volume in
// deploy/dev/compose.yml; the script refuses to run when one is missing, so Linux node_modules
// never land in the host's tree. The compose project name is derived from the repository path:
// each clone or worktree gets its own volumes. In a git worktree, git commands that read the
// repository fail inside the container (its .git file holds a host path): run git on the host.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const composeFile = join(root, "deploy", "dev", "compose.yml");
const dockerfile = join(root, "deploy", "dev", "Dockerfile");
const SERVICE = "dev";

function fail(message, code = 2) {
  process.stderr.write(`container: ${message}\n`);
  process.exit(code);
}

/** Exit code of a finished child, following the shell convention 128 + n for a signal. */
function exitCodeOf(result) {
  if (result.error) {
    if (result.error.code === "ENOENT") fail(`command not found: ${result.error.path}`, 127);
    fail(result.error.message, 1);
  }
  if (result.signal) {
    const signals = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
    return 128 + (signals[result.signal] ?? 0);
  }
  return result.status ?? 1;
}

/** Splits the leading options from the command. */
function parseArgs(argv) {
  const options = { ports: false, build: false };
  let i = 0;
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      i++;
      break;
    }
    if (arg === "--ports") options.ports = true;
    else if (arg === "--build") options.build = true;
    else if (arg === "-h" || arg === "--help") options.help = true;
    else break;
  }
  return { options, command: argv.slice(i) };
}

/** Translates the user command into the argv run in the container, or a special action. */
function resolveCommand(command, stdinIsTty) {
  if (command.length === 0) {
    return stdinIsTty ? { argv: ["bash"], interactive: true } : { argv: ["bash", "-s"] };
  }
  const [first, ...rest] = command;
  if (first === "-c") {
    if (rest.length === 0) fail("-c needs a bash script argument");
    return { argv: ["bash", "-c", ...rest] };
  }
  if (first === "shell" && rest.length === 0) return { argv: ["bash"], interactive: true };
  if ((first === "build" || first === "reset") && rest.length === 0) return { action: first };
  return { argv: command };
}

/** Workspace project directories (relative, with /) from the globs of pnpm-workspace.yaml. */
function workspaceProjects() {
  const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const globs = [...yaml.matchAll(/^\s+-\s+["']?([^"'\s#]+)["']?\s*$/gm)].map((m) => m[1]);
  const projects = [];
  for (const glob of globs) {
    if (glob.startsWith("!")) continue;
    if (/[*?[{]/.test(glob.replace(/\/\*$/, ""))) {
      fail(`pnpm-workspace.yaml pattern '${glob}' is not supported: use 'dir' or 'dir/*'`);
    }
    const dirs = glob.endsWith("/*")
      ? readdirSync(join(root, glob.slice(0, -2))).map((name) => `${glob.slice(0, -2)}/${name}`)
      : [glob];
    for (const dir of dirs) {
      const path = join(root, dir);
      if (existsSync(join(path, "package.json")) && statSync(path).isDirectory())
        projects.push(dir);
    }
  }
  return projects;
}

/**
 * Refuses to run when a workspace project has no node_modules volume in compose.yml or no
 * mount point in the Dockerfile: its Linux node_modules would otherwise land in the host's tree.
 */
function checkVolumes() {
  const composeLines = readFileSync(composeFile, "utf8")
    .split("\n")
    .map((line) => line.trim());
  const dockerfileText = readFileSync(dockerfile, "utf8");
  const missing = ["", ...workspaceProjects()]
    .map((dir) => (dir ? `/workspace/${dir}/node_modules` : "/workspace/node_modules"))
    .filter(
      (target) =>
        !composeLines.some((line) => line.startsWith("- ") && line.endsWith(`:${target}`)) ||
        !new RegExp(`\\s${target}\\s`).test(dockerfileText),
    );
  if (missing.length > 0) {
    fail(
      `no node_modules volume for ${missing.join(", ")}: adding a workspace project means adding` +
        " its named volume in deploy/dev/compose.yml and its mount point in deploy/dev/Dockerfile",
    );
  }
}

function pnpmVersion() {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const match = /^pnpm@(\d+\.\d+\.\d+)/.exec(manifest.packageManager ?? "");
  if (!match) fail("root package.json has no exact pnpm version in packageManager");
  return match[1];
}

function composeEnv() {
  const version = pnpmVersion();
  const tag = createHash("sha256")
    .update(readFileSync(dockerfile))
    .update(`\0pnpm@${version}`)
    .digest("hex")
    .slice(0, 12);
  // One compose project, so one set of volumes, per repository path (clone or worktree).
  const pathHash = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 8);
  return {
    ...process.env,
    COMPOSE_PROJECT_NAME: `askfolio-dev-${pathHash}`,
    BACKLOG_DEV_PNPM_VERSION: version,
    BACKLOG_DEV_IMAGE_TAG: tag,
  };
}

/** Runs docker; build output goes to stderr so that stdout carries only the command's output. */
function docker(args, env, { quiet = false, toStderr = false } = {}) {
  const stdio = quiet ? "ignore" : toStderr ? ["ignore", 2, 2] : "inherit";
  const result = spawnSync("docker", args, { env, stdio });
  if (result.error?.code === "ENOENT")
    fail("docker not found on PATH (Docker Desktop running?)", 127);
  return exitCodeOf(result);
}

function main() {
  const { options, command } = parseArgs(process.argv.slice(2));
  if (options.help) {
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const header = source.split("\n\n")[0].split("\n").slice(1);
    process.stdout.write(`${header.map((line) => line.replace(/^\/\/ ?/, "")).join("\n")}\n`);
    return 0;
  }
  const stdinIsTty = Boolean(process.stdin.isTTY);
  const resolved = resolveCommand(command, stdinIsTty);

  // Already in the container: run the command here.
  if (process.env.BACKLOG_DEV_CONTAINER === "1") {
    if (resolved.action) fail(`'${resolved.action}' must run on the host`);
    const [file, ...args] = resolved.argv;
    return exitCodeOf(spawnSync(file, args, { stdio: "inherit" }));
  }

  if (process.env.MSYSTEM && resolved.argv?.some((arg) => /^[A-Za-z]:\//.test(arg))) {
    process.stderr.write(
      "container: warning: an argument looks like a Windows path made by Git Bash path conversion;" +
        " use -c '...' or MSYS_NO_PATHCONV=1\n",
    );
  }

  checkVolumes();
  if (statSync(join(root, ".git"), { throwIfNoEntry: false })?.isFile()) {
    process.stderr.write(
      "container: warning: git worktree: git commands on the repository fail in the container;" +
        " run them on the host\n",
    );
  }
  const env = composeEnv();
  const compose = ["compose", "-f", composeFile];

  if (resolved.action === "reset") {
    return docker([...compose, "down", "--volumes", "--remove-orphans"], env);
  }
  const image = `askfolio-dev:${env.BACKLOG_DEV_IMAGE_TAG}`;
  const missing = docker(["image", "inspect", image], env, { quiet: true }) !== 0;
  if (resolved.action === "build" || options.build || missing) {
    process.stderr.write(`container: building ${image}\n`);
    const code = docker([...compose, "build", SERVICE], env, { toStderr: true });
    if (code !== 0) return code;
    if (resolved.action === "build") return 0;
  }

  const tty = stdinIsTty && Boolean(process.stdout.isTTY);
  if (resolved.interactive && !tty) {
    fail("an interactive shell needs a terminal (from mintty, prefix with `winpty`)");
  }
  // `--progress quiet` drops compose's "Container ... Created" lines; the command's output is kept.
  const run = ["compose", "--progress", "quiet", "-f", composeFile, "run", "--rm"];
  if (!tty) run.push("-T");
  if (options.ports) run.push("--service-ports");
  return docker([...run, SERVICE, ...resolved.argv], env);
}

process.exit(main());
