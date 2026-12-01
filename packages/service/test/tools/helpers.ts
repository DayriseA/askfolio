// Fixtures of the tool tests: snapshots written with `writeFixtureSnapshot` under os.tmpdir()
// (POSIX file semantics), the tool contexts built over them, and a direct call of a tool's
// `execute` the way the AI SDK makes it.
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Scope, ToolError } from "@askfolio/shared";
import {
  FIXTURE_PROJECTS,
  type FixtureProject,
  walk,
  writeFixtureSnapshot,
} from "@askfolio/shared/node";
import type { Tool } from "ai";
import { afterAll, beforeAll } from "vitest";
import { loadSnapshot, snapshotPaths } from "../../src/snapshot/load.js";
import { createSnapshotVersion, type SnapshotVersion } from "../../src/snapshot/version.js";
import {
  AGENT_TOOLS,
  createScopeView,
  createToolContext,
  type ScopeView,
  type ToolBudgets,
  type ToolContext,
  TurnTrace,
  toolBudgetsFromConfig,
} from "../../src/tools/index.js";
import { devConfig } from "../helpers.js";

/** A twelve-line file, for the width of line numbers. */
export const TWELVE_LINES = `${[
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
].join("\n")}\n`;

/** A line of 2,500 characters around a search needle, past `READ_FILE_LINE_MAX_CHARS` (2,000). */
export const LONG_LINE = `${"x".repeat(1000)}needle-long${"y".repeat(1489)}`;

const APP: FixtureProject = {
  id: "app",
  title: "App",
  tier: "public",
  oneLiner: "A public app.",
  files: {
    "src/app.ts": 'export const app = "needle-app";\n',
    "notes.txt": TWELVE_LINES,
    "flags.txt": "use --pcre2 here\n-v starts this line\n--files too\n",
    "long.txt": `${LONG_LINE}\nshort\n`,
    "empty.txt": "",
    "many.txt": `${Array.from({ length: 2500 }, (_, n) => `l${n + 1}`).join("\n")}\n`,
    ".hidden/config": "hidden needle-hidden\n",
  },
};

const APP_SECRET: FixtureProject = {
  id: "app-secret",
  title: "App secret",
  tier: "private",
  oneLiner: "A private app whose id extends another one.",
  files: { "src/secret.ts": 'export const secret = "needle-secret";\n' },
};

/** Files enough that ripgrep is still writing when the match cap or the timer kills it. */
export const BIG_FILES = 400;

function bigFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < BIG_FILES; i += 1) {
    const lines = Array.from(
      { length: 10 },
      (_, n) => `file ${i} line ${n} needle-big ${"z".repeat(60)}`,
    );
    files[`data/f${String(i).padStart(4, "0")}.txt`] = `${lines.join("\n")}\n`;
  }
  // About 400 KiB of short lines in 2,000 lines, for the 256 KiB stop of read_file, and as many
  // matching lines in one file for the per-file match cap of search_files.
  files["wide.txt"] =
    `${Array.from({ length: 2000 }, (_, n) => `${n} ${"w".repeat(195)}`).join("\n")}\n`;
  return files;
}

const BIG: FixtureProject = {
  id: "big",
  title: "Big",
  tier: "public",
  oneLiner: "Many files.",
  files: bigFiles(),
};

export const TOOL_FIXTURE_PROJECTS: readonly FixtureProject[] = [
  FIXTURE_PROJECTS.demoPublic,
  FIXTURE_PROJECTS.demoPrivate,
  FIXTURE_PROJECTS.demoSummary,
  APP,
  APP_SECRET,
  BIG,
];

const roots: string[] = [];

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (!entry.isSymbolicLink()) await chmod(path, 0o644);
  }
}

async function makeReadOnly(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeReadOnly(path);
    else await chmod(path, 0o444);
  }
  await chmod(dir, 0o555);
}

afterAll(async () => {
  for (const root of roots.splice(0)) {
    await makeWritable(root).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * A snapshot of the tool fixture projects in a new directory under os.tmpdir(). `readOnly` gives
 * it the modes of the owner image (files 0444, directories 0555) and loads it through the service
 * loader; otherwise it stays writable (for planted symbolic links and broken files) and the
 * version is built from its manifest without validation.
 */
export async function toolSnapshot(
  options: { readonly readOnly?: boolean; readonly projects?: readonly FixtureProject[] } = {},
): Promise<SnapshotVersion> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-tools-"));
  roots.push(root);
  const dir = join(root, "snapshot");
  const { manifest } = await writeFixtureSnapshot(dir, {
    projects: options.projects ?? TOOL_FIXTURE_PROJECTS,
  });
  if (options.readOnly !== true) {
    return createSnapshotVersion(
      dir,
      manifest,
      await readFile(join(dir, "index.md"), "utf8"),
      snapshotPaths(await walk(dir)),
    );
  }
  await makeReadOnly(dir);
  const loaded = await loadSnapshot(dir);
  if (loaded.status !== "loaded") throw new Error(`fixture snapshot not loaded: ${loaded.status}`);
  return loaded.snapshot;
}

/** The read-only fixture snapshot, written once for the test file. */
export function useToolSnapshot(): () => SnapshotVersion {
  let version: SnapshotVersion | undefined;
  beforeAll(async () => {
    version = await toolSnapshot({ readOnly: true });
  }, 60_000);
  return () => {
    if (version === undefined) throw new Error("the fixture snapshot is not written yet");
    return version;
  };
}

export const DEFAULT_BUDGETS: ToolBudgets = toolBudgetsFromConfig(devConfig());

export function viewOf(version: SnapshotVersion, scope: Scope): ScopeView {
  const view = createScopeView(version, scope);
  if (view === null) throw new Error(`no view for ${scope}`);
  return view;
}

export function contextOf(
  version: SnapshotVersion,
  scope: Scope,
  options: {
    readonly budgets?: Partial<ToolBudgets>;
    readonly trace?: TurnTrace;
    readonly abortSignal?: AbortSignal;
  } = {},
): ToolContext {
  return createToolContext({
    view: viewOf(version, scope),
    budgets: { ...DEFAULT_BUDGETS, ...options.budgets },
    trace: options.trace ?? new TurnTrace(),
    ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
  });
}

type ToolName = keyof typeof AGENT_TOOLS;

/** Calls a tool's `execute` as the AI SDK does, with the context of the call. */
export async function call(
  name: ToolName,
  input: unknown,
  context: ToolContext,
  options: { readonly abortSignal?: AbortSignal } = {},
): Promise<unknown> {
  const tool = AGENT_TOOLS[name] as Tool<unknown, unknown, ToolContext>;
  if (tool.execute === undefined) throw new Error(`${name} has no execute`);
  return await tool.execute(input, {
    toolCallId: `call-${name}`,
    messages: [],
    context,
    ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
  });
}

export function errorOf(output: unknown): ToolError["error"] | null {
  return typeof output === "object" && output !== null && "error" in output
    ? (output as ToolError).error
    : null;
}

/** `rg` is required (R7): the search tests fail with this message rather than being skipped. */
export function requireRipgrep(): void {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
  } catch {
    throw new Error(
      "ripgrep (rg) must be on PATH for the search_files tests (R7): install it, or run the tests in the development container (node scripts/container.mjs pnpm test)",
    );
  }
}
