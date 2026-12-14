// Temporary directories under os.tmpdir() (POSIX file semantics) that a test may make read-only,
// as the owner image is, and that are removed all the same.
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Files 0444, directories 0555, as in the owner image (docs/02 §5.3). */
export async function makeReadOnly(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeReadOnly(path);
    else await chmod(path, 0o444);
  }
  await chmod(dir, 0o555);
}

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else if (entry.isFile()) await chmod(path, 0o644);
  }
}

/**
 * A maker of new directories named `prefix…` under os.tmpdir(). `removeAfter` is the Vitest hook
 * (`afterEach` or `afterAll`) after which every directory made so far is removed, read-only
 * parts made writable first; call this at the top level of a test module.
 */
export function temporaryDirectories(
  prefix: string,
  removeAfter: (cleanup: () => Promise<void>) => void,
): () => Promise<string> {
  const dirs: string[] = [];
  removeAfter(async () => {
    for (const dir of dirs.splice(0)) {
      await makeWritable(dir).catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  });
  return async () => {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
}
