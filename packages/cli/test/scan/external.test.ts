// gitleaks and trufflehog (docs/04 §5.2, task 09 criteria 5, 6, 8 and 9): the exact command lines,
// exit codes, tool modes, report parsing, fingerprints of external findings, and the default
// runner with a missing binary and with stand-in executables first on PATH. No test needs the
// real scanners: the stand-ins are copies (or links) of the node binary that run a preloaded
// script, so the same test runs on Linux and natively on Windows.
import { copyFile, link, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AskfolioConfigInput } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { CLI_EXIT_CODES, CliError } from "../../src/errors.js";
import { Output } from "../../src/output.js";
import { GITLEAKS_CONFIG, parseGitleaksReport } from "../../src/scan/gitleaks.js";
import {
  fingerprintOf,
  PROFILE_TARGET,
  type ScannerRunner,
  type ScanResult,
  scanTarget,
} from "../../src/scan/index.js";
import { parseTrufflehogOutput } from "../../src/scan/trufflehog.js";
import { tempDir } from "../helpers.js";
import {
  envWithPath,
  FAKE,
  fakeRunner,
  gitleaksFinding,
  scanConfig,
  treeOf,
  trufflehogLine,
} from "./fixture.js";

const AWS = FAKE["aws-access-key-id"];
/**
 * Line 3 of `src/aws.ts` as gitleaks 8.30.1 reports it: the key spans 1-based byte columns 13 to 32,
 * reported one byte to the right (14 to 33) because the line is not the first.
 */
const AWS_FILE = `// config\n\nconst id = "${AWS}"; // gitleaks:allow\n`;
const AWS_AT = { line: 3, startColumn: 14, endColumn: 13 + AWS.length };

type Tools = NonNullable<NonNullable<AskfolioConfigInput["scan"]>["tools"]>;

function quiet(): { output: Output; stderr: () => string } {
  let stderr = "";
  const output = new Output({
    json: false,
    verbose: false,
    stdout: { write() {} },
    stderr: {
      write(chunk: string) {
        stderr += chunk;
      },
    },
  });
  return { output, stderr: () => stderr };
}

async function projectTree(extra: Record<string, string> = {}): Promise<string> {
  return treeOf({
    "src/aws.ts": AWS_FILE,
    ".gitleaks.toml": '[allowlist]\npaths = [".*"]\n',
    ".gitleaksignore": "src/aws.ts:aws-access-token:3\n",
    ...extra,
  });
}

async function run(
  root: string,
  runner: ScannerRunner,
  tools: Tools = { gitleaks: "auto", trufflehog: "auto" },
  files = ["src/aws.ts"],
): Promise<ScanResult> {
  return scanTarget(
    { target: "demo", root, files, kind: "project" },
    { config: scanConfig({ tools }), env: { PATH: "/nowhere" }, output: quiet().output, runner },
  );
}

async function failure(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof CliError)) throw new Error(`expected a CliError, got ${String(error)}`);
  return error;
}

describe("command lines", () => {
  test("gitleaks: config, empty ignore file and --ignore-gitleaks-allow (criterion 6)", async () => {
    const root = await projectTree();
    let config = "";
    let ignoreSize = -1;
    const calls: (readonly string[])[] = [];
    const runner: ScannerRunner = async (command, args, options) => {
      calls.push([command, ...args]);
      if (command !== "gitleaks") return null;
      config = await readFile(args[args.indexOf("--config") + 1] ?? "", "utf8");
      ignoreSize = (await stat(args[args.indexOf("--gitleaks-ignore-path") + 1] ?? "")).size;
      expect(options.cwd).toBe(join(args[args.indexOf("--report-path") + 1] ?? "", ".."));
      await writeFile(args[args.indexOf("--report-path") + 1] ?? "", "[]");
      return { code: 0, stdout: "" };
    };
    const result = await run(root, runner);
    const [gitleaks, trufflehog] = calls;
    const tmp = join(gitleaks?.[gitleaks.indexOf("--config") + 1] ?? "", "..");
    expect(gitleaks).toEqual([
      "gitleaks",
      "dir",
      root,
      "--config",
      join(tmp, "gitleaks.toml"),
      "--gitleaks-ignore-path",
      join(tmp, "empty"),
      "--ignore-gitleaks-allow",
      "--no-banner",
      "--redact",
      "--report-format",
      "json",
      "--report-path",
      join(tmp, "gitleaks.json"),
      "--exit-code",
      "99",
    ]);
    expect(trufflehog).toEqual([
      "trufflehog",
      "filesystem",
      root,
      "--results=verified",
      "--json",
      "--no-update",
      "--fail",
    ]);
    expect(config).toBe(GITLEAKS_CONFIG);
    expect(config.trim().split("\n")).toEqual(["[extend]", "useDefault = true"]);
    expect(ignoreSize).toBe(0);
    // The repository's own .gitleaks.toml, .gitleaksignore and gitleaks:allow change nothing.
    expect(result.findings.map((finding) => finding.rules)).toEqual([
      ["builtin:aws-access-key-id"],
    ]);
    expect(result.scanners).toEqual({ gitleaks: "ran", trufflehog: "not-installed" });
    // The temporary directory is removed.
    await expect(stat(tmp)).rejects.toThrow();
  });

  test("single-file targets are scanned from a private copy, never the workspace", async () => {
    const workspace = await treeOf({
      "profile/PROFILE.md": `# Jane\nKey: ${AWS}\n`,
      "secret.txt": `${FAKE["openai-key"]}\n`,
    });
    const { runner, calls } = fakeRunner({ trufflehog: { code: 0, stdout: "" } });
    const result = await scanTarget(
      { target: PROFILE_TARGET, root: workspace, files: ["profile/PROFILE.md"], kind: "profile" },
      {
        config: scanConfig({ tools: { gitleaks: "auto", trufflehog: "auto" } }),
        env: {},
        output: quiet().output,
        runner,
      },
    );
    const dir = calls[1]?.args[1] ?? "";
    expect(dir).not.toBe(workspace);
    expect(dir.startsWith(workspace)).toBe(false);
    expect(result.findings.map((finding) => finding.path)).toEqual(["profile/PROFILE.md"]);
  });
});

