// Static checks of the generic service image, deploy/Dockerfile (docs/06 §7, docs/04
// §9.1, AGENTS.md rules 3 and 15). What can be checked without Docker: the stages, the version
// label and its build argument, the user, the entry point, the heap flag, what the final stage
// installs and copies, the /snapshot mount point, and the build-context allowlist. The built image
// itself is checked on the host.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMIT_DEFAULTS, PDF_WORKER_RSS_OVERHEAD_MB } from "@askfolio/shared";
import { describe, expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const version = (dir: string): string =>
  (JSON.parse(read(`${dir}/package.json`)) as { version: string }).version;

type Instruction = { readonly keyword: string; readonly args: string };

/** The instructions of a Dockerfile: comments dropped, continuation lines joined. */
function instructions(text: string): Instruction[] {
  const logical: string[] = [];
  let current = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || (line === "" && current === "")) continue;
    if (line.endsWith("\\")) {
      current += `${line.slice(0, -1)} `;
      continue;
    }
    logical.push(current + line);
    current = "";
  }
  return logical
    .filter((line) => line !== "")
    .map((line) => {
      const match = /^(\S+)\s*(.*)$/s.exec(line) as RegExpExecArray;
      return { keyword: (match[1] as string).toUpperCase(), args: match[2] as string };
    });
}

const dockerfile = instructions(read("deploy/Dockerfile"));
const fromIndexes = dockerfile.flatMap((ins, i) => (ins.keyword === "FROM" ? [i] : []));
const lastFrom = fromIndexes.at(-1) as number;
const globalArgs = dockerfile.slice(0, fromIndexes[0]);
const buildStage = dockerfile.slice(fromIndexes[0], lastFrom);
const finalStage = dockerfile.slice(lastFrom);
const finalOf = (keyword: string): Instruction[] =>
  finalStage.filter((ins) => ins.keyword === keyword);
const argDefault = (name: string): string | undefined =>
  globalArgs
    .filter((ins) => ins.keyword === "ARG")
    .map((ins) => /^(\w+)=(\S+)$/.exec(ins.args))
    .find((match) => match?.[1] === name)?.[2];

