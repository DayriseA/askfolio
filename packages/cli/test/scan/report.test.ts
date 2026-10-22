// The scan report (docs/04 §5.4, task 09 criterion 7): the stdout block against the example of
// §5.4 (golden test with fixed input), suggested allow entries that read back as valid entries,
// warnings on stderr, and nothing on stdout in `--json` mode.
import { AllowEntrySchema } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { Output } from "../../src/output.js";
import {
  formatScanReport,
  printScanReport,
  type ScanFinding,
  type ScanResult,
} from "../../src/scan/index.js";
import { suggestedAllowEntry, yamlScalar } from "../../src/scan/report.js";
import { readDoc, section } from "../docs.js";

function result(findings: ScanFinding[], overrides: Partial<ScanResult> = {}): ScanResult {
  return {
    target: "askfolio",
    kind: "project",
    findings,
    warnings: [],
    allowed: [],
    scanners: { gitleaks: "ran", trufflehog: "not-installed" },
    ...overrides,
  };
}

const EXAMPLE: ScanFinding[] = [
  {
    target: "askfolio",
    path: "packages/cli/test/fixtures/fake-keys.ts",
    line: 3,
    rules: ["builtin:aws-access-key-id"],
    fingerprint: "3f9a1c0b2d4e5f61",
    preview: "AKIA…",
  },
  {
    target: "askfolio",
    path: "src/config.ts",
    line: 41,
    rules: ["gitleaks:generic-api-key"],
    fingerprint: "b07e55d1a9c3f240",
    preview: "9f2c…",
  },
];

function capture(json = false) {
  let stdout = "";
  let stderr = "";
  const output = new Output({
    json,
    verbose: false,
    stdout: {
      write(chunk: string) {
        stdout += chunk;
      },
    },
    stderr: {
      write(chunk: string) {
        stderr += chunk;
      },
    },
  });
  return { output, stdout: () => stdout, stderr: () => stderr };
}

describe("stdout report", () => {
  test("two findings: the example of docs/04 §5.4", () => {
    const text = section(readDoc("04-snapshot-and-manifest.md"), "### 5.4");
    const block = /```\n([\s\S]*?)\n```/.exec(text)?.[1];
    expect(block).toBeDefined();
    expect(formatScanReport(result(EXAMPLE)).join("\n")).toBe(block);
  });

  test("one finding, several rules, and a passed scan", () => {
    const [first] = EXAMPLE;
    if (first === undefined) throw new Error("fixture");
    const merged = { ...first, rules: ["builtin:openai-key", "builtin:anthropic-key"] };
    expect(formatScanReport(result([merged]))).toEqual([
      "✖ secret scan failed for askfolio (1 finding)",
      "  packages/cli/test/fixtures/fake-keys.ts:3  builtin:openai-key,builtin:anthropic-key  3f9a1c0b2d4e5f61  AKIA…",
      "To accept a false positive, add to askfolio.yaml under scan.allow:",
      '  - { target: askfolio, path: packages/cli/test/fixtures/fake-keys.ts, rule: "builtin:openai-key", fingerprint: 3f9a1c0b2d4e5f61, reason: "<why>" }',
      '  - { target: askfolio, path: packages/cli/test/fixtures/fake-keys.ts, rule: "builtin:anthropic-key", fingerprint: 3f9a1c0b2d4e5f61, reason: "<why>" }',
    ]);
    expect(formatScanReport(result([]))).toEqual([]);
  });

  test("index.md findings print no suggestion", () => {
    const finding: ScanFinding = {
      target: "index.md",
      path: "index.md",
      line: 4,
      rules: ["builtin:email"],
      fingerprint: "0123456789abcdef",
      preview: "some…",
    };
    const lines = formatScanReport(result([finding], { target: "index.md", kind: "index" }));
    expect(lines[0]).toBe("✖ secret scan failed for index.md (1 finding)");
    expect(lines.join("\n")).not.toContain("scan.allow:");
    expect(lines.at(-1)).toContain("cannot be allowlisted");
  });

  test("suggested entries read back as valid allow entries", () => {
    for (const path of [
      "src/config.ts",
      ".env.example",
      "1.0",
      "true",
      "docs/a b.md",
      "x,y/{z}.md",
      "#notes.md",
      "-dash.md",
      "dir/ünïcode.md",
      "a: b.md",
    ]) {
      for (const [target, fingerprint] of [
        ["askfolio", "3f9a1c0b2d4e5f61"],
        ["2024", "1234567890123456"],
        ["profile", "*"],
        ["demo", "1e23456789012345"],
      ] as const) {
        const line = suggestedAllowEntry(target, path, "gitleaks:generic-api-key", fingerprint);
        const parsed = parseYaml(line.trim().slice(2).replace('"<why>"', '"test"'));
        expect(AllowEntrySchema.parse(parsed), line).toEqual({
          target,
          path,
          rule: "gitleaks:generic-api-key",
          fingerprint,
          reason: "test",
        });
      }
    }
    expect(yamlScalar("src/config.ts")).toBe("src/config.ts");
    expect(yamlScalar("3f9a1c0b2d4e5f61")).toBe("3f9a1c0b2d4e5f61");
    expect(yamlScalar("1234567890123456")).toBe('"1234567890123456"');
  });

  test("warnings go to stderr; --json mode prints nothing on stdout", () => {
    const warned = result(EXAMPLE, {
      warnings: [
        {
          kind: "injection-phrase",
          path: "docs/a.md",
          line: 2,
          rule: "builtin:injection-phrase",
          fingerprint: "00112233445566aa",
          preview: "Igno…",
        },
        {
          kind: "unused-allow-entry",
          entry: 3,
          path: "old.ts",
          rule: "builtin:jwt",
          fingerprint: "*",
        },
      ],
    });
    const human = capture();
    printScanReport(warned, human.output);
    expect(human.stdout().split("\n")[0]).toBe("✖ secret scan failed for askfolio (2 findings)");
    expect(human.stderr().split("\n")).toEqual([
      "warning: askfolio: docs/a.md:2: possible prompt-injection phrase (builtin:injection-phrase 00112233445566aa Igno…); it reaches the agent as content",
      "warning: scan.allow entry #3 (target askfolio, path old.ts, rule builtin:jwt, fingerprint *) matched nothing; remove it",
      "",
    ]);
    const json = capture(true);
    printScanReport(warned, json.output);
    expect(json.stdout()).toBe("");
    expect(json.stderr()).toContain("matched nothing");
  });
});
