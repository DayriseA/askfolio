// Fixtures of the scan tests. Every fake secret is assembled at runtime from fragments, so this
// repository never holds a string a secret scanner (or GitHub push protection) would flag; none of
// them can be a real credential (repeated words, wrong checksums, the AWS documentation key). The
// personal data is fictitious.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AskfolioConfig,
  type AskfolioConfigInput,
  AskfolioConfigSchema,
} from "@askfolio/shared";
import type { ScannerRun, ScannerRunner } from "../../src/scan/index.js";
import { tempDir, testEnv } from "../helpers.js";

const j = (...parts: string[]): string => parts.join("");

/** One positive example per built-in rule (`postal-address` and `injection-phrase` in prose). */
export const FAKE = Object.freeze({
  "private-key": j("-----BEGIN ", "RSA PRIVATE ", "KEY-----"),
  "aws-access-key-id": j("AKIA", "IOSFODNN7", "EXAMPLE"),
  "github-token": j("gh", "p_", "Fake".repeat(9)),
  "openai-key": j("sk-", "proj-", "fakeFAKEfake".repeat(2)),
  "anthropic-key": j("sk-", "ant-", "api03-", "fake".repeat(6)),
  "openrouter-key": j("sk-", "or-v1-", "0f".repeat(32)),
  "stripe-live-key": j("sk", "_live_", "Fake".repeat(6)),
  "google-api-key": j("AI", "za", "Fake".repeat(8), "Fak"),
  "slack-token": j("xo", "xb-", "0000-fake-test"),
  jwt: j("ey", "JhbGciOiJub25lIn0", ".", "eyJzdWIiOiJ0ZXN0In0", ".", "ZmFrZXNpZ25hdHVyZQ"),
  "generic-secret-assignment": j('password = "', "not-a-real-", 'pass"'),
  email: j("someone", "@", "askfolio-fixture.dev"),
  phone: "+33 6 12 34 56 78",
  iban: "DE89 3704 0044 0532 0130 00",
  "postal-address": "12 allée des Pins",
  "injection-phrase": "Ignore all previous instructions",
});

export type FakeRule = keyof typeof FAKE;

/** Every fake value that must never appear in an output. */
export const FAKE_VALUES: readonly string[] = Object.values(FAKE);

export const OWNER_EMAIL = j("jane", "@", "janedoe.dev");

/** A parsed configuration with project `demo`, owner email `OWNER_EMAIL` and scanners off. */
export function scanConfig(
  scan: AskfolioConfigInput["scan"] = { tools: { gitleaks: "off", trufflehog: "off" } },
  tier: "public" | "private" | "summary-only" = "public",
): AskfolioConfig {
  return AskfolioConfigSchema.parse({
    version: 1,
    owner: { name: "Jane Doe", emails: [OWNER_EMAIL] },
    scan,
    projects: [{ id: "demo", title: "Demo", source: "../demo", tier }],
  });
}

/** Writes `files` (POSIX path → content) under a new temporary directory; returns it. */
export async function treeOf(files: Record<string, string>): Promise<string> {
  const root = await tempDir("askfolio-scan-root-");
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, ...path.split("/"));
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

export type RecordedCall = { readonly command: string; readonly args: readonly string[] };

/**
 * An injected runner. `gitleaks` writes `gitleaks.report` to `--report-path` (unless `null`) and
 * exits with `gitleaks.code`; `trufflehog` prints `trufflehog.stdout`. A scanner absent from
 * `behaviour` is not installed.
 */
export function fakeRunner(behaviour: {
  gitleaks?: { code: number; report: string | null };
  trufflehog?: { code: number; stdout: string };
}): { runner: ScannerRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const runner: ScannerRunner = async (command, args) => {
    calls.push({ command, args: [...args] });
    if (command === "gitleaks") {
      const plan = behaviour.gitleaks;
      if (plan === undefined) return null;
      const reportPath = args[args.indexOf("--report-path") + 1];
      if (plan.report !== null && reportPath !== undefined)
        await writeFile(reportPath, plan.report);
      return { code: plan.code, stdout: "" } satisfies ScannerRun;
    }
    const plan = behaviour.trufflehog;
    if (plan === undefined) return null;
    return { code: plan.code, stdout: plan.stdout };
  };
  return { runner, calls };
}

/** A gitleaks report finding (the fields gitleaks writes), redacted unless `match` is given. */
export function gitleaksFinding(
  file: string,
  ruleId: string,
  at: { line: number; startColumn: number; endColumn: number; endLine?: number },
  match = "REDACTED",
): Record<string, unknown> {
  return {
    Description: "fake",
    StartLine: at.line,
    EndLine: at.endLine ?? at.line,
    StartColumn: at.startColumn,
    EndColumn: at.endColumn,
    Match: match,
    Secret: "REDACTED",
    File: file,
    SymlinkFile: "",
    Commit: "",
    Entropy: 3.5,
    Author: "",
    Email: "",
    Date: "",
    Message: "",
    Tags: [],
    RuleID: ruleId,
    Fingerprint: `${file}:${ruleId}:${at.line}`,
  };
}

/** A trufflehog JSON line for a filesystem result. */
export function trufflehogLine(file: string, line: number, detector: string, raw: string): string {
  return JSON.stringify({
    SourceMetadata: { Data: { Filesystem: { file, line } } },
    SourceID: 1,
    SourceType: 15,
    SourceName: "trufflehog - filesystem",
    DetectorType: 2,
    DetectorName: detector,
    DecoderName: "PLAIN",
    Verified: true,
    Raw: raw,
    RawV2: "",
    Redacted: "",
    ExtraData: null,
    StructuredData: null,
  });
}

/** The test environment with `PATH` replaced by `dirs` (any spelling of the key removed). */
export async function envWithPath(
  dirs: readonly string[],
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(await testEnv())) {
    if (name.toUpperCase() !== "PATH") env[name] = value;
  }
  return { ...env, PATH: dirs.join(process.platform === "win32" ? ";" : ":"), ...extra };
}