describe("deploy/Dockerfile", () => {
  test("is a two-stage build on node:26-bookworm-slim", () => {
    expect(fromIndexes).toHaveLength(2);
    for (const i of fromIndexes) {
      expect((dockerfile[i] as Instruction).args).toMatch(/^node:26-bookworm-slim AS \w+$/);
    }
  });

  test("labels the image with the workspace version through a build argument", () => {
    const cli = version("packages/cli");
    expect(argDefault("ASKFOLIO_VERSION")).toBe(cli);
    // One version for the whole repository (D14): the root, every package, the demo.
    const others = [
      ".",
      "packages/service",
      "packages/state",
      "packages/shared",
      "packages/widget",
      "examples/portfolio-demo",
    ];
    for (const dir of others) {
      expect(version(dir)).toBe(cli);
    }
    expect(finalOf("ARG").map((ins) => ins.args)).toContain("ASKFOLIO_VERSION");
    const labels = finalOf("LABEL")
      .map((ins) => ins.args)
      .join(" ");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile build argument, not a template
    expect(labels).toContain('org.opencontainers.image.version="${ASKFOLIO_VERSION}"');
    // The build stage refuses a version that differs from the package manifests.
    const checks = buildStage.filter(
      (ins) => ins.keyword === "RUN" && ins.args.includes("node -e"),
    );
    const check = checks.map((ins) => ins.args).join(" ");
    expect(check).toContain("process.env.ASKFOLIO_VERSION");
    for (const dir of others) {
      expect(check).toContain(`"${dir}"`);
    }
  });

  test("labels the image with the git revision of a build argument, after every layer", () => {
    // The final stage declares REVISION, empty by default, and only a label follows it: a new
    // commit invalidates no layer, and the image itself never runs git (AGENTS.md rule 3).
    const revisionArg = finalStage.findIndex(
      (ins) => ins.keyword === "ARG" && /^REVISION(=""|=)?$/.test(ins.args),
    );
    expect(revisionArg).toBeGreaterThan(-1);
    const after = finalStage.slice(revisionArg + 1);
    expect(after.map((ins) => ins.keyword)).toEqual(["LABEL"]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile build argument, not a template
    expect(after[0]?.args).toBe('org.opencontainers.image.revision="${REVISION}"');
    expect(globalArgs.some((ins) => ins.args.startsWith("REVISION"))).toBe(false);
  });

  test("installs the pnpm of packageManager", () => {
    const manifest = JSON.parse(read("package.json")) as { packageManager: string };
    expect(`pnpm@${argDefault("PNPM_VERSION")}`).toBe(manifest.packageManager);
  });

  test("copies every workspace manifest before the install", () => {
    const workspace = read("pnpm-workspace.yaml");
    const patterns = [...workspace.matchAll(/^\s+-\s+(\S+)\s*$/gm)].map((m) => m[1] as string);
    const projects = patterns.flatMap((pattern) => {
      if (!pattern.endsWith("/*")) return [pattern];
      const parent = pattern.slice(0, -2);
      return readdirSync(join(ROOT, parent))
        .filter((name) =>
          statSync(join(ROOT, parent, name, "package.json"), { throwIfNoEntry: false }),
        )
        .map((name) => `${parent}/${name}`);
    });
    expect(projects).toContain("packages/state");
    const install = buildStage.findIndex(
      (ins) => ins.keyword === "RUN" && ins.args.includes("pnpm install --frozen-lockfile"),
    );
    expect(install).toBeGreaterThan(0);
    const copied = buildStage
      .slice(0, install)
      .filter((ins) => ins.keyword === "COPY")
      .flatMap((ins) => ins.args.split(/\s+/));
    for (const project of projects) expect(copied).toContain(`${project}/package.json`);
  });

  test("ships the production dependencies of the service only, read-only and root-owned", () => {
    const runs = buildStage.filter((ins) => ins.keyword === "RUN").map((ins) => ins.args);
    const deploy = runs.find((args) => args.includes(" deploy "));
    expect(deploy).toContain("pnpm --filter @askfolio/service deploy --prod /out/app");
    expect(deploy).toContain("-type d -exec chmod 0555");
    expect(deploy).toContain("-type f -exec chmod 0444");
    expect(deploy).toContain("chown -R -h 0:0 /out/app");
    expect(finalOf("COPY").map((ins) => ins.args)).toEqual(["--from=build /out/ /"]);
  });

  test("has no CLI, git, curl, compiler or owner content in the final stage", () => {
    const text = finalStage.map((ins) => `${ins.keyword} ${ins.args}`).join("\n");
    expect(text).not.toMatch(/@askfolio\/cli|packages\/cli|\baskfolio push\b/);
    expect(text).not.toMatch(/\b(git|curl|wget|gcc|g\+\+|make|build-essential|python3?)\b/);
    expect(text).not.toMatch(/snapshot\.tar|ADD /);
    const installs = finalOf("RUN")
      .map((ins) => /apt-get install\s+(?:--?\S+\s+)*([^&]+)/.exec(ins.args)?.[1]?.trim())
      .filter((packages) => packages !== undefined);
    expect(installs).toEqual(["ripgrep"]);
    // The package managers of the base image go too.
    expect(text).toContain(
      "rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx",
    );
  });

  test("creates /snapshot empty, root-owned and 0555", () => {
    const runs = finalOf("RUN").map((ins) => ins.args);
    expect(runs.some((args) => /&& mkdir -m 0555 \/snapshot(\s|$)/.test(args))).toBe(true);
  });

  test("leaves uid 1000 no writable directory but /tmp", () => {
    const runs = finalOf("RUN")
      .map((ins) => ins.args)
      .join(" ");
    expect(runs).toContain("rm -rf /home/node && mkdir -m 0555 /home/node");
    expect(runs).toContain("chmod 0555 /var/tmp /run/lock");
  });

  test("runs the service entry point as node, without an entrypoint script", () => {
    expect(finalOf("USER").map((ins) => ins.args)).toEqual(["node"]);
    expect(finalOf("ENTRYPOINT").map((ins) => ins.args)).toEqual(["[]"]);
    expect(finalOf("WORKDIR").map((ins) => ins.args)).toEqual(["/app"]);
    expect(finalOf("EXPOSE").map((ins) => ins.args)).toEqual(["8787"]);
    const cmd = JSON.parse((finalOf("CMD")[0] as Instruction).args) as string[];
    const service = JSON.parse(read("packages/service/package.json")) as {
      scripts: { start: string };
    };
    expect(cmd.join(" ")).toBe(service.scripts.start);
    expect(cmd).toEqual(["node", "dist/main.js"]);
    expect(statSync(join(ROOT, "packages/service/src/main.ts")).isFile()).toBe(true);
    // USER comes after every instruction that needs root.
    const user = finalStage.findIndex((ins) => ins.keyword === "USER");
    expect(finalStage.slice(user + 1).some((ins) => ins.keyword === "RUN")).toBe(false);
  });

  test("bounds the service heap so that it and the PDF worker fit the 512 MB VM", () => {
    const env = finalOf("ENV")
      .map((ins) => ins.args)
      .join(" ");
    const flags = /NODE_OPTIONS="(--max-old-space-size=(\d+) --max-semi-space-size=(\d+))"/.exec(
      env,
    );
    expect(flags).not.toBeNull();
    const [, options, oldSpace, semiSpace] = flags as RegExpExecArray;
    expect(env).toContain("NODE_ENV=production");
    // The budget of docs/06 §7, in MiB, with the values measured in the image. V8's
    // heap ceiling is the old space plus a young generation of three semi-spaces.
    const v8Heap = Number(oldSpace) + 3 * Number(semiSpace);
    const kernel = 32; // guest kernel and init of the VM (assumed; measured on Fly)
    const nodeFiles = 60; // node binary and libraries, file-backed, shared with the worker
    const serviceNative = 31; // the service's anonymous memory outside the V8 heap
    const workerShared = 34; // the worker's file-backed pages, the same as the service's
    const tick = 8; // growth of one PDF_WORKER_RSS_CHECK_INTERVAL_MS tick past the kill ceiling
    const worker =
      LIMIT_DEFAULTS.ASKFOLIO_PDF_MAX_MEMORY_MB + PDF_WORKER_RSS_OVERHEAD_MB + tick - workerShared;
    expect(kernel + nodeFiles + serviceNative + v8Heap + worker).toBeLessThanOrEqual(512);
    expect(read("docs/06-security-and-abuse.md")).toContain(`NODE_OPTIONS="${options}"`);
  });
});

describe("deploy/Dockerfile.dockerignore", () => {
  test("lets in only the manifests and package sources", () => {
    const lines = read("deploy/Dockerfile.dockerignore")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines[0]).toBe("*");
    const allowed = lines.filter((line) => line.startsWith("!"));
    expect(allowed).not.toContain("!snapshot");
    expect(allowed.some((line) => /env|snapshot|working_docs|\.git/.test(line))).toBe(false);
    expect(lines).toContain("**/node_modules");
    expect(lines).toContain("**/.env");
  });
});

