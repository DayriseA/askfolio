// The `fly:` target with fake runners (docs/07-maintainer-cli.md §2.6, task 12 criteria 3, 5, 6
// and 7): the exact sequence docker image inspect → fly auth whoami → convex deploy → fly deploy
// (the login check of docs/07 §1.3 before anything is deployed, task 28), the environment
// passed through unchanged, the working directories, every failing step (exit 9 naming it,
// push-state.json untouched, outgoing directory kept), the version check, the health check, and
// `--dry-run`, which runs no step at all.
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { cliVersion } from "../../src/version.js";
import { testEnv } from "../helpers.js";
import {
  callName,
  errorCode,
  FakeRunner,
  type PushWorkspace,
  pushWorkspace,
  runCli,
} from "./fixture.js";

const APP = "jane-askfolio";
const SECRET = "prod:jane-askfolio|secret-deploy-key-value";

const statePackageDir = dirname(
  createRequire(import.meta.url).resolve("@askfolio/state/package.json"),
);

async function flyWorkspace(): Promise<PushWorkspace> {
  const ws = await pushWorkspace();
  await writeFile(join(ws.root, "fly.toml"), `app = "${APP}"\nprimary_region = "cdg"\n`);
  return ws;
}

async function pushFly(
  ws: PushWorkspace,
  runner: FakeRunner,
  options: {
    readonly extra?: string[];
    readonly env?: Record<string, string>;
    readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  } = {},
) {
  const env = options.env ?? (await testEnv({ CONVEX_DEPLOY_KEY: SECRET }));
  const result = await runCli(["push", "--target", `fly:${APP}`, ...(options.extra ?? [])], {
    cwd: ws.root,
    env,
    services: { runner: runner.run, ...(options.fetch ? { fetch: options.fetch } : {}) },
  });
  return { ...result, env };
}

const pushStatePath = (ws: PushWorkspace) => join(ws.paths.stateDir, "push-state.json");
const outgoingDirs = async (ws: PushWorkspace) =>
  existsSync(join(ws.paths.stateDir, "outgoing"))
    ? await readdir(join(ws.paths.stateDir, "outgoing"))
    : [];

