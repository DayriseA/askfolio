// Packaging (docs/04-snapshot-and-manifest.md §9.1, task 12 criteria 2 and 3): the archive is
// reproducible and carries only regular files and directories with fixed metadata; the outgoing
// directory holds exactly the archive, the Dockerfile and push.json; a summary-only project
// contributes no `files/`.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PushDescriptorSchema } from "@askfolio/shared";
import { type FixtureProject, fixtureProjects, treeHash, treeHashOf } from "@askfolio/shared/node";
import { extract, type Header } from "tar-stream";
import { describe, expect, test } from "vitest";
import { Output } from "../../src/output.js";
import { renderDockerfile } from "../../src/push/dockerfile.js";
import { checkArchivedContent, newPushId, packageSnapshot } from "../../src/push/package.js";
import { writeSnapshotTar } from "../../src/push/tar.js";
import { pushWorkspace } from "./fixture.js";

const quiet = new Output({
  json: true,
  verbose: false,
  stdout: { write: () => true },
  stderr: { write: () => true },
});

type TarEntry = { header: Header; content: Buffer };

async function readTar(bytes: Buffer): Promise<TarEntry[]> {
  const entries: TarEntry[] = [];
  const reader = extract();
  reader.on("entry", (header, stream, next) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(chunk as Buffer));
    stream.on("end", () => {
      entries.push({ header, content: Buffer.concat(chunks) });
      next();
    });
    stream.resume();
  });
  await pipeline(Readable.from([bytes]), reader);
  return entries;
}

function sink(): { stream: Writable; bytes: () => Buffer } {
  const chunks: Buffer[] = [];
  return {
    stream: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    }),
    bytes: () => Buffer.concat(chunks),
  };
}

const LONG_PATH = `${"deep/".repeat(30)}${"n".repeat(60)}.ts`;
const projects: FixtureProject[] = [
  ...fixtureProjects({ withPrivate: true }),
  {
    id: "unusual-names",
    title: "Unusual names",
    tier: "public",
    oneLiner: "A project whose paths need the PAX extension.",
    files: {
      [LONG_PATH]: "export const deep = 1;\n",
      "src/café-ünïcode.ts": "export const name = 'é';\n",
      "a-b.ts": "export const ab = 1;\n",
      "a/b.ts": "export const aSlashB = 1;\n",
    },
  },
];

describe("snapshot.tar", () => {
  test("is byte-identical for the same snapshot, with sorted entries and fixed metadata", async () => {
    const ws = await pushWorkspace(projects);
    const first = sink();
    const second = sink();
    const result = await writeSnapshotTar(ws.paths.snapshotDir, first.stream);
    await writeSnapshotTar(ws.paths.snapshotDir, second.stream);
    expect(first.bytes().equals(second.bytes())).toBe(true);
    expect(result.bytes).toBe(first.bytes().length);
    expect(result.sha256).toBe(createHash("sha256").update(first.bytes()).digest("hex"));

    const entries = await readTar(first.bytes());
    const names = entries.map((entry) => entry.header.name);
    const keys = names.map((name) => Buffer.from(name.replace(/\/$/, "")));
    expect([...keys].sort(Buffer.compare)).toEqual(keys);
    for (const { header } of entries) {
      expect(["file", "directory"]).toContain(header.type);
      expect(header.mode).toBe(header.type === "file" ? 0o444 : 0o555);
      expect(header.uid).toBe(0);
      expect(header.gid).toBe(0);
      expect(header.uname ?? "").toBe("");
      expect(header.gname ?? "").toBe("");
      expect(header.mtime?.getTime()).toBe(0);
      expect(header.name.startsWith("/")).toBe(false);
      expect(header.name.split("/")).not.toContain("..");
      if (header.type === "directory") expect(header.name.endsWith("/")).toBe(true);
    }
    expect(names).toContain(`projects/unusual-names/files/${LONG_PATH}`);
    expect(names).toContain("projects/unusual-names/files/src/café-ünïcode.ts");

    // The archive holds exactly the snapshot: same tree hash once extracted.
    const files = entries
      .filter((entry) => entry.header.type === "file")
      .map((entry) => ({
        path: entry.header.name,
        sha256: createHash("sha256").update(entry.content).digest("hex"),
      }));
    expect(treeHashOf(files)).toBe(await treeHash(ws.paths.snapshotDir));
  });

  test("a summary-only project contributes no files/ entry", async () => {
    const ws = await pushWorkspace();
    const out = sink();
    await writeSnapshotTar(ws.paths.snapshotDir, out.stream);
    const names = (await readTar(out.bytes())).map((entry) => entry.header.name);
    expect(names).toContain("projects/demo-summary/CARD.md");
    expect(names.filter((name) => name.startsWith("projects/demo-summary/"))).toEqual([
      "projects/demo-summary/",
      "projects/demo-summary/CARD.md",
      "projects/demo-summary/meta.json",
    ]);
    expect(names).toContain("projects/demo-private/files/");
  });

  test("archived content that differs from the validated snapshot is refused", async () => {
    const ws = await pushWorkspace();
    const out = sink();
    const result = await writeSnapshotTar(ws.paths.snapshotDir, out.stream);
    const manifestSha256 = createHash("sha256")
      .update(await readFile(join(ws.paths.snapshotDir, "manifest.json")))
      .digest("hex");
    expect(() => checkArchivedContent(result.files, ws.manifest, manifestSha256)).not.toThrow();
    const tampered = result.files.map((file) =>
      file.path === "projects/demo-public/CARD.md" ? { ...file, sha256: "0".repeat(64) } : file,
    );
    expect(() => checkArchivedContent(tampered, ws.manifest, manifestSha256)).toThrow(
      /projects\/demo-public/,
    );
  });
});