describe("deploy/fly.toml.example", () => {
  const toml = read("deploy/fly.toml.example");
  const sections = toml
    .split("\n")
    .filter((line) => /^\s*\[/.test(line))
    .map((line) => line.trim());

  test("one stateless machine in cdg: no volume, suspend, 512 MB", () => {
    expect(toml).toMatch(/^primary_region = "cdg"$/m);
    expect(sections).not.toContain("[[mounts]]");
    expect(toml).toMatch(/^\s*auto_stop_machines = "suspend"$/m);
    expect(toml).toMatch(/^\s*memory = "512mb"$/m);
  });

  test("has no [build] section, which would override the --dockerfile of push", () => {
    // flyctl prefers [build] dockerfile over --dockerfile and resolves it against the directory
    // of fly.toml, the owner workspace, so the generated Dockerfile of the outgoing directory
    // would be ignored and the image step would fail.
    expect(sections).not.toContain("[build]");
    expect(toml).not.toMatch(/^\s*(dockerfile|image|builder)\s*=/m);
  });
});

describe("deploy/docker-compose.yml", () => {
  /** The published ports of every `ports:` line of `text`. */
  const published = (text: string): string[] =>
    [...text.matchAll(/^\s*ports: \[(.*)\]$/gm)].flatMap((match) =>
      (match[1] as string).split(",").map((port) => port.trim().replace(/^"|"$/g, "")),
    );

  test("the local stack publishes both ports on 127.0.0.1 only, as docs/10 §6 shows", () => {
    const expected = ["127.0.0.1:8787:8787", "127.0.0.1:5173:80"];
    expect(published(read("deploy/docker-compose.yml"))).toEqual(expected);
    const docs = read("docs/10-configuration-reference.md");
    // The fenced block after the excerpt's caption, up to its closing fence.
    const excerpt = docs.split("`deploy/docker-compose.yml` (excerpt):")[1]?.split("\n```\n")[0];
    expect(published(excerpt ?? "")).toEqual(expected);
  });
});
