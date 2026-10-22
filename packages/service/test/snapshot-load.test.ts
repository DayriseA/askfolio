// Snapshot loading at startup (docs/05-agent-runtime.md §10, docs/04 §3.3, docs/02 §5.3; acceptance
// criteria 3 to 6). POSIX file semantics: fixtures live under os.tmpdir().
import { constants } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { HealthResponseSchema } from "@askfolio/shared";
import { fixtureProjects, READ_FLAGS, writeFixtureSnapshot } from "@askfolio/shared/node";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSnapshot } from "../src/snapshot/load.js";
import {
  ALLOWED_ORIGIN,
  bearer,
  devEnv,
  fixtureSnapshot,
  send,
  startedService,
  startTestService,
  TEST_SESSION_SECRET,
  tempDir,
} from "./helpers.js";

// Every file-system entry point the loader could write or watch through, wrapped to record calls.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const wrapped = {
    ...actual,
    open: vi.fn(actual.open),
    watch: vi.fn(actual.watch),
    writeFile: vi.fn(actual.writeFile),
    appendFile: vi.fn(actual.appendFile),
    mkdir: vi.fn(actual.mkdir),
    rm: vi.fn(actual.rm),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
    chmod: vi.fn(actual.chmod),
    copyFile: vi.fn(actual.copyFile),
    truncate: vi.fn(actual.truncate),
    utimes: vi.fn(actual.utimes),
    symlink: vi.fn(actual.symlink),
    rmdir: vi.fn(actual.rmdir),
  };
  return { ...wrapped, default: wrapped };
});
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const wrapped = {
    ...actual,
    watch: vi.fn(actual.watch),
    watchFile: vi.fn(actual.watchFile),
    openSync: vi.fn(actual.openSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
  return { ...wrapped, default: wrapped };
});

const fs = await import("node:fs");

const WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_RDWR |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_APPEND;

/** The wrapped functions that write, rename or remove. */
const writeSpies = () => [
  fsPromises.writeFile,
  fsPromises.appendFile,
  fsPromises.mkdir,
  fsPromises.rm,
  fsPromises.rename,
  fsPromises.unlink,
  fsPromises.chmod,
  fsPromises.copyFile,
  fsPromises.truncate,
  fsPromises.utimes,
  fsPromises.symlink,
  fsPromises.rmdir,
];

function resetSpies(): void {
  vi.mocked(fsPromises.open).mockClear();
  vi.mocked(fsPromises.watch).mockClear();
  for (const spy of writeSpies()) vi.mocked(spy).mockClear();
  vi.mocked(fs.watch).mockClear();
  vi.mocked(fs.watchFile).mockClear();
  vi.mocked(fs.openSync).mockClear();
  vi.mocked(fs.writeFileSync).mockClear();
}

function expectNoWriteNorWatch(): void {
  const opens = vi.mocked(fsPromises.open).mock.calls;
  expect(opens.length).toBeGreaterThan(0);
  for (const [, flags] of opens) {
    if (typeof flags === "number") expect(flags & WRITE_FLAGS).toBe(0);
    else expect(flags === undefined || flags === "r").toBe(true);
  }
  for (const spy of writeSpies()) expect(vi.mocked(spy)).not.toHaveBeenCalled();
  expect(vi.mocked(fsPromises.watch)).not.toHaveBeenCalled();
  expect(vi.mocked(fs.watch)).not.toHaveBeenCalled();
  expect(vi.mocked(fs.watchFile)).not.toHaveBeenCalled();
  expect(vi.mocked(fs.openSync)).not.toHaveBeenCalled();
  expect(vi.mocked(fs.writeFileSync)).not.toHaveBeenCalled();
}

beforeEach(() => resetSpies());