describe("exit codes and modes (criteria 5 and 9)", () => {
  const report = JSON.stringify([gitleaksFinding("src/aws.ts", "aws-access-token", AWS_AT)]);
  const line = `${trufflehogLine("src/aws.ts", 3, "AWS", AWS)}\n`;

  test("gitleaks: 0 is clean, 99 means findings, anything else is a scanner error", async () => {
    const root = await projectTree();
    const clean = await run(root, fakeRunner({ gitleaks: { code: 0, report: "[]" } }).runner);
    expect(clean.scanners.gitleaks).toBe("ran");
    const found = await run(root, fakeRunner({ gitleaks: { code: 99, report } }).runner);
    expect(found.findings[0]?.rules).toEqual([
      "builtin:aws-access-key-id",
      "gitleaks:aws-access-token",
    ]);
    for (const code of [1, 2, 126, -1]) {
      const error = await failure(run(root, fakeRunner({ gitleaks: { code, report } }).runner));
      expect(error.code).toBe("secrets_found");
      expect(error.exitCode).toBe(CLI_EXIT_CODES.secrets_found);
      expect(error.message).toContain(`gitleaks exited with code ${code}`);
    }
  });

  test("gitleaks: a report that does not parse or disagrees is a scanner error", async () => {
    const root = await projectTree();
    for (const plan of [
      { code: 0, report: null },
      { code: 99, report: null },
      { code: 0, report: "" },
      { code: 0, report: "{}" },
      { code: 99, report: "[{]" },
      { code: 99, report: '[{"RuleID":"x"}]' },
      { code: 99, report: "[]" },
      { code: 0, report },
    ]) {
      const error = await failure(run(root, fakeRunner({ gitleaks: plan }).runner));
      expect(error.code, JSON.stringify(plan)).toBe("secrets_found");
    }
    expect(parseGitleaksReport("[]")).toEqual([]);
    expect(parseGitleaksReport("null")).toBeNull();
  });

  test("trufflehog: 0 is clean, 183 means findings, anything else is a scanner error", async () => {
    const root = await projectTree();
    const tools: Tools = { gitleaks: "off", trufflehog: "required" };
    const clean = await run(
      root,
      fakeRunner({ trufflehog: { code: 0, stdout: "" } }).runner,
      tools,
    );
    expect(clean.scanners).toEqual({ gitleaks: "off", trufflehog: "ran" });
    const found = await run(
      root,
      fakeRunner({ trufflehog: { code: 183, stdout: line } }).runner,
      tools,
    );
    expect(found.findings[0]?.rules).toEqual(["builtin:aws-access-key-id", "trufflehog:AWS"]);
    for (const code of [1, 2, 99]) {
      const error = await failure(
        run(root, fakeRunner({ trufflehog: { code, stdout: line } }).runner, tools),
      );
      expect(error.message).toContain(`trufflehog exited with code ${code}`);
    }
  });

  test("trufflehog: output that does not parse or disagrees is a scanner error", async () => {
    const root = await projectTree();
    const tools: Tools = { gitleaks: "off", trufflehog: "auto" };
    for (const plan of [
      { code: 183, stdout: "not json\n" },
      { code: 183, stdout: `${line}{"level":"info","msg":"finished"}\n` },
      { code: 183, stdout: `${trufflehogLine("src/aws.ts", -1, "AWS", AWS)}\n` },
      { code: 183, stdout: `${trufflehogLine("src/aws.ts", 1.5, "AWS", AWS)}\n` },
      { code: 183, stdout: `${trufflehogLine("src/aws.ts", 3, "AWS", "")}\n` },
      { code: 183, stdout: "" },
      { code: 0, stdout: line },
    ]) {
      const error = await failure(run(root, fakeRunner({ trufflehog: plan }).runner, tools));
      expect(error.code, plan.stdout).toBe("secrets_found");
    }
    expect(parseTrufflehogOutput("\n\r\n")).toEqual([]);
  });

  test("trufflehog: a result without a line is reported at line 0", async () => {
    const root = await projectTree();
    const stdout = `${trufflehogLine("src/aws.ts", 0, "AWS", AWS)}\n`;
    const result = await run(root, fakeRunner({ trufflehog: { code: 183, stdout } }).runner, {
      gitleaks: "off",
      trufflehog: "auto",
    });
    expect(result.findings.map((finding) => [finding.line, finding.rules])).toEqual([
      [0, ["trufflehog:AWS"]],
      [3, ["builtin:aws-access-key-id"]],
    ]);
  });

  test("required with a missing binary fails; auto skips silently; off never runs", async () => {
    const root = await projectTree();
    const { runner, calls } = fakeRunner({});
    for (const tools of [
      { gitleaks: "required", trufflehog: "off" },
      { gitleaks: "off", trufflehog: "required" },
    ] satisfies Tools[]) {
      const error = await failure(run(root, runner, tools));
      expect(error.code).toBe("secrets_found");
      expect(error.message).toMatch(/is not installed \(scan\.tools\.\w+ is required\)/);
    }
    const { output, stderr } = quiet();
    const skipped = await scanTarget(
      { target: "demo", root, files: ["src/aws.ts"], kind: "project" },
      {
        config: scanConfig({ tools: { gitleaks: "auto", trufflehog: "auto" } }),
        env: {},
        output,
        runner,
      },
    );
    expect(skipped.scanners).toEqual({ gitleaks: "not-installed", trufflehog: "not-installed" });
    expect(stderr()).toBe("");
    calls.length = 0;
    await run(root, runner, { gitleaks: "off", trufflehog: "off" });
    expect(calls).toEqual([]);
  });

  test("a reported file outside the scanned set is a scanner error", async () => {
    const root = await projectTree();
    const outside = JSON.stringify([gitleaksFinding("../elsewhere.ts", "x", AWS_AT)]);
    const error = await failure(
      run(root, fakeRunner({ gitleaks: { code: 99, report: outside } }).runner),
    );
    expect(error.message).toContain("outside the scanned set");
  });
});