describe("outgoing directory", () => {
  test("holds exactly snapshot.tar, the three-instruction Dockerfile and a valid push.json", async () => {
    const ws = await pushWorkspace();
    const now = new Date("2026-10-22T08:30:15.123Z");
    const pushId = newPushId(now);
    expect(pushId).toMatch(/^20261022T083015Z-[0-9a-f]{8}$/);
    const manifestSha256 = createHash("sha256")
      .update(await readFile(join(ws.paths.snapshotDir, "manifest.json")))
      .digest("hex");
    const packaged = await packageSnapshot({
      paths: ws.paths,
      pushId,
      now,
      manifest: ws.manifest,
      manifestSha256,
      baseImage: "askfolio:9.9.9",
      output: quiet,
    });
    expect(packaged.dir).toBe(join(ws.paths.stateDir, "outgoing", pushId));
    expect((await readdir(packaged.dir)).sort()).toEqual([
      "Dockerfile",
      "push.json",
      "snapshot.tar",
    ]);
    expect(await readFile(join(packaged.dir, "Dockerfile"), "utf8")).toBe(
      [
        "FROM askfolio:9.9.9",
        "ADD snapshot.tar /snapshot/",
        `LABEL io.askfolio.snapshot-version="${ws.version}" io.askfolio.push-id="${pushId}"`,
        "",
      ].join("\n"),
    );
    const tar = await readFile(join(packaged.dir, "snapshot.tar"));
    const descriptor = PushDescriptorSchema.parse(
      JSON.parse(await readFile(join(packaged.dir, "push.json"), "utf8")),
    );
    expect(descriptor).toEqual(packaged.descriptor);
    expect(descriptor.tarSha256).toBe(createHash("sha256").update(tar).digest("hex"));
    expect(descriptor.tarBytes).toBe(tar.length);
    expect(descriptor.snapshotVersion).toBe(ws.version);
    expect(descriptor.manifestSha256).toBe(manifestSha256);
    expect(descriptor.baseImage).toBe("askfolio:9.9.9");

    // A second packaging of the same snapshot gives the same archive.
    const again = await packageSnapshot({
      paths: ws.paths,
      pushId: newPushId(now),
      now,
      manifest: ws.manifest,
      manifestSha256,
      baseImage: "askfolio:9.9.9",
      output: quiet,
    });
    expect((await readFile(join(again.dir, "snapshot.tar"))).equals(tar)).toBe(true);
  });

  test("a file changed after validation fails the packaging and leaves no archive", async () => {
    const ws = await pushWorkspace();
    await writeFile(
      join(ws.paths.snapshotDir, "projects", "demo-public", "CARD.md"),
      "# changed\n",
    );
    const manifestSha256 = createHash("sha256")
      .update(await readFile(join(ws.paths.snapshotDir, "manifest.json")))
      .digest("hex");
    const pushId = newPushId(new Date());
    await expect(
      packageSnapshot({
        paths: ws.paths,
        pushId,
        now: new Date(),
        manifest: ws.manifest,
        manifestSha256,
        baseImage: "askfolio:9.9.9",
        output: quiet,
      }),
    ).rejects.toMatchObject({ code: "snapshot_invalid" });
    expect(await readdir(join(ws.paths.stateDir, "outgoing", pushId))).toEqual([]);
  });

  test("the Dockerfile refuses values that could add an instruction", () => {
    expect(() =>
      renderDockerfile("askfolio:1\nRUN id", "20261020T151200Z", "20261020T151200Z-0123abcd"),
    ).toThrow();
    expect(() =>
      renderDockerfile(
        "ghcr.io/jane/askfolio:1.0.0@sha256:abc",
        "20261020T151200Z",
        "20261020T151200Z-0123abcd",
      ),
    ).not.toThrow();
  });
});