describe("loadSnapshot", () => {
  it("builds an immutable SnapshotVersion from a valid snapshot", async () => {
    const { dir, version } = await fixtureSnapshot({ withPrivate: true });
    const result = await loadSnapshot(dir);
    if (result.status !== "loaded") throw new Error(`not loaded: ${result.status}`);
    const { snapshot } = result;
    expect(snapshot.name).toBe(version);
    expect(snapshot.dir).toBe(dir);
    expect(snapshot.manifest.formatVersion).toBe(1);
    expect([...snapshot.tiers]).toEqual([
      ["demo-public", "public"],
      ["demo-private", "private"],
      ["demo-summary", "summary-only"],
    ]);
    expect(snapshot.index).toContain("demo-public");
    expect(snapshot.scopeBlockCache.size).toBe(0);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.manifest)).toBe(true);
    expect(Object.isFrozen(snapshot.manifest.projects[0])).toBe(true);
  });

  it("reports an absent and an empty directory", async () => {
    const parent = await tempDir();
    expect((await loadSnapshot(join(parent, "missing"))).status).toBe("absent");
    expect((await loadSnapshot(parent)).status).toBe("empty");
  });

  it("works on a read-only snapshot and opens nothing for writing", async () => {
    expect(process.getuid?.()).not.toBe(0); // as root, the 0444/0555 modes would not bind
    const { dir, version } = await fixtureSnapshot({ readOnly: true });
    const stats = await fsPromises.stat(join(dir, "manifest.json"));
    expect(stats.mode & 0o777).toBe(0o444);
    expect((await fsPromises.stat(dir)).mode & 0o777).toBe(0o555);
    resetSpies();
    const result = await loadSnapshot(dir);
    expect(result.status).toBe("loaded");
    if (result.status === "loaded") expect(result.snapshot.name).toBe(version);
    expectNoWriteNorWatch();
  });

  it("refuses a snapshot with a symbolic link, without following it", async () => {
    const { dir } = await fixtureSnapshot();
    const target = join(await tempDir(), "outside.txt");
    await fsPromises.writeFile(target, "outside content");
    await fsPromises.symlink(target, join(dir, "projects", "demo-public", "files", "link.ts"));
    resetSpies();
    const result = await loadSnapshot(dir);
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") {
      expect(result.violations.some((violation) => violation.rule === 8)).toBe(true);
    }
    // Every file is opened with O_NOFOLLOW (Linux defines it), so a link is never followed:
    // opening the link with the loader's flags fails with ELOOP.
    expect(constants.O_NOFOLLOW).toBeGreaterThan(0);
    const opens = vi.mocked(fsPromises.open).mock.calls;
    expect(opens.length).toBeGreaterThan(0);
    for (const [, flags] of opens) {
      expect(typeof flags).toBe("number");
      expect((flags as number) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    }
    const link = join(dir, "projects", "demo-public", "files", "link.ts");
    await expect(fsPromises.open(link, READ_FLAGS)).rejects.toMatchObject({ code: "ELOOP" });
  });

  it("refuses an unsupported formatVersion and invalid content", async () => {
    const unsupported = await fixtureSnapshot();
    const manifestPath = join(unsupported.dir, "manifest.json");
    const manifest = JSON.parse(await fsPromises.readFile(manifestPath, "utf8")) as object;
    await fsPromises.writeFile(manifestPath, JSON.stringify({ ...manifest, formatVersion: 2 }));
    const first = await loadSnapshot(unsupported.dir);
    expect(first.status).toBe("invalid");
    if (first.status === "invalid") expect(first.violations[0]?.rule).toBe(1);

    const extra = await fixtureSnapshot();
    await fsPromises.writeFile(join(extra.dir, "notes.txt"), "stray");
    const second = await loadSnapshot(extra.dir);
    expect(second.status).toBe("invalid");
    if (second.status === "invalid") expect(second.violations[0]?.rule).toBe(2);
  });
});