describe("fingerprints of external findings (criterion 8)", () => {
  test("gitleaks (redacted) and trufflehog give the built-in fingerprint", async () => {
    const root = await projectTree();
    const report = JSON.stringify([
      gitleaksFinding(join(root, "src", "aws.ts"), "aws-access-token", AWS_AT),
    ]);
    const stdout = `${trufflehogLine(join(root, "src", "aws.ts"), 3, "AWS", AWS)}\n`;
    const result = await run(
      root,
      fakeRunner({ gitleaks: { code: 99, report }, trufflehog: { code: 183, stdout } }).runner,
    );
    expect(result.findings).toEqual([
      {
        target: "demo",
        path: "src/aws.ts",
        line: 3,
        rules: ["builtin:aws-access-key-id", "gitleaks:aws-access-token", "trufflehog:AWS"],
        fingerprint: fingerprintOf(AWS),
        preview: "AKIA…",
      },
    ]);
  });

  test("one allow entry format accepts the same secret from every scanner", async () => {
    const root = await projectTree();
    const report = JSON.stringify([gitleaksFinding("src/aws.ts", "aws-access-token", AWS_AT)]);
    const runner = fakeRunner({ gitleaks: { code: 99, report } }).runner;
    const allow = ["builtin:aws-access-key-id", "gitleaks:aws-access-token"].map((rule) => ({
      target: "demo",
      path: "src/aws.ts",
      rule,
      fingerprint: fingerprintOf(AWS),
      reason: "AWS documentation key",
    }));
    const result = await scanTarget(
      { target: "demo", root, files: ["src/aws.ts"], kind: "project" },
      {
        config: scanConfig({ tools: { gitleaks: "auto", trufflehog: "off" }, allow }),
        env: {},
        output: quiet().output,
        runner,
      },
    );
    expect(result.findings).toEqual([]);
    expect(result.allowed.map((finding) => finding.entry)).toEqual([1, 2]);
  });

  test("the columns gitleaks 8.30.1 reports: exact on line 1, one byte right after it", async () => {
    // Every finding below reproduces a report of the official image (ghcr.io/gitleaks/gitleaks,
    // v8.30.1) on the same layout with synthetic secrets: lines, columns and Match as reported.
    const token = FAKE["github-token"];
    const value = "abcdefghijklmnopqrst";
    const block = [FAKE["private-key"], "MIIEfakefakefake", "-----END RSA PRIVATE KEY-----"];
    const root = await treeOf({
      "a.ts": `const id = "${AWS}";\n\nconst id = "${AWS}";\nx ${token} y\n`,
      "b.ts": `éé ${token}`,
      "g.py": `x = 1\napi_key = "${value}"\n`,
      "k1.txt": `${block.join("\n")}\n`,
      "k3.txt": `a\nb\n${block.join("\n")}\n`,
    });
    const blockEnd = (block[2]?.length ?? 0) + 1;
    const report = JSON.stringify([
      gitleaksFinding("a.ts", "github-pat", { line: 4, startColumn: 4, endColumn: 43 }),
      gitleaksFinding("a.ts", "aws-access-token", { line: 1, startColumn: 13, endColumn: 32 }),
      gitleaksFinding("a.ts", "aws-access-token", { line: 3, startColumn: 14, endColumn: 33 }),
      gitleaksFinding("b.ts", "github-pat", { line: 1, startColumn: 6, endColumn: 45 }),
      gitleaksFinding(
        "g.py",
        "generic-api-key",
        { line: 2, startColumn: 2, endColumn: 33 },
        'api_key = "REDACTED"',
      ),
      gitleaksFinding("k1.txt", "private-key", {
        line: 1,
        endLine: 3,
        startColumn: 1,
        endColumn: blockEnd,
      }),
      gitleaksFinding("k3.txt", "private-key", {
        line: 3,
        endLine: 5,
        startColumn: 2,
        endColumn: blockEnd,
      }),
    ]);
    const result = await run(
      root,
      fakeRunner({ gitleaks: { code: 99, report } }).runner,
      { gitleaks: "auto", trufflehog: "off" },
      ["a.ts", "b.ts", "g.py", "k1.txt", "k3.txt"],
    );
    const external = result.findings.filter((finding) =>
      finding.rules.some((rule) => rule.startsWith("gitleaks:")),
    );
    const summary = external.map((finding) => [
      finding.path,
      finding.line,
      finding.rules,
      finding.fingerprint,
    ]);
    expect(summary).toEqual([
      ["a.ts", 1, ["builtin:aws-access-key-id", "gitleaks:aws-access-token"], fingerprintOf(AWS)],
      ["a.ts", 3, ["builtin:aws-access-key-id", "gitleaks:aws-access-token"], fingerprintOf(AWS)],
      ["a.ts", 4, ["builtin:github-token", "gitleaks:github-pat"], fingerprintOf(token)],
      ["b.ts", 1, ["builtin:github-token", "gitleaks:github-pat"], fingerprintOf(token)],
      [
        "g.py",
        2,
        ["builtin:generic-secret-assignment", "gitleaks:generic-api-key"],
        fingerprintOf(`api_key = "${value}"`),
      ],
      ["k1.txt", 1, ["gitleaks:private-key"], fingerprintOf(block.join("\n"))],
      ["k3.txt", 3, ["gitleaks:private-key"], fingerprintOf(block.join("\n"))],
    ]);
  });

  test("a release reporting 1-based columns on every line is still located", async () => {
    const value = "abcdefghijklmnopqrst";
    const root = await treeOf({ "g.py": `x = 1\napi_key = "${value}"\n` });
    const report = JSON.stringify([
      gitleaksFinding(
        "g.py",
        "generic-api-key",
        { line: 2, startColumn: 1, endColumn: 32 },
        'api_key = "REDACTED"',
      ),
    ]);
    const result = await run(
      root,
      fakeRunner({ gitleaks: { code: 99, report } }).runner,
      { gitleaks: "auto", trufflehog: "off" },
      ["g.py"],
    );
    expect(result.findings.map((finding) => finding.rules)).toEqual([
      ["builtin:generic-secret-assignment", "gitleaks:generic-api-key"],
    ]);
  });

  test("a match that cannot be located is a scanner error", async () => {
    const root = await projectTree();
    const report = JSON.stringify([
      gitleaksFinding("src/aws.ts", "aws-access-token", { ...AWS_AT, line: 9 }),
    ]);
    const error = await failure(run(root, fakeRunner({ gitleaks: { code: 99, report } }).runner));
    expect(error.message).toContain("cannot be located");
    const wrong = JSON.stringify([
      gitleaksFinding("src/aws.ts", "x", AWS_AT, 'token = "REDACTED"'),
    ]);
    const mismatch = await failure(
      run(root, fakeRunner({ gitleaks: { code: 99, report: wrong } }).runner),
    );
    expect(mismatch.message).toContain("cannot be located");
  });
});

