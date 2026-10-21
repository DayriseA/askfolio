import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { sha256File, treeHash, treeHashOf } from "../src/node/index.js";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function tree(files: [string, string | Buffer][], dirs: string[] = []): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "askfolio-tree-"));
  roots.push(root);
  for (const dir of dirs) await mkdir(join(root, dir), { recursive: true });
  for (const [path, content] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

const THREE_FILES: [string, string][] = [
  ["README.md", "# Demo\n"],
  ["src/index.ts", "export const answer = 42;\n"],
  ["src/lib/util.ts", "export function id<T>(x: T): T {\n  return x;\n}\n"],
];

describe("treeHash (docs/04 §2)", () => {
  test("golden: the hash of a fixed three-file tree", async () => {
    const root = await tree(THREE_FILES);
    // Computed by hand from the definition: `<posix path>\0<sha256>\n`, sorted, concatenated.
    const lines = THREE_FILES.map(([path, content]) => `${path}\0${sha256(content)}\n`).sort();
    expect(await treeHash(root)).toBe(sha256(lines.join("")));
    // Pinned; also obtained with coreutils: `printf '<path>\0<sha256>\n' … | sha256sum`.
    expect(await treeHash(root)).toBe(
      "708f6cf11fae851fa05e4acf36af85023be90a0ba135a2d605fab2b1af43384a",
    );
  });

  test("independent of file creation order", async () => {
    const a = await tree(THREE_FILES);
    const b = await tree([...THREE_FILES].reverse());
    expect(await treeHash(a)).toBe(await treeHash(b));
  });

  test("independent of directory entries, empty directories included", async () => {
    const a = await tree(THREE_FILES);
    const b = await tree(THREE_FILES, ["empty", "src/lib/deeper/still-empty"]);
    expect(await treeHash(a)).toBe(await treeHash(b));
  });

  test("changes when one byte of one file changes", async () => {
    const a = await tree(THREE_FILES);
    const changed = THREE_FILES.map(([path, content]): [string, string] =>
      path === "src/index.ts" ? [path, content.replace("42", "43")] : [path, content],
    );
    const b = await tree(changed);
    expect(await treeHash(a)).not.toBe(await treeHash(b));
  });

  test("changes when a file moves", async () => {
    const a = await tree([["a/x.txt", "x"]]);
    const b = await tree([["b/x.txt", "x"]]);
    expect(await treeHash(a)).not.toBe(await treeHash(b));
  });

  test("lines are sorted by byte order, not by locale or code units", async () => {
    // "Z" (0x5a) < "a" (0x61) < "é" (0xc3 0xa9) in UTF-8 byte order.
    const files: [string, string][] = [
      ["é.txt", "1"],
      ["a.txt", "2"],
      ["Z.txt", "3"],
      ["a/b.txt", "4"],
    ];
    const root = await tree(files);
    const lines = files
      .map(([path, content]) => Buffer.from(`${path}\0${sha256(content)}\n`))
      .sort(Buffer.compare);
    expect(await treeHash(root)).toBe(sha256(Buffer.concat(lines)));
  });

  test("an empty tree hashes the empty string", async () => {
    expect(await treeHash(await tree([], ["a/b"]))).toBe(sha256(""));
    expect(treeHashOf([])).toBe(sha256(""));
  });

  test("treeHashOf accepts string and byte paths in any order", () => {
    const files = THREE_FILES.map(([path, content]) => ({ path, sha256: sha256(content) }));
    const bytes = files.map((file) => ({ ...file, path: Buffer.from(file.path) }));
    expect(treeHashOf(files)).toBe(treeHashOf([...bytes].reverse()));
  });

  test("symbolic links are not followed and not hashed", async (context) => {
    const root = await tree(THREE_FILES);
    const before = await treeHash(root);
    try {
      await symlink("README.md", join(root, "link.md"));
      await symlink("src", join(root, "src-link"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    expect(await treeHash(root)).toBe(before);
  });
});

describe("sha256File", () => {
  test("equals the SHA-256 of the content, streamed for large files", async () => {
    const large = Buffer.alloc(5 * 1024 * 1024 + 7, 0x61);
    const root = await tree([
      ["empty", ""],
      ["large.bin", large],
    ]);
    expect(await sha256File(join(root, "empty"))).toBe(sha256(""));
    expect(await sha256File(join(root, "large.bin"))).toBe(sha256(large));
  });

  test("refuses a symbolic link", async (context) => {
    const root = await tree([["target.txt", "x"]]);
    try {
      await symlink("target.txt", join(root, "link.txt"));
    } catch (error) {
      console.warn(`symlink test skipped: ${(error as Error).message}`);
      context.skip();
    }
    if (process.platform === "win32") context.skip();
    await expect(sha256File(join(root, "link.txt"))).rejects.toThrow();
  });
});