describe("startup", () => {
  it("loads the snapshot once: a change after startup is seen only after a restart", async () => {
    const { dir, version } = await fixtureSnapshot({ builtAt: "2026-10-20T15:12:00Z" });
    const first = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    const healthOf = async (port: number) =>
      HealthResponseSchema.parse(JSON.parse((await send(port)).body)).snapshot;
    expect(await healthOf(first.service.port)).toEqual({ version, formatVersion: 1 });

    // Replace the snapshot with a newer build in place.
    await fsPromises.rm(dir, { recursive: true });
    const newer = await writeFixtureSnapshot(dir, {
      projects: fixtureProjects(),
      builtAt: "2026-10-22T09:00:00Z",
    });
    expect(await healthOf(first.service.port)).toEqual({ version, formatVersion: 1 });

    await first.service.shutdown("restart");
    resetSpies();
    const second = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    expect(await healthOf(second.service.port)).toEqual({
      version: newer.version,
      formatVersion: 1,
    });
    expect(vi.mocked(fs.watch)).not.toHaveBeenCalled();
    expect(vi.mocked(fsPromises.watch)).not.toHaveBeenCalled();
  });

  it("starts without a snapshot when it is invalid, logs the error and keeps the generic checks", async () => {
    const { dir } = await fixtureSnapshot();
    const manifestPath = join(dir, "manifest.json");
    const manifest = JSON.parse(await fsPromises.readFile(manifestPath, "utf8")) as object;
    await fsPromises.writeFile(manifestPath, JSON.stringify({ ...manifest, formatVersion: 7 }));
    const { service, log } = await startedService(
      devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir, ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET }),
    );
    expect(service.snapshot).toBeNull();
    const [logged] = log.events("snapshot_invalid");
    expect(logged?.level).toBe("error");
    expect(JSON.stringify(logged?.violations)).toContain("formatVersion");

    const health = HealthResponseSchema.parse(JSON.parse((await send(service.port)).body));
    expect(health.snapshot).toBeNull();

    const post = (headers: Record<string, string>) =>
      send(service.port, {
        method: "POST",
        path: "/v1/chat",
        headers,
        body: JSON.stringify({ scope: "all", message: "hi" }),
      });
    expect((await post({ "Content-Type": "application/json" })).status).toBe(403);
    expect((await post({ Origin: ALLOWED_ORIGIN, "Content-Type": "text/plain" })).status).toBe(415);
    const stub = await post({
      Origin: ALLOWED_ORIGIN,
      "Content-Type": "application/json",
      ...bearer(TEST_SESSION_SECRET, Date.now()),
    });
    expect(stub.status).toBe(503);
    expect(JSON.parse(stub.body)).toEqual({
      error: { code: "service_unavailable", message: expect.any(String) },
    });
  });

  it("exits 1 when the snapshot has a private project and no judge key", async () => {
    const { dir } = await fixtureSnapshot({ withPrivate: true, readOnly: true });
    const { result, log } = await startTestService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    expect(result).toEqual({ ok: false, exitCode: 1 });
    const [logged] = log.events("snapshot_requires_judge_key");
    expect(logged?.level).toBe("error");
    expect(logged?.privateProjects).toEqual(["demo-private"]);
    expect(String(logged?.msg)).toContain("ASKFOLIO_JUDGE_API_KEY");
    expect(String(logged?.msg)).toContain("docs/02 §5.3");
    expect(log.events("listening")).toEqual([]);
  });

  it("starts with a private project when the judge key is configured", async () => {
    const { dir, version } = await fixtureSnapshot({ withPrivate: true, readOnly: true });
    const { service } = await startedService(
      devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir, ASKFOLIO_JUDGE_API_KEY: "sk-judge-test-0123456789" }),
    );
    expect(service.snapshot?.name).toBe(version);
    expect(service.snapshot?.tiers.get("demo-private")).toBe("private");
  });

  it("logs an absent snapshot as a warning and starts", async () => {
    const parent = await tempDir();
    const { service, log } = await startedService(
      devEnv({ ASKFOLIO_SNAPSHOT_DIR: join(parent, "none") }),
    );
    expect(service.snapshot).toBeNull();
    expect(log.events("snapshot_absent")[0]?.level).toBe("warn");
  });

  it("logs an unreadable snapshot directory and starts without a snapshot", async () => {
    expect(process.getuid?.()).not.toBe(0);
    const { dir } = await fixtureSnapshot();
    await fsPromises.chmod(join(dir, "projects"), 0o000);
    const { service, log } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    expect(service.snapshot).toBeNull();
    expect(log.events("snapshot_unreadable")[0]?.errorCode).toBe("EACCES");
  });
});