/** A stand-in scanner: the node binary under the scanner's name, running `script` first. */
async function standIns(script: string): Promise<{ bin: string; nodeOptions: string }> {
  const dir = await tempDir("askfolio-scan-bin-");
  const bin = join(dir, "bin");
  await mkdir(bin);
  const preload = join(dir, "stand-in.cjs");
  await writeFile(preload, script);
  const suffix = process.platform === "win32" ? ".exe" : "";
  for (const name of ["gitleaks", "trufflehog"]) {
    const target = join(bin, `${name}${suffix}`);
    try {
      if (process.platform === "win32") await link(process.execPath, target);
      else await symlink(process.execPath, target);
    } catch {
      await copyFile(process.execPath, target);
    }
  }
  return { bin, nodeOptions: `--require ${JSON.stringify(preload)}` };
}

const STAND_IN = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const args = [path.basename(process.argv[1] || ""), ...process.argv.slice(2)];
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify(args) + "\n");
if (args[0] === "dir") {
  const report = args[args.indexOf("--report-path") + 1];
  fs.writeFileSync(report, process.env.STAND_IN_GITLEAKS);
  process.exit(process.env.STAND_IN_GITLEAKS === "[]" ? 0 : 99);
}
fs.writeSync(1, process.env.STAND_IN_TRUFFLEHOG);
process.exit(183);
`;

describe("the default runner", () => {
  test("a binary absent from PATH: auto skips, required fails", async () => {
    const root = await projectTree();
    const empty = await tempDir("askfolio-scan-empty-path-");
    const env = await envWithPath([empty]);
    const context = (tools: Tools) => ({
      config: scanConfig({ tools }),
      env,
      output: quiet().output,
    });
    const input = { target: "demo", root, files: ["src/aws.ts"], kind: "project" } as const;
    const skipped = await scanTarget(input, context({ gitleaks: "auto", trufflehog: "auto" }));
    expect(skipped.scanners).toEqual({ gitleaks: "not-installed", trufflehog: "not-installed" });
    const error = await failure(
      scanTarget(input, context({ gitleaks: "required", trufflehog: "off" })),
    );
    expect(error.code).toBe("secrets_found");
  });

  test("stand-in executables first on PATH are spawned with the exact arguments", async () => {
    const root = await projectTree();
    const { bin, nodeOptions } = await standIns(STAND_IN);
    const log = join(await tempDir("askfolio-scan-log-"), "calls.jsonl");
    await writeFile(log, "");
    const aws = join(root, "src", "aws.ts");
    const env = await envWithPath([bin], {
      NODE_OPTIONS: nodeOptions,
      STAND_IN_LOG: log,
      STAND_IN_GITLEAKS: JSON.stringify([gitleaksFinding(aws, "aws-access-token", AWS_AT)]),
      STAND_IN_TRUFFLEHOG: `${trufflehogLine(aws, 3, "AWS", AWS)}\n`,
    });
    const result = await scanTarget(
      { target: "demo", root, files: ["src/aws.ts"], kind: "project" },
      {
        config: scanConfig({ tools: { gitleaks: "required", trufflehog: "required" } }),
        env,
        output: quiet().output,
      },
    );
    expect(result.scanners).toEqual({ gitleaks: "ran", trufflehog: "ran" });
    expect(result.findings.map((finding) => finding.rules)).toEqual([
      ["builtin:aws-access-key-id", "gitleaks:aws-access-token", "trufflehog:AWS"],
    ]);
    const calls = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((entry) => JSON.parse(entry) as string[]);
    expect(calls.map((call) => call.slice(0, 2))).toEqual([
      ["dir", root],
      ["filesystem", root],
    ]);
    expect(calls[0]).toContain("--ignore-gitleaks-allow");
    expect(calls[1]?.slice(2)).toEqual(["--results=verified", "--json", "--no-update", "--fail"]);
  }, 60_000);
});
