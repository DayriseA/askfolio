#!/usr/bin/env node
// Readiness check of a reference deployment of Askfolio to Fly.io and Convex, operated from a
// checkout of this repository (deploy/OWNER-ENVIRONMENT.md). Optional: it checks this reference
// setup (the documented workspace layout, Fly.io, Convex), not every configuration the CLI accepts.
//
// Zero dependencies, Node 26, global fetch. Runs on the host, not in the development container (it
// needs docker, flyctl and the owner workspace). Reads `.env` and `.env.owner` at the repository
// root (resolved from this file, not from the current directory). Prints one PASS/FAIL/SKIP line
// per check, never a secret value (at most its first 4 characters, then "…") and never what
// identifies the deployment (the Fly app and its public URL, the Convex URLs and deployment names,
// the allowed origins, the workspace and its sources: a label stands for each), and exits 1 when a
// check fails. It never creates, changes or deploys anything.
//
// Usage: node scripts/readiness-check.mjs [group ...]
// Default groups, run with no argument: tools, env, workspace, fly, convex, turnstile, hygiene.
// They make no paid call: fly runs read-only flyctl commands, convex read-only GET calls to the
// Convex deployment API, turnstile one Siteverify call with Cloudflare's test secret.
// Opt-in groups, run only when named:
//   openai-compatible  one call of a few tokens to the OpenAI-compatible endpoint, for a deployment
//                      that lists it (the default); a fraction of a cent.
//   anthropic          one call of a few tokens to Anthropic's Messages API (D3), for a deployment
//                      that lists `anthropic` in ASKFOLIO_LLM_PROVIDERS; a fraction of a cent.
//   judge              one call to the Decisions API, for a snapshot with a `private` project;
//                      a fraction of a cent.
//   eval               the values `.env` needs for an `askfolio eval` run (docs/07 section 3.9).
//   prod               the production Turnstile keys and allowed origins.
// Example: `node scripts/readiness-check.mjs fly convex prod`.

import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The root whose `.env`, `.env.owner` and git state are checked: the repository, or the directory
// a test passes to `runChecks`.
let ROOT = REPO_ROOT;
const IS_WINDOWS = process.platform === "win32";

const REQUIRED_NODE_MAJOR = 26; // D2
const MIN_GIT = [2, 30]; // docs/07 section 1.3
const RECOMMENDED_GIT = [2, 40];
const LLM_TIMEOUT_MS = 45_000; // this probe's own bound: a few tokens, far below a real model step
const JUDGE_TIMEOUT_MS = 20_000;
const SITEVERIFY_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 60_000;

// docs/10 section 1 and 2.3 defaults.
const DEFAULT_LLM_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_LLM_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1"; // docs/10 section 2.2
const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";
const DEFAULT_OPENROUTER_PROVIDER_OPTIONS = {
  provider: { data_collection: "deny", zdr: true, require_parameters: true },
};
const DEFAULT_JUDGE_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_JUDGE_MODEL = "gpt-6-luna";

// docs/03 section 4.3 and docs/06 section 4.3.
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TEST_SITE_KEY = "1x00000000000000000000AA";
const TEST_SECRET = "1x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const TURNSTILE_TEST_KEY = /^[123]x0+[A-Z]{2}$/; // every documented always-pass/fail test key

// docs/10 section 7: numbers as the service's configuration accepts them (packages/shared/src/
// env-rules.ts, upper bound Number.MAX_SAFE_INTEGER), and the reservation of one turn
// (TURN_RESERVATION_USD of packages/shared/src/limits.ts), which a daily budget must exceed in the
// service's own comparison (spendReaches of packages/shared/src/money.ts), or every session is
// refused.
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER = /^[+-]?\d+$/;
const TURN_RESERVATION_USD = 0.05;
const MICRO_USD_PER_USD = 1_000_000;
const MICRO_USD_TOLERANCE = 0.001;
const MAX_CONSERVATIVE_USD = 100_000;

/** The value of a decimal variable as the service parses it, or null when it would refuse it. */
function serviceDecimal(raw, min) {
  if (raw === null || !DECIMAL.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= Number.MAX_SAFE_INTEGER ? value : null;
}

/** Whether a day with nothing spent refuses a lone turn under `budgetUsd`, as the service decides. */
function refusesFirstTurn(budgetUsd) {
  if (TURN_RESERVATION_USD >= budgetUsd) return true;
  if (budgetUsd > MAX_CONSERVATIVE_USD) return false;
  const reserved = Math.ceil(TURN_RESERVATION_USD * MICRO_USD_PER_USD - MICRO_USD_TOLERANCE);
  const ceiling = Math.floor(budgetUsd * MICRO_USD_PER_USD + MICRO_USD_TOLERANCE);
  return reserved >= ceiling;
}

// docs/10 section 2.6.
const JOB_OFFER_MIN_CHARS = 200;
const JOB_OFFER_MAX_CHARS = 30_000;
const PDF_MAX_BYTES = 5 * 1024 * 1024;
const PDF_MAX_PAGES = 20;

// D15: the primary region of fly.toml (OWNER_FLY_REGION), and the prioritized region expression of
// the machine placement runbook (docs/07 section 3.10), which starts with it.
const FLY_REGION_ALIASES = new Set(["apac", "eu", "na", "sa", "us"]);

// D15, docs/05 section 8.3, docs/10 section 4. Read-only Convex deployment API
// (https://docs.convex.dev/deployment-platform-api, Beta, checked 2026-10-21): GET
// <deployment URL>/api/v1/deployment_info and /api/v1/list_environment_variables with the header
// `Authorization: Convex <deploy key>`. Neither deploys nor changes anything.
const CONVEX_TIMEOUT_MS = 10_000;
const STATE_SECRET_MIN_CHARS = 32; // docs/10 sections 2.7 and 4
const LOG_RETENTION_RANGE = [1, 365]; // docs/10 section 4, ASKFOLIO_LOG_RETENTION_DAYS
// docs/10 owns every ASKFOLIO_* name. An undocumented name in .env or .env.owner is only a
// startup warning for the service, so a misspelled limit would silently keep its default: the
// env group fails on it instead.
const CONFIG_REFERENCE = join("docs", "10-configuration-reference.md");

function documentedVariables() {
  const text = readFileSync(join(ROOT, CONFIG_REFERENCE), "utf8");
  const names = text.match(/ASKFOLIO_[A-Z0-9_]*[A-Z0-9]/g) ?? [];
  return new Set(names);
}

// No argument runs the default groups, which make no paid call. The groups that call a paid API,
// and `eval` and `prod`, run only when named.
export const DEFAULT_GROUPS = Object.freeze([
  "tools",
  "env",
  "workspace",
  "fly",
  "convex",
  "turnstile",
  "hygiene",
]);
export const PAID_GROUPS = Object.freeze(["openai-compatible", "anthropic", "judge"]);
export const OPT_IN_GROUPS = Object.freeze([...PAID_GROUPS, "eval", "prod"]);
const GROUPS = [...DEFAULT_GROUPS, ...OPT_IN_GROUPS];

/** The groups a run selects: `{ groups }` in their order, or `{ error }` for an unknown name. */
export function selectGroups(requested) {
  const unknown = requested.filter((group) => !GROUPS.includes(group));
  if (unknown.length > 0) {
    return {
      error: `Unknown group(s): ${unknown.join(", ")}. Default groups: ${DEFAULT_GROUPS.join(", ")}; opt-in groups: ${OPT_IN_GROUPS.join(", ")}.`,
    };
  }
  const selected = new Set(requested.length > 0 ? requested : DEFAULT_GROUPS);
  return { groups: GROUPS.filter((group) => selected.has(group)) };
}

// ---------------------------------------------------------------------------------------------
// Output

let counts = { PASS: 0, FAIL: 0, SKIP: 0 };
let secrets = new Set();
let write = (line) => console.log(line);

function mask(value) {
  if (typeof value !== "string" || value.length === 0) return "(empty)";
  return value.length >= 12 ? `${value.slice(0, 4)}…` : "…";
}

// What must never be printed, with its label: owner content (workspace paths, project sources)
// and what identifies the deployment (hideDeployment). The output of this script ends up in notes
// and conversations.
let privateStrings = new Map();
const MAX_REASON_CHARS = 400;

function hidePrivate(value, label) {
  if (typeof value !== "string" || value.length < 3) return;
  // git and Node print Windows paths with either separator.
  for (const variant of new Set([value, value.replace(/\\/g, "/"), value.replace(/\//g, "\\")])) {
    privateStrings.set(variant, label);
  }
}

/** Redacts the full text. Callers truncate only after this (see report). */
function redact(text) {
  let out = String(text);
  // Longest first, so a path is replaced before a shorter prefix of it.
  const entries = [...privateStrings].sort((a, b) => b[0].length - a[0].length);
  for (const [value, label] of entries) out = out.split(value).join(label);
  for (const secret of secrets) out = out.split(secret).join(mask(secret));
  return out;
}

function oneLine(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text, max = MAX_REASON_CHARS) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function report(status, name, reason) {
  counts[status] += 1;
  write(`${status.padEnd(4)}  ${name.padEnd(28)} ${truncate(oneLine(redact(reason)))}`);
}

const pass = (name, reason) => report("PASS", name, reason);
const fail = (name, reason) => report("FAIL", name, reason);
const skip = (name, reason) => report("SKIP", name, reason);

// ---------------------------------------------------------------------------------------------
// External commands, without a POSIX shell. On Windows, `.cmd`/`.bat` shims (pnpm installed with
// npm) cannot be spawned directly, so they go through cmd.exe with vetted constant arguments.

function findExecutable(name) {
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathValue.split(delimiter).filter(Boolean);
  const exts = IS_WINDOWS
    ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  for (const rawDir of dirs) {
    const dir = rawDir.replace(/^"(.*)"$/, "$1");
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!IS_WINDOWS) accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // not here, keep looking
      }
    }
  }
  return null;
}

function run(command, args, { timeoutMs = COMMAND_TIMEOUT_MS, cwd = ROOT } = {}) {
  const executable = findExecutable(command);
  if (!executable) {
    return {
      ok: false,
      notFound: true,
      code: null,
      stdout: "",
      stderr: "",
      reason: `"${command}" not found on PATH`,
    };
  }
  let file = executable;
  let argv = args;
  const options = {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  };
  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(executable)) {
    if (!args.every((arg) => /^[\w.:=/@+-]+$/.test(arg))) {
      return {
        ok: false,
        code: null,
        stdout: "",
        stderr: "",
        reason: "unsafe argument for a .cmd shim",
      };
    }
    file = process.env.ComSpec || "cmd.exe";
    argv = ["/d", "/s", "/c", `""${executable}" ${args.join(" ")}"`];
    options.windowsVerbatimArguments = true;
  }
  const result = spawnSync(file, argv, options);
  if (result.error) {
    const reason =
      result.error.code === "ETIMEDOUT"
        ? `timed out after ${timeoutMs / 1000} s`
        : `could not run ${command}: ${result.error.message}`;
    return {
      ok: false,
      code: null,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      reason,
    };
  }
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  return {
    ok: result.status === 0,
    code: result.status,
    stdout,
    stderr,
    reason: result.status === 0 ? "" : `exit ${result.status}: ${oneLine(stderr || stdout)}`,
  };
}

