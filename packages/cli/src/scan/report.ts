// The scan report (docs/04 §5.4): a block on stdout, shaped like the example of §5.4, and a JSON
// file in `.askfolio/reports/`. Neither holds a matched text: a finding is its path, line, rules,
// fingerprint and a preview of 4 characters.
//
// Every column of a finding line is padded to the widest value; a deduplicated
// finding lists its rules joined with `,`; one suggested `scan.allow` entry is printed per finding
// and rule. The JSON file of a target is `<target>.secrets.json` for a project's files and for the
// profile, `<id>.card.secrets.json` for a generated card, `<id>.notes.secrets.json` for the owner
// notes of a project and `index.md.secrets.json` for the index (no such name can collide with a
// project id), rewritten by each scan of the target.
import { join } from "node:path";
import { codePointLength, type ScannerStatus } from "@askfolio/shared";
import { parse as parseYaml } from "yaml";
import { writeFileAtomic } from "../atomic-write.js";
import { realDirectory } from "../build/filter.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import type { AllowedFinding, ScanKind } from "./allowlist.js";

/** A finding after the allowlist and deduplication by `(path, line, fingerprint)`. */
export type ScanFinding = {
  readonly target: string;
  /** POSIX path relative to the project root (files, `CARD.md`), or to the workspace. */
  readonly path: string;
  /** 1-based; 0 when a scanner reported no line. */
  readonly line: number;
  /** Every rule that matched this text on this line: built-in, then gitleaks, then trufflehog. */
  readonly rules: readonly string[];
  readonly fingerprint: string;
  readonly preview: string;
};

export type ScanWarning =
  | {
      readonly kind: "injection-phrase";
      readonly path: string;
      readonly line: number;
      readonly rule: string;
      readonly fingerprint: string;
      readonly preview: string;
    }
  | {
      readonly kind: "unused-allow-entry";
      /** 1-based position in `scan.allow`. */
      readonly entry: number;
      readonly path: string;
      readonly rule: string;
      readonly fingerprint: string;
    };

/**
 * `ran`; `not-installed` (`auto` without the binary on `PATH`); `off`; `skipped` when the
 * target holds no file (`ScannerStatusSchema` of @askfolio/shared, also recorded in `lock.json`).
 */
export type { ScannerStatus };

export type ScanResult = {
  readonly target: string;
  readonly kind: ScanKind;
  /** Unallowlisted findings, by path (byte order), then line. Any of them fails the scan. */
  readonly findings: readonly ScanFinding[];
  readonly warnings: readonly ScanWarning[];
  /** Findings an allow entry accepted. */
  readonly allowed: readonly AllowedFinding[];
  readonly scanners: { readonly gitleaks: ScannerStatus; readonly trufflehog: ScannerStatus };
};

/** `true` when the scan found nothing unallowlisted. */
export function scanPassed(result: ScanResult): boolean {
  return result.findings.length === 0;
}

function padEnd(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - codePointLength(text)));
}

/** A YAML flow scalar: plain when it reads back as the same string, else double-quoted. */
export function yamlScalar(value: string): string {
  const plain =
    /^[^\s,[\]{}#&*!|>'"%@`:?-][^\s,[\]{}#]*$/.test(value) &&
    !value.includes(": ") &&
    !value.endsWith(":");
  if (plain) {
    try {
      if (parseYaml(value) === value) return value;
    } catch {
      // not a plain scalar: quoted below
    }
  }
  return JSON.stringify(value);
}

/** The `scan.allow` entry that accepts one finding, as printed under the report. */
export function suggestedAllowEntry(
  target: string,
  path: string,
  rule: string,
  fingerprint: string,
): string {
  return `  - { target: ${yamlScalar(target)}, path: ${yamlScalar(path)}, rule: ${JSON.stringify(rule)}, fingerprint: ${yamlScalar(fingerprint)}, reason: "<why>" }`;
}

/** The stdout block of a failed scan (§5.4); empty when the scan passed. */
export function formatScanReport(result: ScanResult): string[] {
  const { findings, target } = result;
  if (findings.length === 0) return [];
  const rows = findings.map((finding) => [
    `${finding.path}:${finding.line}`,
    finding.rules.join(","),
    finding.fingerprint,
    finding.preview,
  ]);
  const widths = [0, 1, 2].map((column) =>
    Math.max(...rows.map((row) => codePointLength(row[column] ?? ""))),
  );
  const count = `${findings.length} ${findings.length === 1 ? "finding" : "findings"}`;
  const lines = [`✖ secret scan failed for ${target} (${count})`];
  for (const row of rows) {
    const [location = "", rules = "", fingerprint = "", preview = ""] = row;
    lines.push(
      `  ${padEnd(location, widths[0] ?? 0)}  ${padEnd(rules, widths[1] ?? 0)}  ${padEnd(fingerprint, widths[2] ?? 0)}  ${preview}`,
    );
  }
  if (result.kind === "index") {
    lines.push(
      "index.md findings cannot be allowlisted: fix the project title or the card override that produced the line.",
    );
    return lines;
  }
  lines.push("To accept a false positive, add to askfolio.yaml under scan.allow:");
  for (const finding of findings) {
    for (const rule of finding.rules) {
      lines.push(suggestedAllowEntry(target, finding.path, rule, finding.fingerprint));
    }
  }
  return lines;
}

/** One warning line (printed on stderr after `warning: `). */
export function warningMessage(target: string, warning: ScanWarning): string {
  if (warning.kind === "injection-phrase") {
    return `${target}: ${warning.path}:${warning.line}: possible prompt-injection phrase (${warning.rule} ${warning.fingerprint} ${warning.preview}); it reaches the agent as content`;
  }
  return `scan.allow entry #${warning.entry} (target ${target}, path ${warning.path}, rule ${warning.rule}, fingerprint ${warning.fingerprint}) matched nothing; remove it`;
}

/**
 * The report file of a target (docs/04 §5.4): `<target>.secrets.json`, with `.card` or `.notes`
 * before `.secrets.json` for a card or owner notes.
 */
export function scanReportPath(paths: WorkspacePaths, target: string, kind: ScanKind): string {
  const name = kind === "card" || kind === "notes" ? `${target}.${kind}` : target;
  return join(paths.reportsDir, `${name}.secrets.json`);
}

/** The JSON document of a scan. */
export function scanReportJson(result: ScanResult): object {
  return {
    target: result.target,
    kind: result.kind,
    passed: scanPassed(result),
    findings: result.findings.map(({ path, line, rules, fingerprint, preview }) => ({
      path,
      line,
      rules,
      fingerprint,
      preview,
    })),
    allowed: result.allowed.map(({ path, line, rule, fingerprint, entry }) => ({
      path,
      line,
      rule,
      fingerprint,
      entry,
    })),
    warnings: result.warnings,
    scanners: result.scanners,
  };
}

/** Writes `.askfolio/reports/<…>.secrets.json` atomically; returns its path. */
export async function writeScanReport(
  paths: WorkspacePaths,
  result: ScanResult,
  output: Output,
): Promise<string> {
  await realDirectory(paths.stateDir);
  await realDirectory(paths.reportsDir);
  const file = scanReportPath(paths, result.target, result.kind);
  await writeFileAtomic(file, `${JSON.stringify(scanReportJson(result), null, 2)}\n`, output);
  return file;
}

/** Prints the report block on stdout (failed scans) and every warning on stderr. */
export function printScanReport(result: ScanResult, output: Output): void {
  for (const line of formatScanReport(result)) output.line(line);
  for (const warning of result.warnings) output.warn(warningMessage(result.target, warning));
}
