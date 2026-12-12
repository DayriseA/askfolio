// The owner workspace (docs/07-maintainer-cli.md §1.1, §1.4): discovery of the root, the paths the
// CLI owns, and the workspace lock `.askfolio/.busy`, which keeps two CLI processes from writing
// the same workspace at once (exit 12, `workspace_busy`).
import { statSync } from "node:fs";
import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CliError } from "./errors.js";
import type { Output } from "./output.js";

export const CONFIG_FILE = "askfolio.yaml";
export const STATE_DIR = ".askfolio";

/** Absolute paths of a workspace (docs/07 §1.4). */
export type WorkspacePaths = {
  readonly root: string;
  readonly config: string;
  readonly stateDir: string;
  readonly lockFile: string;
  readonly busy: string;
  readonly cacheDir: string;
  readonly workDir: string;
  readonly reportsDir: string;
  readonly snapshotDir: string;
  /** `.askfolio/cards/`: the prepared directories of cards written by a local agent. */
  readonly cardsDir: string;
  /** `.askfolio/evals/`: the grading directories of `askfolio eval` (D10). */
  readonly evalsDir: string;
};

export function workspacePaths(root: string): WorkspacePaths {
  const stateDir = join(root, STATE_DIR);
  return {
    root,
    config: join(root, CONFIG_FILE),
    stateDir,
    lockFile: join(stateDir, "lock.json"),
    busy: join(stateDir, ".busy"),
    cacheDir: join(stateDir, "cache"),
    workDir: join(stateDir, "work"),
    reportsDir: join(stateDir, "reports"),
    snapshotDir: join(stateDir, "snapshot"),
    cardsDir: join(stateDir, "cards"),
    evalsDir: join(stateDir, "evals"),
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The workspace root: `--workspace` when given (it must contain `askfolio.yaml`), else the nearest
 * ancestor of `cwd`, `cwd` included, that contains `askfolio.yaml`.
 */
export function findWorkspace(cwd: string, flag: string | undefined): WorkspacePaths {
  if (flag !== undefined) {
    const root = resolve(cwd, flag);
    if (!isFile(join(root, CONFIG_FILE))) {
      throw new CliError(
        "workspace_not_found",
        `no ${CONFIG_FILE} in ${root}; run askfolio init there or pass the right --workspace`,
      );
    }
    return workspacePaths(root);
  }
  let dir = resolve(cwd);
  for (;;) {
    if (isFile(join(dir, CONFIG_FILE))) return workspacePaths(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new CliError(
    "workspace_not_found",
    `no ${CONFIG_FILE} in ${resolve(cwd)} or any parent directory; cd into the workspace or pass --workspace`,
  );
}

// Workspace lock.

/** Content of `.askfolio/.busy`. */
type BusyRecord = { pid: number; startedAt: string; command: string };

/**
 * Age after which a `.busy` file that cannot be parsed is considered stale: its writer creates and
 * fills it in one call, so an unreadable file older than this was left by a crash.
 */
export const UNREADABLE_BUSY_STALE_MS = 10_000;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseBusy(text: string): BusyRecord | null {
  try {
    const value = JSON.parse(text) as Partial<BusyRecord>;
    if (typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 0) {
      return {
        pid: value.pid,
        startedAt: String(value.startedAt ?? "unknown"),
        command: String(value.command ?? "unknown"),
      };
    }
  } catch {
    // Fall through: unreadable.
  }
  return null;
}

/** A held workspace lock; `release` removes `.busy` if it is still this process's. */
export type WorkspaceLock = { release(): Promise<void> };

/**
 * Takes the workspace lock: creates `.askfolio/.busy` exclusively with this process's pid and start
 * time. A lock whose pid is no longer running is stale and taken over once; a live one fails with
 * `workspace_busy` (exit 12).
 */
export async function acquireWorkspaceLock(
  paths: WorkspacePaths,
  command: string,
  now: Date,
  output: Output,
): Promise<WorkspaceLock> {
  await mkdir(paths.stateDir, { recursive: true });
  const record: BusyRecord = { pid: process.pid, startedAt: now.toISOString(), command };
  const content = `${JSON.stringify(record)}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(paths.busy, "wx");
      try {
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
      output.debug(`workspace lock taken: ${paths.busy}`);
      return {
        async release() {
          try {
            if ((await readFile(paths.busy, "utf8")) === content) await unlink(paths.busy);
          } catch {
            // Already gone.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    const holder = await readHolder(paths.busy);
    if (holder === "gone") continue;
    if (holder === "stale") {
      output.warn(`removing stale workspace lock ${STATE_DIR}/.busy (its process is not running)`);
      await unlink(paths.busy).catch(() => undefined);
      continue;
    }
    throw busyError(holder);
  }
  throw busyError("unreadable");
}

function busyError(holder: BusyRecord | "unreadable"): CliError {
  return new CliError(
    "workspace_busy",
    holder === "unreadable"
      ? `another askfolio process holds ${STATE_DIR}/.busy; wait for it to finish`
      : `another askfolio process (pid ${holder.pid}, ${holder.command}, started ${holder.startedAt}) holds ${STATE_DIR}/.busy; wait for it to finish`,
  );
}

/**
 * Fails with `workspace_busy` (exit 12) while another process holds the workspace lock, without
 * taking it: for a command that only reads what the locking commands write (`card check`, which
 * one agent per card may run in parallel, docs/07 §2.10). A lock whose process is gone does not
 * count; the next command that takes the lock removes it.
 */
export async function refuseWhileBusy(paths: WorkspacePaths): Promise<void> {
  const holder = await readHolder(paths.busy);
  if (holder !== "gone" && holder !== "stale") throw busyError(holder);
}

async function readHolder(path: string): Promise<BusyRecord | "stale" | "unreadable" | "gone"> {
  let text: string;
  let mtimeMs: number;
  try {
    text = await readFile(path, "utf8");
    mtimeMs = (await stat(path)).mtimeMs;
  } catch {
    return "gone";
  }
  const record = parseBusy(text);
  if (record === null) {
    return Date.now() - mtimeMs > UNREADABLE_BUSY_STALE_MS ? "stale" : "unreadable";
  }
  if (record.pid === process.pid) return record; // held by this very process: busy
  return isAlive(record.pid) ? record : "stale";
}

/** Runs `body` under the workspace lock, released in `finally`. */
export async function withWorkspaceLock<T>(
  paths: WorkspacePaths,
  command: string,
  now: Date,
  output: Output,
  body: () => Promise<T>,
): Promise<T> {
  const lock = await acquireWorkspaceLock(paths, command, now, output);
  try {
    return await body();
  } finally {
    await lock.release();
  }
}