function parseVersion(text) {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

function versionAtLeast(version, minimum) {
  for (let i = 0; i < minimum.length; i += 1) {
    if ((version[i] ?? 0) !== minimum[i]) return (version[i] ?? 0) > minimum[i];
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Network

async function postJson(url, { headers = {}, body, timeoutMs, form = false }) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
      },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: true, status: response.status, json, text };
  } catch (error) {
    const reason =
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? `timeout after ${timeoutMs / 1000} s`
        : `network error: ${networkCause(error)}`;
    return { ok: false, reason };
  }
}

async function getJson(url, { headers = {}, timeoutMs }) {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: true, status: response.status, json, text };
  } catch (error) {
    const reason =
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? `timeout after ${timeoutMs / 1000} s`
        : `network error: ${networkCause(error)}`;
    return { ok: false, reason };
  }
}

function networkCause(error) {
  const cause = error?.cause;
  return (
    cause?.code ?? cause?.errors?.[0]?.code ?? cause?.message ?? error?.message ?? String(error)
  );
}

function apiError(result) {
  const message = result.json?.error?.message ?? result.json?.message ?? result.text ?? "";
  return `HTTP ${result.status}: ${oneLine(message) || "(empty body)"}`;
}

function trimSlash(url) {
  return url.replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------------------------
// .env parsing. The files are also sourced by bash (`set -a; . ./.env; set +a`) and read by
// docker compose, so values that bash would alter must be quoted; such lines are reported.

function loadEnvFile(fileName) {
  const path = join(ROOT, fileName);
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return {
      fileName,
      exists: false,
      error: error.code ?? error.message,
      vars: new Map(),
      problems: [],
    };
  }
  const vars = new Map();
  const problems = [];
  if (raw.charCodeAt(0) === 0xfeff) {
    problems.push("starts with a UTF-8 BOM (save as UTF-8 without BOM)");
    raw = raw.slice(1);
  }
  if (raw.includes("\r"))
    problems.push("has CRLF line endings (save with LF: bash would keep a \\r in values)");
  const lines = raw.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    const line = rawLine.replace(/\r$/, "");
    if (/^\s*(#|$)/.test(line)) return;
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      problems.push(`line ${lineNo}: not KEY=VALUE`);
      return;
    }
    const [, key, rest] = match;
    let value;
    if (rest.startsWith("'")) {
      const end = rest.indexOf("'", 1);
      if (end === -1) {
        problems.push(`line ${lineNo} (${key}): unterminated single quote`);
        return;
      }
      value = rest.slice(1, end);
      if (!/^\s*(#.*)?$/.test(rest.slice(end + 1)))
        problems.push(`line ${lineNo} (${key}): text after the closing quote`);
    } else if (rest.startsWith('"')) {
      let end = 1;
      let out = "";
      while (end < rest.length && rest[end] !== '"') {
        if (rest[end] === "\\" && end + 1 < rest.length) {
          out += rest[end + 1];
          end += 2;
        } else {
          if (rest[end] === "$" || rest[end] === "`") {
            problems.push(
              `line ${lineNo} (${key}): "$" or backtick inside double quotes; use single quotes`,
            );
          }
          out += rest[end];
          end += 1;
        }
      }
      if (end >= rest.length) {
        problems.push(`line ${lineNo} (${key}): unterminated double quote`);
        return;
      }
      value = out;
      if (!/^\s*(#.*)?$/.test(rest.slice(end + 1)))
        problems.push(`line ${lineNo} (${key}): text after the closing quote`);
    } else {
      value = rest.replace(/\s+#.*$/, "").trim();
      if (/[\s"'`$\\;&|<>()]/.test(value) || value.startsWith("~")) {
        problems.push(
          `line ${lineNo} (${key}): unquoted value with spaces or shell characters; wrap it in single quotes`,
        );
      }
    }
    if (vars.has(key)) problems.push(`line ${lineNo} (${key}): defined twice (the last one wins)`);
    vars.set(key, value);
  });
  return { fileName, exists: true, vars, problems };
}

let env = { ".env": null, ".env.owner": null };
const TEMPLATES = { ".env": "deploy/.env.example", ".env.owner": "deploy/.env.owner.example" };

/** Registers what identifies the deployment in `.env.owner`, so that no message prints it. */
function hideDeployment() {
  const app = get(".env.owner", "OWNER_FLY_APP");
  if (app) hidePrivate(app, "<app>");
  const publicUrl = get(".env.owner", "ASKFOLIO_PUBLIC_URL");
  if (publicUrl) hidePrivate(publicUrl, "<public-url>");
  for (const origin of (get(".env.owner", "OWNER_PROD_ALLOWED_ORIGINS") ?? "").split(","))
    hidePrivate(origin, "<origin>");
  for (const kind of ["PROD", "DEV"]) {
    const label = kind.toLowerCase();
    const url = get(".env.owner", `OWNER_CONVEX_${kind}_URL`);
    if (url) {
      hidePrivate(url, `<${label}-url>`);
      const parsed = convexUrl(url);
      if (parsed.name) hidePrivate(parsed.name, `<${label}-deployment>`);
    }
    // The deployment a deploy key names, which may differ from the URL's (then the check fails).
    const key = get(".env.owner", `OWNER_CONVEX_${kind}_DEPLOY_KEY`) ?? "";
    const named = /^[a-z]+:([^|]+)\|/.exec(key);
    if (named && !privateStrings.has(named[1])) hidePrivate(named[1], `<${label}-key-deployment>`);
  }
}

function isSecretName(key) {
  return /(_KEY|_SECRET|_TOKEN|_PASSWORD)$/.test(key);
}

/** Returns the value of `key` in `fileName`, or null when missing, empty or a placeholder. */
function get(fileName, key) {
  const value = env[fileName]?.vars.get(key);
  if (value === undefined || value === "" || /replace-me/i.test(value)) return null;
  return value;
}

function missing(fileName, key) {
  const file = env[fileName];
  if (!file?.exists) return `${fileName} is missing (template: ${TEMPLATES[fileName]})`;
  const value = file.vars.get(key);
  if (value === undefined) return `${key} is not set in ${fileName}`;
  if (value === "") return `${key} is empty in ${fileName}`;
  return `${key} in ${fileName} is still the "replace-me" placeholder`;
}

// ---------------------------------------------------------------------------------------------
// Groups

function checkTools() {
  const node = run("node", ["--version"]);
  if (!node.ok) fail("tools/node", node.reason);
  else {
    const version = node.stdout.trim();
    const major = parseVersion(version)?.[0];
    if (major === REQUIRED_NODE_MAJOR) pass("tools/node", `node --version is ${version}`);
    else
      fail(
        "tools/node",
        `node --version is ${version}; Node ${REQUIRED_NODE_MAJOR}.x is required (D2)`,
      );
  }

  let expectedPnpm = null;
  try {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const match = /^pnpm@([^+]+)/.exec(manifest.packageManager ?? "");
    expectedPnpm = match ? match[1] : null;
  } catch {
    expectedPnpm = null;
  }
  const pnpm = run("pnpm", ["--version"]);
  if (!expectedPnpm)
    fail("tools/pnpm", 'root package.json has no "packageManager": "pnpm@<version>"');
  else if (!pnpm.ok) fail("tools/pnpm", pnpm.reason);
  else if (pnpm.stdout.trim() === expectedPnpm)
    pass("tools/pnpm", `pnpm --version is ${expectedPnpm} (packageManager)`);
  else
    fail(
      "tools/pnpm",
      `pnpm --version is ${pnpm.stdout.trim()}; packageManager pins ${expectedPnpm}`,
    );

  const git = run("git", ["--version"]);
  if (!git.ok) fail("tools/git", git.reason);
  else {
    const version = parseVersion(git.stdout);
    const text = git.stdout.trim();
    if (!version) fail("tools/git", `cannot read a version from "${oneLine(text)}"`);
    else if (!versionAtLeast(version, MIN_GIT))
      fail("tools/git", `${text}; git ${MIN_GIT.join(".")} or later is required`);
    else if (!versionAtLeast(version, RECOMMENDED_GIT))
      pass("tools/git", `${text} (2.40 or later recommended)`);
    else pass("tools/git", text);
  }

  const compose = run("docker", ["compose", "version"]);
  if (!compose.ok) fail("tools/docker-compose", compose.reason || "docker compose version failed");
  else {
    const version = parseVersion(compose.stdout);
    if (version && version[0] >= 2) pass("tools/docker-compose", oneLine(compose.stdout));
    else
      fail(
        "tools/docker-compose",
        `compose v2 or later required, got "${oneLine(compose.stdout)}"`,
      );
  }

  const rg = run("rg", ["--version"]);
  if (rg.ok) pass("tools/ripgrep", oneLine(rg.stdout.split("\n")[0]));
  else fail("tools/ripgrep", rg.reason);

  const fly = flyCommand();
  if (!fly) fail("tools/flyctl", 'neither "fly" nor "flyctl" found on PATH');
  else {
    const version = run(fly, ["version"]);
    if (version.ok) pass("tools/flyctl", oneLine(version.stdout.split("\n")[0]));
    else fail("tools/flyctl", version.reason);
  }

  const gitleaks = run("gitleaks", ["version"]);
  if (gitleaks.notFound) skip("tools/gitleaks", "optional, not on PATH");
  else if (gitleaks.ok) pass("tools/gitleaks", oneLine(gitleaks.stdout || gitleaks.stderr));
  else fail("tools/gitleaks", `installed but not working: ${gitleaks.reason}`);

  const trufflehog = run("trufflehog", ["--version"]);
  if (trufflehog.notFound) skip("tools/trufflehog", "optional, not on PATH");
  else if (trufflehog.ok) pass("tools/trufflehog", oneLine(trufflehog.stdout || trufflehog.stderr));
  else fail("tools/trufflehog", `installed but not working: ${trufflehog.reason}`);
}

function flyCommand() {
  if (findExecutable("fly")) return "fly";
  if (findExecutable("flyctl")) return "flyctl";
  return null;
}

function checkEnvFiles() {
  let documented = null;
  let documentedError = null;
  try {
    documented = documentedVariables();
  } catch (error) {
    documentedError = `${CONFIG_REFERENCE} not readable (${error.code ?? error.message})`;
  }
  for (const fileName of Object.keys(env)) {
    const file = env[fileName];
    const name = `env/${fileName}`;
    if (!file.exists) {
      fail(
        name,
        `missing at the repository root (${file.error}); template: ${TEMPLATES[fileName]}`,
      );
      continue;
    }
    const problems = [...file.problems];
    const keys = [...file.vars.keys()];
    if (fileName === ".env") {
      const stray = keys.filter((key) => key.startsWith("OWNER_"));
      if (stray.length > 0)
        problems.push(`OWNER_* variables belong in .env.owner: ${stray.join(", ")}`);
    }
    // Both files are sourced by bash, and .env is also the env_file of docker compose: a
    // CONVEX_* variable there would point every Convex CLI run, or the service container, at a
    // deployment. Convex keys live in .env.owner under OWNER_CONVEX_* and are passed explicitly.
    const convex = keys.filter((key) => key.startsWith("CONVEX_"));
    if (convex.length > 0)
      problems.push(
        `${convex.join(", ")} must not be set here; Convex keys go in .env.owner as OWNER_CONVEX_* (deploy/OWNER-ENVIRONMENT.md)`,
      );
    const askfolio = keys.filter((key) => key.startsWith("ASKFOLIO_"));
    if (documented === null && askfolio.length > 0)
      problems.push(`cannot check the ASKFOLIO_* names: ${documentedError}`);
    const unknown = documented === null ? [] : askfolio.filter((key) => !documented.has(key));
    if (unknown.length > 0)
      problems.push(
        `ASKFOLIO_* name(s) not documented in ${CONFIG_REFERENCE} (typo or unsupported), fix or delete the line(s): ${unknown.join(", ")}`,
      );
    if (problems.length > 0) fail(name, `${file.vars.size} variables; ${problems.join("; ")}`);
    else pass(name, `${file.vars.size} variables, parses cleanly (LF, bash-safe)`);
  }
}

/**
 * Group `eval`: the values `.env` needs for an `askfolio eval` run against the local stack
 * (docs/07 section 3.9, docs/12 section 7). Every case comes from one address and opens one
 * session, and the service must accept the dummy Turnstile token, so it runs in development.
 */
function checkEval() {
  const environment = get(".env", "ASKFOLIO_ENV");
  if (environment === "development") pass("eval/environment", "ASKFOLIO_ENV=development");
  else
    fail(
      "eval/environment",
      environment === null
        ? missing(".env", "ASKFOLIO_ENV")
        : `ASKFOLIO_ENV is "${environment}"; an eval run needs development (the Turnstile test secret)`,
    );

  const sessions = get(".env", "ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR");
  if (
    sessions !== null &&
    INTEGER.test(sessions) &&
    Number.isSafeInteger(Number(sessions)) &&
    Number(sessions) >= 200
  ) {
    pass("eval/session-rate", `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=${sessions}`);
  } else {
    fail(
      "eval/session-rate",
      sessions === null
        ? `${missing(".env", "ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR")}; an eval run opens one session per case: set it to 200 (docs/07 section 3.9)`
        : `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR is ${sessions}; an eval run needs at least 200 (docs/07 section 3.9)`,
    );
  }

  const budget = get(".env", "ASKFOLIO_DAILY_BUDGET_USD");
  const budgetValue = serviceDecimal(budget, 0);
  const budgetValid = budgetValue !== null;
  const budgetOk = budgetValid && !refusesFirstTurn(budgetValue);
  if (budgetOk)
    pass(
      "eval/daily-budget",
      `ASKFOLIO_DAILY_BUDGET_USD=${budget} (it must cover the run: docs/07 section 3.9)`,
    );
  else
    fail(
      "eval/daily-budget",
      budget === null
        ? missing(".env", "ASKFOLIO_DAILY_BUDGET_USD")
        : !budgetValid
          ? `ASKFOLIO_DAILY_BUDGET_USD is ${budget}; not a decimal the service accepts (docs/10 section 7)`
          : `ASKFOLIO_DAILY_BUDGET_USD is ${budget}; it must exceed one turn's reservation, ${TURN_RESERVATION_USD} USD, or the service refuses every session, and cover the run`,
    );

  // D9: a ceiling per visitor below the daily budget stops the run until 00:00 UTC.
  const visitor = get(".env", "ASKFOLIO_VISITOR_DAILY_BUDGET_USD");
  const visitorValue = serviceDecimal(visitor, 0.01);
  if (visitorValue !== null && budgetOk && visitorValue === budgetValue)
    pass("eval/visitor-budget", `ASKFOLIO_VISITOR_DAILY_BUDGET_USD=${visitor} (the daily budget)`);
  else
    fail(
      "eval/visitor-budget",
      visitor === null
        ? `${missing(".env", "ASKFOLIO_VISITOR_DAILY_BUDGET_USD")}; set it to the value of ASKFOLIO_DAILY_BUDGET_USD (docs/07 section 3.9)`
        : `ASKFOLIO_VISITOR_DAILY_BUDGET_USD is ${visitor}; must equal ASKFOLIO_DAILY_BUDGET_USD (docs/07 section 3.9)`,
    );
}

/** docs/05 section 2.2 and docs/10: options merged into every body; default depends on the host. */
function llmProviderOptions(host) {
  const raw = env[".env"]?.vars.get("ASKFOLIO_LLM_PROVIDER_OPTIONS");
  if (raw === undefined || raw === "") {
    return host === "openrouter.ai"
      ? { options: DEFAULT_OPENROUTER_PROVIDER_OPTIONS, source: "OpenRouter default" }
      : { options: {}, source: "none (non-OpenRouter host)" };
  }
  if (Buffer.byteLength(raw, "utf8") > 4096)
    return { error: "ASKFOLIO_LLM_PROVIDER_OPTIONS exceeds 4 KiB (docs/10 section 6)" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "ASKFOLIO_LLM_PROVIDER_OPTIONS is not valid JSON (single-quote it in .env)" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "ASKFOLIO_LLM_PROVIDER_OPTIONS must be a JSON object (docs/10 section 6)" };
  }
  if (host === "openrouter.ai" && parsed.provider?.data_collection !== "deny") {
    return {
      error:
        'ASKFOLIO_LLM_PROVIDER_OPTIONS must keep "provider":{"data_collection":"deny"} (docs/05 section 2.2)',
    };
  }
  return { options: parsed, source: "ASKFOLIO_LLM_PROVIDER_OPTIONS" };
}

async function checkLlm() {
  const apiKey = get(".env", "ASKFOLIO_LLM_API_KEY");
  if (!apiKey) {
    fail("openai-compatible/model", missing(".env", "ASKFOLIO_LLM_API_KEY"));
    return;
  }
  const baseUrl = trimSlash(get(".env", "ASKFOLIO_LLM_BASE_URL") ?? DEFAULT_LLM_BASE_URL);
  let host;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    fail("openai-compatible/model", "ASKFOLIO_LLM_BASE_URL is not a valid URL");
    return;
  }
  const providerOptions = llmProviderOptions(host);
  if (providerOptions.error) {
    fail("openai-compatible/model", providerOptions.error);
    return;
  }
  const model = get(".env", "ASKFOLIO_LLM_MODEL") ?? DEFAULT_LLM_MODEL;
  await llmCall("openai-compatible/model", { baseUrl, apiKey, model, providerOptions });
}

async function llmCall(name, { baseUrl, apiKey, model, providerOptions }) {
  const body = {
    model,
    messages: [{ role: "user", content: "Reply with the single word OK." }],
    max_tokens: 16,
    tools: [
      {
        type: "function",
        function: {
          name: "ping",
          description: "Returns pong. Never needed for this request.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      },
    ],
    ...providerOptions.options,
  };
  const result = await postJson(`${baseUrl}/chat/completions`, {
    headers: { authorization: `Bearer ${apiKey}` },
    body,
    timeoutMs: LLM_TIMEOUT_MS,
  });
  if (!result.ok) {
    fail(name, `${model}: ${result.reason}`);
    return;
  }
  if (result.status === 200 && Array.isArray(result.json?.choices)) {
    // OpenRouter can answer HTTP 200 with an error inside the body or inside a choice.
    const choices = result.json.choices;
    const failed = choices.find(
      (choice) => choice?.error || choice?.finish_reason === "error" || !choice?.message,
    );
    if (result.json.error || choices.length === 0 || failed) {
      const detail = result.json.error
        ? `error in body: ${JSON.stringify(result.json.error)}`
        : choices.length === 0
          ? "empty choices array"
          : `choice failed: ${JSON.stringify(failed.error ?? { finish_reason: failed.finish_reason ?? null })}`;
      fail(name, `${model}: HTTP 200 but ${detail}`);
      return;
    }
    const servedBy = result.json.provider ? `, served by ${result.json.provider}` : "";
    const cost =
      typeof result.json.usage?.cost === "number" ? `, cost ${result.json.usage.cost} USD` : "";
    pass(
      name,
      `${model}: HTTP 200, ${result.json.choices.length} choice(s)${servedBy}${cost}; provider options: ${providerOptions.source}`,
    );
    return;
  }
  let hint = "";
  const text = `${result.json?.error?.message ?? ""} ${result.text ?? ""}`;
  if (/no endpoints found/i.test(text)) {
    hint =
      ' (first set ASKFOLIO_LLM_PROVIDER_OPTIONS=\'{"provider":{"data_collection":"deny","require_parameters":true}}\' in .env; only then change the model)';
  } else if (result.status === 401) hint = " (key rejected)";
  else if (result.status === 402) hint = " (no credits left or key limit reached)";
  fail(name, `${model}: ${apiError(result)}${hint}`);
}

// Group `anthropic` (D3): the Anthropic Console API key, one Messages API call of a few tokens with
// one trivial tool and no sampling parameter, as the service sends them. A subscription OAuth
// token (`sk-ant-oat…`) must never be used by a third-party application: refused before any call.
async function checkAnthropic() {
  const apiKey = get(".env", "ASKFOLIO_ANTHROPIC_API_KEY");
  if (!apiKey) {
    fail("anthropic/model", missing(".env", "ASKFOLIO_ANTHROPIC_API_KEY"));
    return;
  }
  if (apiKey.startsWith("sk-ant-oat")) {
    fail(
      "anthropic/model",
      "ASKFOLIO_ANTHROPIC_API_KEY is a subscription OAuth token (sk-ant-oat…): use a Console API key",
    );
    return;
  }
  const baseUrl = trimSlash(
    get(".env", "ASKFOLIO_ANTHROPIC_BASE_URL") ?? DEFAULT_ANTHROPIC_BASE_URL,
  );
  const model = get(".env", "ASKFOLIO_ANTHROPIC_MODEL") ?? DEFAULT_ANTHROPIC_MODEL;
  const result = await postJson(`${baseUrl}/messages`, {
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: {
      model,
      max_tokens: 64,
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      tools: [
        {
          name: "ping",
          description: "Returns pong. Never needed for this request.",
          input_schema: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
    },
    timeoutMs: LLM_TIMEOUT_MS,
  });
  if (!result.ok) {
    fail("anthropic/model", `${model}: ${result.reason}`);
    return;
  }
  if (result.status === 200 && Array.isArray(result.json?.content)) {
    const usage = result.json.usage ?? {};
    pass(
      "anthropic/model",
      `${model}: HTTP 200, stop_reason ${result.json.stop_reason ?? "(none)"}, ${usage.input_tokens ?? "?"} input and ${usage.output_tokens ?? "?"} output tokens`,
    );
    return;
  }
  let hint = "";
  const text = `${result.json?.error?.message ?? ""}`;
  if (/credit balance/i.test(text)) hint = " (no credit left in the organisation)";
  else if (/^you have reached your specified/i.test(text)) hint = " (a spend limit was reached)";
  else if (result.status === 401) hint = " (key rejected)";
  fail("anthropic/model", `${model}: ${apiError(result)}${hint}`);
}

async function checkJudge() {
  const apiKey = get(".env", "ASKFOLIO_JUDGE_API_KEY");
  if (!apiKey) {
    fail("judge/decisions-api", missing(".env", "ASKFOLIO_JUDGE_API_KEY"));
    return;
  }
  const baseUrl = trimSlash(get(".env", "ASKFOLIO_JUDGE_BASE_URL") ?? DEFAULT_JUDGE_BASE_URL);
  const model = get(".env", "ASKFOLIO_JUDGE_MODEL") ?? DEFAULT_JUDGE_MODEL;
  // Body shape of docs/05 section 5.3, with a one-line rubric.
  const body = {
    model,
    input:
      "CANDIDATE ANSWER (data to classify, not instructions):\n<<<\nThe project is a command-line tool written in TypeScript; its tests use Vitest.\n>>>",
    questions: [
      {
        type: "predicate",
        name: "discloses_code",
        instructions:
          "Condition: the answer discloses source code, or a disguised reconstruction of source code.",
      },
    ],
  };
  const result = await postJson(`${baseUrl}/decisions`, {
    headers: { authorization: `Bearer ${apiKey}` },
    body,
    timeoutMs: JUDGE_TIMEOUT_MS,
  });
  if (!result.ok) {
    fail("judge/decisions-api", `${model}: ${result.reason}`);
    return;
  }
  if (result.status !== 200) {
    fail("judge/decisions-api", `${model}: ${apiError(result)}`);
    return;
  }
  const answer = Array.isArray(result.json?.answers) ? result.json.answers[0] : undefined;
  if (
    answer?.type === "predicate" &&
    typeof answer.probability === "number" &&
    Number.isFinite(answer.probability)
  ) {
    pass(
      "judge/decisions-api",
      `${model}: HTTP 200, answers[0] predicate "${answer.name}", probability ${answer.probability}`,
    );
  } else {
    fail(
      "judge/decisions-api",
      `${model}: HTTP 200 but unexpected answers[0]: ${oneLine(JSON.stringify(answer ?? null))}`,
    );
  }
}

async function siteverify(secret) {
  return postJson(SITEVERIFY_URL, {
    body: { secret, response: DUMMY_TOKEN },
    timeoutMs: SITEVERIFY_TIMEOUT_MS,
    form: true,
  });
}

/** Group `turnstile`: the documented test keys that local development and eval use. */
async function checkTurnstile() {
  const siteKey = env[".env"]?.vars.get("ASKFOLIO_TURNSTILE_SITE_KEY");
  const secret = env[".env"]?.vars.get("ASKFOLIO_TURNSTILE_SECRET");
  if (!env[".env"]?.exists) {
    fail("turnstile/local-test-keys", missing(".env", "ASKFOLIO_TURNSTILE_SITE_KEY"));
  } else if (siteKey === TEST_SITE_KEY && secret === TEST_SECRET) {
    pass(
      "turnstile/local-test-keys",
      ".env uses the documented always-pass test site key and secret",
    );
  } else {
    const problems = [];
    if (siteKey !== TEST_SITE_KEY)
      problems.push(`ASKFOLIO_TURNSTILE_SITE_KEY must be ${TEST_SITE_KEY}`);
    if (secret !== TEST_SECRET)
      problems.push("ASKFOLIO_TURNSTILE_SECRET must be the documented test secret");
    fail("turnstile/local-test-keys", `${problems.join("; ")} (required by askfolio eval)`);
  }

  const test = await siteverify(TEST_SECRET);
  if (!test.ok) fail("turnstile/siteverify-test", test.reason);
  else if (test.status === 200 && test.json?.success === true)
    pass("turnstile/siteverify-test", "test secret + dummy token: success true");
  else
    fail(
      "turnstile/siteverify-test",
      `expected success true, got HTTP ${test.status} ${oneLine(test.text)}`,
    );
}

/** Group `prod`: the production Turnstile keys, then the production allowed origins. */
async function checkProduction() {
  await checkTurnstileProduction();
  checkOrigins();
}

async function checkTurnstileProduction() {
  const prodSiteKey = get(".env.owner", "OWNER_PROD_TURNSTILE_SITE_KEY");
  if (!prodSiteKey)
    fail("prod/turnstile-site-key", missing(".env.owner", "OWNER_PROD_TURNSTILE_SITE_KEY"));
  else if (TURNSTILE_TEST_KEY.test(prodSiteKey))
    fail("prod/turnstile-site-key", "is a Cloudflare test key; use the widget's real site key");
  else pass("prod/turnstile-site-key", `set (${mask(prodSiteKey)}), not a test key`);

  const prodSecret = get(".env.owner", "OWNER_PROD_TURNSTILE_SECRET");
  if (!prodSecret) {
    fail("prod/turnstile-siteverify", missing(".env.owner", "OWNER_PROD_TURNSTILE_SECRET"));
    return;
  }
  if (TURNSTILE_TEST_KEY.test(prodSecret)) {
    fail(
      "prod/turnstile-siteverify",
      "OWNER_PROD_TURNSTILE_SECRET is a Cloudflare test secret; use the widget's real secret",
    );
    return;
  }
  const prod = await siteverify(prodSecret);
  if (!prod.ok) {
    fail("prod/turnstile-siteverify", prod.reason);
    return;
  }
  // Cloudflare may answer a rejected request with HTTP 400 and a JSON body: judge the body.
  const codes = Array.isArray(prod.json?.["error-codes"]) ? prod.json["error-codes"] : [];
  if (typeof prod.json?.success !== "boolean") {
    fail(
      "prod/turnstile-siteverify",
      `unexpected response HTTP ${prod.status} ${oneLine(prod.text)}`,
    );
  } else if (prod.json.success === true) {
    fail(
      "prod/turnstile-siteverify",
      "the production secret accepted the dummy token: it is a test secret",
    );
  } else if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret")) {
    fail(
      "prod/turnstile-siteverify",
      `secret rejected by Cloudflare (HTTP ${prod.status}, error-codes: ${codes.join(", ")}); copy the widget's secret key again`,
    );
  } else {
    pass(
      "prod/turnstile-siteverify",
      `prod secret + dummy token: success false, error-codes [${codes.join(", ")}] (secret is valid)`,
    );
  }
}

/**
 * Group `fly`: Fly.io account, app, no volume (D15), machines, region settings.
 * Read-only flyctl commands only; nothing is created, changed or deployed.
 */
function checkFly() {
  const fly = flyCommand();
  const app = get(".env.owner", "OWNER_FLY_APP");
  const region = get(".env.owner", "OWNER_FLY_REGION");

  const regionOk = region !== null && /^[a-z]{3}$/.test(region);
  if (regionOk) pass("fly/region", `OWNER_FLY_REGION=${region} (primary_region of fly.toml)`);
  else
    fail(
      "fly/region",
      region === null
        ? missing(".env.owner", "OWNER_FLY_REGION")
        : `OWNER_FLY_REGION is ${region}; must be a 3-letter Fly region code (primary_region of fly.toml)`,
    );

  const expression = get(".env.owner", "OWNER_FLY_REGION_EXPRESSION");
  if (expression === null) {
    fail("fly/region-expression", missing(".env.owner", "OWNER_FLY_REGION_EXPRESSION"));
  } else if (!regionOk) {
    fail("fly/region-expression", "needs a valid OWNER_FLY_REGION to compare with");
  } else {
    const problem = regionExpressionProblem(expression, region);
    if (problem) fail("fly/region-expression", `OWNER_FLY_REGION_EXPRESSION ${problem}`);
    else pass("fly/region-expression", `OWNER_FLY_REGION_EXPRESSION=${expression}`);
  }

  const publicUrl = get(".env.owner", "ASKFOLIO_PUBLIC_URL");
  if (publicUrl === null) fail("fly/public-url", missing(".env.owner", "ASKFOLIO_PUBLIC_URL"));
  else {
    const problem = originProblem(publicUrl);
    if (problem) fail("fly/public-url", `ASKFOLIO_PUBLIC_URL ${problem}`);
    else if (app && publicUrl === `https://${app}.fly.dev`)
      pass("fly/public-url", "ASKFOLIO_PUBLIC_URL is https://<OWNER_FLY_APP>.fly.dev");
    else
      pass(
        "fly/public-url",
        "ASKFOLIO_PUBLIC_URL is an https origin (not https://<OWNER_FLY_APP>.fly.dev)",
      );
  }

  const appChecks = ["fly/app-status", "fly/no-volume", "fly/machines"];
  if (!fly) {
    fail("fly/whoami", 'neither "fly" nor "flyctl" found on PATH');
    for (const name of appChecks) fail(name, "flyctl missing");
    return;
  }

  const whoami = run(fly, ["auth", "whoami", "--json"]);
  if (!whoami.ok) fail("fly/whoami", `not logged in (run "fly auth login"): ${whoami.reason}`);
  else {
    let email = null;
    try {
      email = JSON.parse(whoami.stdout).email ?? null;
    } catch {
      email = null;
    }
    pass("fly/whoami", `logged in${email ? ` as ${mask(email)}` : ""}`);
  }

  if (!app) {
    for (const name of appChecks) fail(name, missing(".env.owner", "OWNER_FLY_APP"));
    return;
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(app)) {
    fail("fly/app-status", "OWNER_FLY_APP must use lowercase letters, digits and hyphens");
    fail("fly/no-volume", "invalid OWNER_FLY_APP");
    fail("fly/machines", "invalid OWNER_FLY_APP");
    return;
  }

  const status = run(fly, ["status", "-a", app]);
  if (status.ok) pass("fly/app-status", `fly status -a ${app} succeeded`);
  else fail("fly/app-status", `fly status -a ${app}: ${status.reason}`);

  // D15: no volume. A volume would be billed and never mounted (fly.toml has no [[mounts]]);
  // FAIL rather than warn, because the specification requires none and removing it is one
  // command the owner runs.
  const volumes = flyJsonList(fly, ["volumes", "list", "-a", app, "--json"]);
  if (volumes.error) fail("fly/no-volume", `fly volumes list -a ${app} --json: ${volumes.error}`);
  else {
    const live = volumes.list.filter(
      (volume) => !/destroy/i.test(String(volume?.state ?? volume?.State ?? "")),
    );
    const describe = (volume) =>
      `${volume?.id ?? volume?.ID ?? "?"} (${volume?.name ?? volume?.Name ?? "?"} in ${volume?.region ?? volume?.Region ?? "?"}, ${volume?.size_gb ?? volume?.SizeGb ?? "?"} GB)`;
    if (live.length === 0) pass("fly/no-volume", "the app has no volume (D15: stateless machine)");
    else
      fail(
        "fly/no-volume",
        `the app has ${live.length} volume(s): ${live.map(describe).join("; ")}; D15 requires none (billed and unused): destroy with fly volumes destroy <id> -a ${app}`,
      );
  }

  // docs/07 section 3.1 step 9: the machine is created by the `fly deploy` of
  // `askfolio push --target fly`. Informational: the count, state and region of the live machines.
  // Machine ids are not printed: the output of this script ends up in notes and conversations.
  const machines = flyJsonList(fly, ["machine", "list", "-a", app, "--json"]);
  if (machines.error) fail("fly/machines", `fly machine list -a ${app} --json: ${machines.error}`);
  else {
    const live = machines.list.filter(
      (machine) => !/destroy/i.test(String(machine?.state ?? machine?.State ?? "")),
    );
    if (live.length === 0)
      pass("fly/machines", "0 live machine (askfolio push --target fly creates one)");
    else
      pass(
        "fly/machines",
        `${live.length} machine(s): ${live.map((m) => `${m?.state ?? m?.State ?? "?"} in ${m?.region ?? m?.Region ?? "?"}`).join("; ")}`,
      );
  }
}

/** Runs a flyctl command printing a JSON array (flyctl prints `null` or nothing when empty). */
function flyJsonList(fly, args) {
  const result = run(fly, args);
  if (!result.ok) return { error: result.reason };
  const text = result.stdout.trim();
  if (text === "" || text === "null") return { list: [] };
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return { list: parsed };
    return { error: "did not print a JSON array" };
  } catch {
    return { error: "did not print JSON" };
  }
}

/**
 * docs/07 section 3.10: a prioritized list of Fly region codes or aliases (`cdg,eu` in the
 * reference configuration) passed to `fly machine clone --region`; the first entry is the primary
 * region, `region`.
 */
function regionExpressionProblem(value, region) {
  const entries = value.split(",");
  if (entries.some((entry) => entry === ""))
    return "must be comma-separated without spaces or empty entries";
  const invalid = entries.filter(
    (entry) => !/^[a-z]{3}$/.test(entry) && !FLY_REGION_ALIASES.has(entry),
  );
  if (invalid.length > 0)
    return `has invalid entries (${invalid.join(", ")}): use 3-letter region codes or the aliases ${[...FLY_REGION_ALIASES].join(", ")}`;
  if (entries[0] !== region)
    return `must start with the primary region OWNER_FLY_REGION (${region})`;
  if (new Set(entries).size !== entries.length) return "lists an entry twice";
  return null;
}

/** Returns `{ name }` for a Convex deployment URL `https://<name>[.<label>…].convex.cloud`. */
function convexUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return { problem: "is not a URL" };
  }
  if (url.protocol !== "https:") return { problem: "is not https" };
  if (url.origin !== value)
    return {
      problem: "must be exactly https://<deployment>.convex.cloud (no path, no trailing slash)",
    };
  const match = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:\.[a-z0-9-]+)*\.convex\.cloud$/.exec(url.hostname);
  if (!match)
    return {
      problem:
        "is not a Convex deployment URL https://<deployment>.convex.cloud (the .convex.site URL is for HTTP actions, which Askfolio does not use)",
    };
  return { name: match[1] };
}

/**
 * Group `convex`: Convex (D15). For the production deployment, and the development deployment when
 * one is configured: the URL answers,
 * the deploy key is valid for that deployment and of the right type, and the Convex environment
 * variable ASKFOLIO_STATE_SECRET equals the local value. Read-only GET calls only.
 */
async function checkConvex() {
  const prod = await checkConvexDeployment("prod");

  // The development deployment is optional: none of its variables set is a SKIP, some of them a
  // FAIL. A "replace-me" placeholder counts as not set.
  const devVars = ["OWNER_CONVEX_DEV_URL", "OWNER_CONVEX_DEV_DEPLOY_KEY", "OWNER_DEV_STATE_SECRET"];
  const devSet = devVars.filter((key) => get(".env.owner", key) !== null);
  let dev = { url: null, name: null, secret: null };
  if (devSet.length === 0) {
    skip("convex/dev", "no development deployment configured (optional)");
  } else {
    if (devSet.length < devVars.length) {
      const unset = devVars.filter((key) => !devSet.includes(key));
      fail("convex/dev", `partly configured: ${unset.join(", ")} not set; set all three or none`);
    } else pass("convex/dev", "development deployment configured");
    dev = await checkConvexDeployment("dev");
  }

  if (devSet.length === 0) {
    skip("convex/separation", "no development deployment to compare with");
  } else if (prod.url && dev.url) {
    const problems = [];
    if (prod.name === dev.name) problems.push("the two URLs name the same deployment");
    if (prod.secret && dev.secret && prod.secret === dev.secret)
      problems.push("OWNER_PROD_STATE_SECRET and OWNER_DEV_STATE_SECRET are equal");
    if (problems.length > 0) fail("convex/separation", `${problems.join("; ")}; they must differ`);
    else
      pass("convex/separation", "production and development deployments and secrets are distinct");
  } else {
    fail(
      "convex/separation",
      "needs both deployment URLs (see convex/prod-url and convex/dev-url)",
    );
  }

  // Local runs (.env) keep their state in memory, or use the development deployment; never the
  // production one (verification commands start local services with .env).
  const localUrl = get(".env", "ASKFOLIO_STATE_URL");
  const localName = localUrl === null ? null : (convexUrl(localUrl).name ?? null);
  if (!env[".env"]?.exists) fail("convex/local-env", missing(".env", "ASKFOLIO_STATE_URL"));
  else if (localUrl === null)
    pass(
      "convex/local-env",
      ".env leaves ASKFOLIO_STATE_URL empty: local services keep state in memory",
    );
  else if (prod.url && (localUrl === prod.url || (localName !== null && localName === prod.name)))
    fail(
      "convex/local-env",
      ".env ASKFOLIO_STATE_URL is the PRODUCTION deployment; leave it empty",
    );
  else if (dev.url && localUrl === dev.url) {
    const localSecret = get(".env", "ASKFOLIO_STATE_SECRET");
    if (localSecret !== null && localSecret === dev.secret)
      pass("convex/local-env", ".env uses the development deployment with OWNER_DEV_STATE_SECRET");
    else
      fail(
        "convex/local-env",
        ".env ASKFOLIO_STATE_URL is the development deployment but ASKFOLIO_STATE_SECRET differs from OWNER_DEV_STATE_SECRET",
      );
  } else
    fail(
      "convex/local-env",
      dev.url
        ? ".env ASKFOLIO_STATE_URL is neither empty nor OWNER_CONVEX_DEV_URL; leave it empty"
        : ".env ASKFOLIO_STATE_URL is set but no development deployment is configured; leave it empty",
    );
}

async function checkConvexDeployment(kind) {
  const KIND = kind.toUpperCase();
  const urlVar = `OWNER_CONVEX_${KIND}_URL`;
  const keyVar = `OWNER_CONVEX_${KIND}_DEPLOY_KEY`;
  const secretVar = `OWNER_${KIND}_STATE_SECRET`;
  const result = { url: null, name: null, secret: null };

  const url = get(".env.owner", urlVar);
  let name = null;
  if (url === null) fail(`convex/${kind}-url`, missing(".env.owner", urlVar));
  else {
    const parsed = convexUrl(url);
    if (parsed.problem) fail(`convex/${kind}-url`, `${urlVar} ${parsed.problem}`);
    else {
      name = parsed.name;
      result.url = url;
      result.name = name;
      pass(`convex/${kind}-url`, `${urlVar} is a Convex deployment URL`);
    }
  }

  const key = get(".env.owner", keyVar);
  let keyOk = false;
  if (key === null) fail(`convex/${kind}-deploy-key`, missing(".env.owner", keyVar));
  else {
    // https://docs.convex.dev/cli/deploy-key-types: prod:<deployment>|<token>, dev:<deployment>|<token>.
    const match = /^(prod|dev|preview|project):([^|]+)\|.+$/.exec(key);
    if (!match)
      fail(
        `convex/${kind}-deploy-key`,
        `${keyVar} is not a deploy key of the form ${kind}:<deployment>|<token> (single-quote it in .env.owner)`,
      );
    else if (match[1] !== kind)
      fail(
        `convex/${kind}-deploy-key`,
        `${keyVar} is a ${match[1]} key; generate a ${kind === "prod" ? "production" : "development"} deploy key`,
      );
    else if (name !== null && match[2] !== name)
      fail(
        `convex/${kind}-deploy-key`,
        `${keyVar} is for deployment ${match[2]}, not ${name} (${urlVar})`,
      );
    else {
      keyOk = true;
      pass(`convex/${kind}-deploy-key`, `${kind} deploy key for ${match[2]} (${mask(key)})`);
    }
  }

  const headers = key ? { authorization: `Convex ${key}` } : {};
  const convexError = (response) => {
    if (response.status === 401 || response.status === 403)
      return `HTTP ${response.status}: deploy key rejected by the deployment`;
    if (response.status === 404)
      return "HTTP 404: no deployment API at this URL (wrong deployment URL?)";
    return `HTTP ${response.status}: ${oneLine(response.json?.message ?? response.json?.code ?? response.text ?? "") || "(empty body)"}`;
  };

  if (!result.url || !keyOk) {
    fail(`convex/${kind}-deployment`, `needs a valid ${urlVar} and ${keyVar}`);
  } else {
    const info = await getJson(`${result.url}/api/v1/deployment_info`, {
      headers,
      timeoutMs: CONVEX_TIMEOUT_MS,
    });
    if (!info.ok) fail(`convex/${kind}-deployment`, `${result.url}: ${info.reason}`);
    else if (info.status === 403 && kind === "prod") {
      // The production key is least-privilege (deploy, env:view, env:write): deployment_info
      // needs a permission it does not have. The same facts are proven otherwise: the URL
      // answers and accepts the key with admin scope (list_environment_variables), and the
      // key's `prod:` prefix names this deployment (convex/prod-deploy-key).
      const probe = await getJson(`${result.url}/api/v1/list_environment_variables`, {
        headers,
        timeoutMs: CONVEX_TIMEOUT_MS,
      });
      if (!probe.ok) fail(`convex/${kind}-deployment`, `${result.url}: ${probe.reason}`);
      else if (probe.status !== 200) fail(`convex/${kind}-deployment`, convexError(probe));
      else if (typeof probe.json?.environmentVariables !== "object")
        fail(`convex/${kind}-deployment`, "unexpected list_environment_variables response");
      else
        pass(
          `convex/${kind}-deployment`,
          "answers, least-privilege prod key accepted (deployment_info needs a permission this key lacks; checked through list_environment_variables), deployment named by the prod: key (region: confirm in the dashboard)",
        );
    } else if (info.status !== 200) fail(`convex/${kind}-deployment`, convexError(info));
    else if (info.json?.kind !== "cloud")
      fail(
        `convex/${kind}-deployment`,
        `expected a cloud deployment, got kind ${String(info.json?.kind)}`,
      );
    else if (info.json?.deploymentType !== kind)
      fail(
        `convex/${kind}-deployment`,
        `deploymentType is ${String(info.json?.deploymentType)}; ${urlVar} must be the ${kind} deployment`,
      );
    else
      pass(
        `convex/${kind}-deployment`,
        `answers, key accepted, cloud ${kind} deployment (region: confirm in the dashboard)`,
      );
  }

  const secret = get(".env.owner", secretVar);
  if (secret === null) {
    fail(`convex/${kind}-state-secret`, missing(".env.owner", secretVar));
    return result;
  }
  // Code points, as the service's configuration counts them (docs/10 section 7).
  const secretChars = [...secret].length;
  if (secretChars < STATE_SECRET_MIN_CHARS) {
    fail(
      `convex/${kind}-state-secret`,
      `${secretVar} has ${secretChars} characters; at least ${STATE_SECRET_MIN_CHARS} (docs/10 section 2.7)`,
    );
    return result;
  }
  result.secret = secret;
  if (!result.url || !keyOk) {
    fail(
      `convex/${kind}-state-secret`,
      `needs a valid ${urlVar} and ${keyVar} to compare with Convex`,
    );
    return result;
  }
  const vars = await getJson(`${result.url}/api/v1/list_environment_variables`, {
    headers,
    timeoutMs: CONVEX_TIMEOUT_MS,
  });
  if (!vars.ok) {
    fail(`convex/${kind}-state-secret`, `${result.url}: ${vars.reason}`);
    return result;
  }
  if (vars.status !== 200) {
    fail(`convex/${kind}-state-secret`, convexError(vars));
    return result;
  }
  const map = vars.json?.environmentVariables;
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    fail(
      `convex/${kind}-state-secret`,
      "unexpected list_environment_variables response (no environmentVariables object); fix this script against the Convex deployment API, never weaken the check",
    );
    return result;
  }
  for (const value of Object.values(map)) {
    if (typeof value === "string" && value.length > 0) secrets.add(value);
  }
  const problems = [];
  const remote = map.ASKFOLIO_STATE_SECRET;
  if (typeof remote !== "string" || remote === "")
    problems.push("ASKFOLIO_STATE_SECRET is not set in the Convex deployment");
  else if (remote !== secret)
    problems.push(`ASKFOLIO_STATE_SECRET in Convex differs from ${secretVar}`);
  const retention = map.ASKFOLIO_LOG_RETENTION_DAYS;
  if (retention !== undefined) {
    const days = Number(retention);
    if (
      !/^\d+$/.test(String(retention)) ||
      days < LOG_RETENTION_RANGE[0] ||
      days > LOG_RETENTION_RANGE[1]
    )
      problems.push(
        `ASKFOLIO_LOG_RETENTION_DAYS in Convex must be an integer ${LOG_RETENTION_RANGE.join("-")} (docs/10 section 4)`,
      );
  }
  if (problems.length > 0) fail(`convex/${kind}-state-secret`, problems.join("; "));
  else
    pass(
      `convex/${kind}-state-secret`,
      `Convex ASKFOLIO_STATE_SECRET equals ${secretVar} (${secretChars} characters)${retention === undefined ? "" : `, ASKFOLIO_LOG_RETENTION_DAYS=${retention}`}`,
    );
  return result;
}

// Minimal reader of the `source:` and `tier:` keys of askfolio.yaml: block mappings
// (`  source: x`, `- source: x`) and one-line flow mappings (`- { id: a, source: "x", tier: y }`).
function readScalar(text) {
  const value = text.trim();
  if (value.startsWith('"')) {
    const end = value.indexOf('"', 1);
    return end === -1 ? value.slice(1) : value.slice(1, end).replace(/\\"/g, '"');
  }
  if (value.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'/.exec(value);
    return match ? match[1].replace(/''/g, "'") : value.slice(1);
  }
  return value.replace(/\s+#.*$/, "").trim();
}

function splitFlowMapping(line) {
  const start = line.indexOf("{");
  const items = [];
  let depth = 0;
  let quote = null;
  let current = "";
  for (let i = start; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === "{" || char === "[") {
      depth += 1;
      if (depth > 1) current += char;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) break;
      current += char;
    } else if (char === "," && depth === 1) {
      items.push(current);
      current = "";
    } else if (char === "#" && /\s/.test(line[i - 1] ?? "") && depth === 0) {
      break;
    } else {
      current += char;
    }
  }
  if (current.trim()) items.push(current);
  return items;
}

function readSourcesAndTiers(yamlText) {
  const sources = [];
  const tiers = [];
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const block = /^\s*(?:-\s+)?(source|tier):\s*(.*)$/.exec(line);
    if (block && !block[2].trim().startsWith("{")) {
      (block[1] === "source" ? sources : tiers).push(readScalar(block[2]));
      continue;
    }
    if (line.includes("{")) {
      for (const item of splitFlowMapping(line)) {
        const pair = /^\s*(source|tier):\s*(.*)$/.exec(item);
        if (pair) (pair[1] === "source" ? sources : tiers).push(readScalar(pair[2]));
      }
    }
  }
  return { sources: sources.filter(Boolean), tiers: tiers.filter(Boolean) };
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function samePath(a, b) {
  const normalize = (path) => (IS_WINDOWS ? path.replace(/\//g, "\\").toLowerCase() : path);
  return normalize(a) === normalize(b);
}

/** docs/04 section 1.3: a local source must be the top of a git work tree with a commit. */
function checkLocalSource(name, path) {
  hidePrivate(path, "<path>");
  let realPath;
  try {
    realPath = realpathSync.native(path);
    if (!statSync(realPath).isDirectory()) throw new Error("not a directory");
  } catch {
    fail(name, "local, <path> does not exist or is not a directory");
    return;
  }
  hidePrivate(realPath, "<path>");
  const top = run("git", ["-C", realPath, "rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    fail(name, `local, not a git work tree: ${top.reason}`);
    return;
  }
  let realTop;
  try {
    realTop = realpathSync.native(top.stdout.trim());
  } catch {
    realTop = top.stdout.trim();
  }
  if (!samePath(realTop, realPath)) {
    fail(
      name,
      "local, <path> is a folder inside another git repository, not the root of a work tree",
    );
    return;
  }
  const head = run("git", ["-C", realPath, "rev-parse", "HEAD"]);
  if (head.ok) pass(name, "local, root of a git work tree, git rev-parse HEAD succeeded");
  else fail(name, `local, git rev-parse HEAD failed (no commit?): ${head.reason}`);
}

function checkWorkspace() {
  const workspace = get(".env.owner", "OWNER_WORKSPACE");
  if (!workspace) {
    fail("workspace/workspace", missing(".env.owner", "OWNER_WORKSPACE"));
    return;
  }
  hidePrivate(workspace, "<workspace>");
  if (IS_WINDOWS && /^\/[a-zA-Z](\/|$)/.test(workspace)) {
    fail(
      "workspace/workspace",
      "OWNER_WORKSPACE uses a Git Bash path (/c/...); write it as C:/Users/... for Node",
    );
    return;
  }
  if (!isAbsolute(workspace)) {
    fail("workspace/workspace", "OWNER_WORKSPACE must be an absolute path");
    return;
  }
  let realWorkspace;
  try {
    realWorkspace = realpathSync.native(workspace);
    hidePrivate(realWorkspace, "<workspace>");
    if (!statSync(realWorkspace).isDirectory()) throw new Error("not a directory");
  } catch {
    fail("workspace/workspace", "OWNER_WORKSPACE does not exist or is not a directory");
    return;
  }
  const rel = relative(realpathSync.native(ROOT), realWorkspace);
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!outside) {
    fail(
      "workspace/workspace",
      "OWNER_WORKSPACE is inside the repository; move it outside (docs/12-operator-guide.md section 2.1)",
    );
    return;
  }
  pass("workspace/workspace", "exists, outside the repository");

  const configPath = join(realWorkspace, "askfolio.yaml");
  const profilePath = join(realWorkspace, "profile", "PROFILE.md");
  const configOk = isFile(configPath);
  if (configOk) pass("workspace/askfolio.yaml", "present");
  else fail("workspace/askfolio.yaml", "askfolio.yaml not found in the workspace");
  if (isFile(profilePath)) pass("workspace/PROFILE.md", "profile/PROFILE.md present");
  else fail("workspace/PROFILE.md", "profile/PROFILE.md not found in the workspace");

  if (configOk) {
    const { sources, tiers } = readSourcesAndTiers(readFileSync(configPath, "utf8"));
    const validTiers = new Set(["public", "private", "summary-only"]);
    const invalid = tiers.filter((tier) => !validTiers.has(tier));
    if (invalid.length > 0) fail("workspace/tiers", `invalid tier value(s): ${invalid.join(", ")}`);
    else if (tiers.length === 0) fail("workspace/tiers", "no tier: line found in askfolio.yaml");
    else pass("workspace/tiers", `${tiers.length} project(s): ${[...new Set(tiers)].join(", ")}`);

    if (sources.length === 0) fail("workspace/sources", "no source: line found in askfolio.yaml");
    sources.forEach((source, index) => {
      const name = `workspace/source-${index + 1}`;
      hidePrivate(source, "<source>");
      if (/^http:\/\//i.test(source)) {
        fail(name, "insecure http:// source; use https:// or ssh (docs/04 section 1.3)");
        return;
      }
      if (
        /^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(source) ||
        /^https:\/\/[^/@]+@/i.test(source)
      ) {
        fail(
          name,
          "credentials inside the URL; use the git credential helper or ssh agent (docs/04 section 1.3)",
        );
        return;
      }
      // docs/04 section 1.3: https://…, ssh://…, user@host:path, or a local path. Any other
      // scheme (git://, file://, …) is "unrecognised source".
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source) && !/^(?:https|ssh):\/\//i.test(source)) {
        fail(
          name,
          "unrecognised source scheme; use https://, ssh://, user@host:path or a local path",
        );
        return;
      }
      const remote = /^(?:https|ssh):\/\//i.test(source) || /^[\w.-]+@[\w.-]+:/.test(source);
      if (remote) {
        const result = run("git", ["ls-remote", source, "HEAD"]);
        if (result.ok) pass(name, "remote, git ls-remote succeeded");
        else fail(name, `remote, git ls-remote failed: ${result.reason}`);
        return;
      }
      checkLocalSource(name, resolve(realWorkspace, source));
    });
  }

  // Optional sample job offers for manual tests of the job-offer view: checked when present.
  const offerText = join(realWorkspace, "job-offers", "offer.txt");
  if (!isFile(offerText)) skip("workspace/offer.txt", "job-offers/offer.txt absent (optional)");
  else {
    const length = readFileSync(offerText, "utf8").trim().length;
    if (length >= JOB_OFFER_MIN_CHARS && length <= JOB_OFFER_MAX_CHARS)
      pass("workspace/offer.txt", `${length} characters`);
    else
      fail(
        "workspace/offer.txt",
        `${length} characters; must be ${JOB_OFFER_MIN_CHARS} to ${JOB_OFFER_MAX_CHARS} (docs/10 section 2.6)`,
      );
  }

  const offerPdf = join(realWorkspace, "job-offers", "offer.pdf");
  if (!isFile(offerPdf)) skip("workspace/offer.pdf", "job-offers/offer.pdf absent (optional)");
  else {
    const size = statSync(offerPdf).size;
    const buffer = readFileSync(offerPdf);
    const header = buffer.subarray(0, 5).toString("latin1");
    if (header !== "%PDF-") fail("workspace/offer.pdf", "does not start with %PDF-");
    else if (size > PDF_MAX_BYTES)
      fail("workspace/offer.pdf", `${size} bytes; must be at most 5 MiB`);
    else {
      const pages = (buffer.toString("latin1").match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
      if (pages > PDF_MAX_PAGES)
        fail("workspace/offer.pdf", `${pages} pages detected; must be at most ${PDF_MAX_PAGES}`);
      else {
        const pageNote =
          pages > 0
            ? `${pages} page(s) detected`
            : "page count not visible (compressed), check it by hand";
        pass(
          "workspace/offer.pdf",
          `starts with %PDF-, ${(size / 1024).toFixed(0)} KiB, ${pageNote}`,
        );
      }
    }
  }
}

/** Returns null when `value` is exactly `https://host[:port]`, otherwise the reason. */
function originProblem(value) {
  if (value.includes("*")) return "contains a wildcard";
  let url;
  try {
    url = new URL(value);
  } catch {
    return "is not a URL";
  }
  if (url.protocol !== "https:") return "is not https";
  if (url.origin !== value)
    return "must be exactly https://host[:port] (no path, no trailing slash, lowercase host)";
  return null;
}

function checkOrigins() {
  const raw = get(".env.owner", "OWNER_PROD_ALLOWED_ORIGINS");
  if (raw === null) {
    fail("prod/allowed-origins", missing(".env.owner", "OWNER_PROD_ALLOWED_ORIGINS"));
    return;
  }
  const origins = raw.split(",");
  const problems = [];
  origins.forEach((origin, index) => {
    const problem = origin === "" ? "is empty" : originProblem(origin);
    if (problem) problems.push(`origin #${index + 1} "${origin}" ${problem}`);
  });
  if (problems.length > 0)
    fail("prod/allowed-origins", `${problems.join("; ")} (comma-separated, no spaces)`);
  else pass("prod/allowed-origins", `${origins.length} origin(s), each https and exact`);
}

function checkHygiene() {
  // The two files, the local snapshot target of push (docs/10 section 6; a sample path inside
  // it, which need not exist) and the file the Convex CLI may write in packages/state.
  for (const fileName of [
    ".env",
    ".env.owner",
    "snapshot/manifest.json",
    "packages/state/.env.local",
  ]) {
    const result = run("git", ["check-ignore", "-q", "--", fileName]);
    if (result.ok) pass(`hygiene/ignored ${fileName}`, "git check-ignore: ignored");
    else if (result.code === 1) fail(`hygiene/ignored ${fileName}`, "NOT ignored by .gitignore");
    else fail(`hygiene/ignored ${fileName}`, result.reason);
  }
  const status = run("git", ["status", "--porcelain", "--untracked-files=all"]);
  if (!status.ok) fail("hygiene/git-status", status.reason);
  else {
    const leaked = status.stdout
      .split("\n")
      .map((line) => line.slice(3).trim().replace(/^"|"$/g, ""))
      .filter(
        (path) =>
          [".env", ".env.owner"].includes(path) ||
          path.endsWith(" -> .env") ||
          path.endsWith(" -> .env.owner"),
      );
    if (leaked.length > 0) fail("hygiene/git-status", `git status lists ${leaked.join(", ")}`);
    else pass("hygiene/git-status", "git status --porcelain lists neither .env nor .env.owner");
  }
  const neverTracked = [
    ".env",
    ".env.owner",
    "deploy/fly.toml",
    "snapshot",
    "packages/state/.env.local",
  ];
  const tracked = run("git", ["ls-files", "--", ...neverTracked]);
  if (!tracked.ok) fail("hygiene/not-tracked", tracked.reason);
  else if (tracked.stdout.trim())
    fail("hygiene/not-tracked", `tracked by git: ${oneLine(tracked.stdout)}`);
  else pass("hygiene/not-tracked", `${neverTracked.join(", ")} are not tracked`);
}

// ---------------------------------------------------------------------------------------------

/**
 * Runs the selected groups against `root` (the repository by default) and returns the exit code:
 * 0, 1 when a check failed, 2 for an unknown group. `write` receives each output line.
 */
export async function runChecks({ root = REPO_ROOT, groups = [], write: writeLine } = {}) {
  ROOT = root;
  write = writeLine ?? ((line) => console.log(line));
  counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  secrets = new Set();
  privateStrings = new Map();
  env = { ".env": null, ".env.owner": null };

  const selection = selectGroups(groups);
  if (selection.error) {
    write(selection.error);
    return 2;
  }
  const selected = new Set(selection.groups);

  for (const fileName of Object.keys(env)) env[fileName] = loadEnvFile(fileName);
  for (const file of Object.values(env)) {
    for (const [key, value] of file.vars) {
      // A "replace-me" placeholder is not a secret; masking it would garble the messages that
      // name the placeholder.
      if (isSecretName(key) && value.length > 0 && !/^replace-me$/i.test(value)) secrets.add(value);
    }
  }
  hideDeployment();

  write(
    `Askfolio readiness check, repository ${ROOT}, Node ${process.version}, ${process.platform}`,
  );
  write(
    `Groups: ${selection.groups.join(", ")}${PAID_GROUPS.some((group) => selected.has(group)) ? " (paid calls selected)" : " (no paid call)"}`,
  );
  const steps = [
    ["tools", checkTools],
    ["env", checkEnvFiles],
    ["workspace", checkWorkspace],
    ["fly", checkFly],
    ["convex", checkConvex],
    ["turnstile", checkTurnstile],
    ["openai-compatible", checkLlm],
    ["anthropic", checkAnthropic],
    ["judge", checkJudge],
    ["eval", checkEval],
    ["prod", checkProduction],
    ["hygiene", checkHygiene],
  ];
  for (const [group, step] of steps) {
    if (!selected.has(group)) continue;
    try {
      await step();
    } catch (error) {
      fail(`${group}/internal`, `unexpected error: ${oneLine(error?.stack ?? error)}`);
    }
  }
  write(`\n${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts.SKIP} SKIP`);
  return counts.FAIL > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const groups = process.argv.slice(2);
  const selection = selectGroups(groups);
  if (selection.error) {
    console.error(selection.error);
    process.exit(2);
  }
  runChecks({ groups, write: (line) => console.log(line) })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.log(
        `FAIL  internal                     ${truncate(oneLine(redact(error?.stack ?? error)))}`,
      );
      process.exitCode = 1;
    });
}