function health(version: string | null, state = "ok"): Response {
  return new Response(
    JSON.stringify({
      version: "0.1.0",
      snapshot: version === null ? null : { version, formatVersion: 1 },
      budget: "ok",
      state,
      turnstileSiteKey: "1x00000000000000000000AA",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("push --target fly:<app>", () => {
  test("runs docker image inspect, convex deploy, then the exact fly deploy, and records the push", async () => {
    const ws = await flyWorkspace();
    const runner = new FakeRunner();
    const { code, stdout, stderr, env } = await pushFly(ws, runner);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(runner.names()).toEqual(["docker", "whoami", "convex", "fly"]);

    const [docker, whoami, convex, fly] = runner.calls;
    expect(docker?.args).toEqual([
      "image",
      "inspect",
      "--format",
      "{{json .Config.Labels}}",
      `askfolio:${cliVersion()}`,
    ]);
    // The flyctl login is checked before anything is deployed; its output is captured, not shown.
    expect(whoami?.command).toBe("fly");
    expect(whoami?.args).toEqual(["auth", "whoami", "--json"]);
    expect(whoami?.stream).toBeNull();

    expect(convex?.command).toBe(process.execPath);
    expect(convex?.args.slice(1)).toEqual(["deploy", "--codegen", "disable"]);
    expect(convex?.args[0]).toMatch(/convex[\\/]bin[\\/]main\.js$/);
    expect(convex?.cwd).toBe(statePackageDir);
    expect(existsSync(join(statePackageDir, "convex"))).toBe(true);

    const state = JSON.parse(await readFile(pushStatePath(ws), "utf8"));
    const entry = state[`fly:${APP}`];
    const pushId: string = entry.pushId;
    const outgoing = join(ws.paths.stateDir, "outgoing", pushId);
    expect(fly?.command).toBe("fly");
    expect(fly?.args).toEqual([
      "deploy",
      outgoing,
      "--app",
      APP,
      "--config",
      join(ws.root, "fly.toml"),
      "--dockerfile",
      join(outgoing, "Dockerfile"),
      "--local-only",
      "--image-label",
      pushId,
      "--ha=false",
    ]);
    // The build context is the outgoing directory, which holds exactly the three files.
    expect(fly?.cwd).toBe(outgoing);
    expect(fly?.outgoingFiles).toEqual(["Dockerfile", "push.json", "snapshot.tar"]);

    // Every step gets the owner's environment as is: CONVEX_DEPLOY_KEY passes through unread.
    for (const call of runner.calls) expect(call.env).toBe(env);
    expect(stdout).not.toContain(SECRET);

    expect(entry).toMatchObject({
      snapshotVersion: ws.version,
      baseImage: `askfolio:${cliVersion()}`,
      image: `registry.fly.io/${APP}:${pushId}`,
    });
    expect(entry.projects).toEqual(
      Object.fromEntries(ws.manifest.projects.map((project) => [project.id, project.dirHash])),
    );
    // The image holds the archive; the Dockerfile and push.json stay as the record.
    expect((await readdir(outgoing)).sort()).toEqual(["Dockerfile", "push.json"]);

    expect(stdout).toContain(
      `Target fly:${APP}   base image askfolio:${cliVersion()}   snapshot ${ws.version}`,
    );
    expect(stdout).toMatch(/Packaging snapshot\.tar… [\d.]+ KiB/);
    expect(stdout).toMatch(/Deploying state functions \(convex deploy\)… done \(\d+\.\d s\)/);
    expect(stdout).toMatch(
      /Building and deploying owner image \(fly deploy --local-only\)… done \(\d+\.\d s\)/,
    );

    // Unchanged: nothing to push; --force pushes again with a new push id.
    const again = new FakeRunner();
    const second = await pushFly(ws, again);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("nothing to push");
    expect(again.calls).toEqual([]);
    const forced = await pushFly(ws, again, { extra: ["--force"] });
    expect(forced.code).toBe(0);
    expect(again.names()).toEqual(["docker", "whoami", "convex", "fly"]);
    const after = JSON.parse(await readFile(pushStatePath(ws), "utf8"));
    expect(after[`fly:${APP}`].pushId).not.toBe(pushId);
  });

  test("another base image is a change; --base-image and --fly-config are used as given", async () => {
    const ws = await flyWorkspace();
    expect((await pushFly(ws, new FakeRunner())).code).toBe(0);
    const runner = new FakeRunner();
    const config = join(ws.root, "other.toml");
    await writeFile(config, `app = "${APP}"\n`);
    const result = await pushFly(ws, runner, {
      extra: ["--base-image", "ghcr.io/jane/askfolio:custom", "--fly-config", "other.toml"],
    });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("nothing to push");
    expect(runner.calls[0]?.args.at(-1)).toBe("ghcr.io/jane/askfolio:custom");
    const fly = runner.calls[3];
    expect(fly?.args[fly.args.indexOf("--config") + 1]).toBe(config);
    const dockerfile = await readFile(
      fly?.args[fly.args.indexOf("--dockerfile") + 1] ?? "",
      "utf8",
    );
    expect(dockerfile.split("\n")[0]).toBe("FROM ghcr.io/jane/askfolio:custom");
  });

  test("a version label mismatch exits 10 version_mismatch before any deploy step", async () => {
    const ws = await flyWorkspace();
    for (const labels of [{ "org.opencontainers.image.version": "0.0.1" }, null]) {
      const runner = new FakeRunner();
      runner.labels = labels;
      const result = await pushFly(ws, runner, { extra: ["--json"] });
      expect(result.code).toBe(10);
      expect(errorCode(result.stdout)).toBe("version_mismatch");
      expect(runner.names()).toEqual(["docker"]);
    }
    expect(existsSync(pushStatePath(ws))).toBe(false);
  });

  test.each([
    ["base image", "docker", ["docker"]],
    ["image deploy", "whoami", ["docker", "whoami"]],
    ["state functions", "convex", ["docker", "whoami", "convex"]],
    ["image deploy", "fly", ["docker", "whoami", "convex", "fly"]],
  ] as const)(
    "a failing %s step (%s) exits 9 naming it, records nothing and keeps the outgoing directory",
    async (step, failing, expected) => {
      const ws = await flyWorkspace();
      expect((await pushFly(ws, new FakeRunner())).code).toBe(0);
      const before = await readFile(pushStatePath(ws), "utf8");

      const runner = new FakeRunner();
      runner.respond = (request) =>
        callName(request) === failing
          ? { code: 1, stdout: "", stderr: "boom: it failed\n" }
          : undefined;
      const result = await pushFly(ws, runner, { extra: ["--json", "--force"] });
      expect(result.code).toBe(9);
      expect(errorCode(result.stdout)).toBe("deploy_failed");
      const message = (JSON.parse(result.stdout) as { error: { message: string } }).error.message;
      expect(message).toMatch(new RegExp(`^${step} step failed: `));
      expect(message).toContain("boom: it failed");
      expect(runner.names()).toEqual(expected);
      expect(await readFile(pushStatePath(ws), "utf8")).toBe(before);
      const recorded = JSON.parse(before)[`fly:${APP}`].pushId as string;
      const kept = (await outgoingDirs(ws)).find((dir) => dir !== recorded) ?? "";
      expect((await readdir(join(ws.paths.stateDir, "outgoing", kept))).sort()).toEqual([
        "Dockerfile",
        "push.json",
        "snapshot.tar",
      ]);
    },
  );

  test("missing tools: docker exits 9 at the base image step; fly falls back to flyctl", async () => {
    const ws = await flyWorkspace();
    const noDocker = new FakeRunner();
    noDocker.respond = (request) => (request.command === "docker" ? null : undefined);
    const failed = await pushFly(ws, noDocker, { extra: ["--json"] });
    expect(failed.code).toBe(9);
    expect(failed.stdout).toContain("base image step failed: docker not found on PATH");

    const flyctl = new FakeRunner();
    flyctl.respond = (request) => (request.command === "fly" ? null : undefined);
    const result = await pushFly(ws, flyctl);
    expect(result.code).toBe(0);
    expect(flyctl.calls.map((call) => call.command).slice(-2)).toEqual(["fly", "flyctl"]);
    expect(flyctl.calls.slice(1, 3).map((call) => [call.command, call.args[0]])).toEqual([
      ["fly", "auth"],
      ["flyctl", "auth"],
    ]);

    const noFly = new FakeRunner();
    noFly.respond = (request) => (request.command === "docker" ? undefined : null);
    const none = await pushFly(ws, noFly, { extra: ["--json", "--force"] });
    expect(none.code).toBe(9);
    expect(none.stdout).toContain("image deploy step failed: neither fly nor flyctl");
    expect(noFly.names()).toEqual(["docker", "whoami", "whoami"]);
  });

  test("an expired flyctl login stops the push before the Convex functions are deployed", async () => {
    const ws = await flyWorkspace();
    const runner = new FakeRunner();
    runner.respond = (request) =>
      callName(request) === "whoami"
        ? {
            code: 1,
            stdout: '{"email":"jane@example.com"}\n',
            stderr: "Error: no access token available. Please login with 'flyctl auth login'\n",
          }
        : undefined;
    const result = await pushFly(ws, runner, { extra: ["--json"] });
    expect(result.code).toBe(9);
    expect(errorCode(result.stdout)).toBe("deploy_failed");
    const message = (JSON.parse(result.stdout) as { error: { message: string } }).error.message;
    expect(message).toMatch(/^image deploy step failed: fly auth whoami exited with code 1/);
    expect(message).toContain("no access token available");
    expect(message).toContain("run fly auth login");
    expect(result.stdout + result.stderr).not.toContain("jane@example.com");
    expect(runner.names()).toEqual(["docker", "whoami"]);
    expect(existsSync(pushStatePath(ws))).toBe(false);
  });

  test("a missing fly.toml exits 9 before any step runs", async () => {
    const ws = await pushWorkspace();
    const runner = new FakeRunner();
    const result = await pushFly(ws, runner, { extra: ["--json"] });
    expect(result.code).toBe(9);
    expect(result.stdout).toContain("image deploy step failed: fly configuration");
    expect(runner.calls).toEqual([]);
    expect(await outgoingDirs(ws)).toEqual([]);
  });

  test("--dry-run with a missing --fly-config fails before packaging", async () => {
    const ws = await flyWorkspace();
    const runner = new FakeRunner();
    const result = await pushFly(ws, runner, {
      extra: ["--json", "--dry-run", "--fly-config", "missing.toml"],
    });
    expect(result.code).toBe(9);
    expect(result.stdout).toContain("image deploy step failed: fly configuration");
    expect(result.stdout).toContain("missing.toml");
    expect(runner.calls).toEqual([]);
    expect(await outgoingDirs(ws)).toEqual([]);
  });

  test("--dry-run packages into the outgoing directory and runs no step", async () => {
    const ws = await flyWorkspace();
    const runner = new FakeRunner();
    const fetchSpy = vi.fn();
    const env = await testEnv({ ASKFOLIO_PUBLIC_URL: "https://askfolio.example.com" });
    const result = await pushFly(ws, runner, {
      extra: ["--dry-run", "--json"],
      env,
      fetch: fetchSpy,
    });
    expect(result.code).toBe(0);
    expect(runner.calls).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    const document = JSON.parse(result.stdout);
    expect(document).toMatchObject({ target: `fly:${APP}`, dryRun: true, nothingToPush: false });
    expect(document.tarBytes).toBeGreaterThan(0);
    expect((await readdir(document.outgoing)).sort()).toEqual([
      "Dockerfile",
      "push.json",
      "snapshot.tar",
    ]);
    expect(existsSync(pushStatePath(ws))).toBe(false);
  });

  test("invalid targets and base images are usage errors", async () => {
    const ws = await flyWorkspace();
    for (const extra of [
      ["--target", "fly:Jane_App"],
      ["--target", "fly:-x"],
      ["--target", "s3:bucket"],
      ["--target", "local:"],
      ["--target", "fly:jane", "--base-image", "askfolio:1 RUN id"],
    ]) {
      const result = await runCli(["push", ...extra], { cwd: ws.root });
      expect(result.code, extra.join(" ")).toBe(2);
    }
    expect((await runCli(["push"], { cwd: ws.root })).code).toBe(2);
  });
});

describe("health verification", () => {
  test("without ASKFOLIO_PUBLIC_URL no request is made", async () => {
    const ws = await flyWorkspace();
    const fetchSpy = vi.fn();
    const result = await pushFly(ws, new FakeRunner(), { fetch: fetchSpy });
    expect(result.code).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.stdout).not.toContain("health");
  });

  test("a matching version passes; a mismatch or a degraded state is a warning, exit 0", async () => {
    const ws = await flyWorkspace();
    const env = await testEnv({ ASKFOLIO_PUBLIC_URL: "https://jane.example.com/askfolio" });
    const urls: string[] = [];
    const ok = await pushFly(ws, new FakeRunner(), {
      env,
      fetch: async (url) => {
        urls.push(url);
        return health(ws.version);
      },
    });
    expect(ok.code).toBe(0);
    expect(urls).toEqual(["https://jane.example.com/askfolio/v1/health"]);
    expect(ok.stdout).toContain(`✔ health: snapshot ${ws.version}, state ok`);
    expect(ok.stderr).toBe("");

    const cases: [() => Promise<Response>, RegExp][] = [
      [async () => health("20200101T000000Z"), /reports snapshot 20200101T000000Z, expected/],
      [async () => health(ws.version, "degraded"), /reports state "degraded"/],
      [async () => health(null), /reports snapshot none/],
      [async () => new Response("down", { status: 503 }), /answered HTTP 503/],
      [
        async () => {
          throw new Error("connection refused");
        },
        /failed \(connection refused\)/,
      ],
    ];
    for (const [answer, warning] of cases) {
      const result = await pushFly(ws, new FakeRunner(), {
        extra: ["--force"],
        env,
        fetch: answer,
      });
      expect(result.code).toBe(0);
      expect(result.stderr).toMatch(/^warning: health: /);
      expect(result.stderr).toMatch(warning);
      expect(result.stdout).not.toContain("✔ health");
    }
  });
});
