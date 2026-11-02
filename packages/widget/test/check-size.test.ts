// @vitest-environment node
// The size check of docs/08-widget.md section 12: a trigger threshold read from
// `size-budget.json`, a 2 KB margin, and a failure that says how to raise the threshold. The
// script runs as the build runs it, on a synthetic bundle and threshold files under os.tmpdir().
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, test } from "vitest";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const checkSize = join(packageDir, "scripts/check-size.mjs");
const dir = mkdtempSync(join(tmpdir(), "askfolio-check-size-"));
const bundle = join(dir, "askfolio-chat.js");
writeFileSync(bundle, randomBytes(6000));
const size = gzipSync(readFileSync(bundle), { level: 6 }).length;
const MARGIN = 2048;

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let files = 0;
function budgetFile(content: unknown): string {
  files += 1;
  const path = join(dir, `size-budget-${files}.json`);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function entry(bytes: number, date = "2026-11-02") {
  return { bytes, date, justification: "Test entry: what is added, 1 KB, alternatives." };
}

function run(budget: string) {
  return spawnSync(process.execPath, [checkSize, bundle, "--budget", budget], { encoding: "utf8" });
}

function runWith(...thresholds: unknown[]) {
  return run(budgetFile({ thresholds }));
}

describe("check-size", () => {
  test("under the threshold: passes and prints the size and the threshold", () => {
    const result = runWith(entry(size + 100));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`askfolio-chat.js: ${size} bytes gzipped`);
    expect(result.stdout).toContain(`validated threshold ${size + 100} bytes (2026-11-02)`);
    expect(result.stdout).toContain(`fails above ${size + 100 + MARGIN} bytes`);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
  });

  test("at the threshold: passes without a note", () => {
    const result = runWith(entry(size));
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
  });

  test("far under the threshold: passes and suggests lowering it", () => {
    const result = runWith(entry(size + MARGIN + 1));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/bytes under the validated threshold: lower it/);
  });

  test("within the 2 KB margin: passes with a note", () => {
    const result = runWith(entry(size - 1000));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "1000 bytes over the validated threshold, within the 2048-byte margin",
    );
    expect(result.stdout).toContain("raise the threshold in packages/widget/size-budget.json");
  });

  test("exactly at the margin: passes", () => {
    expect(runWith(entry(size - MARGIN)).status).toBe(0);
  });

  test("one byte past the margin: fails", () => {
    const result = runWith(entry(size - MARGIN - 1));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("1 bytes past its 2048-byte margin");
  });

  test("above the margin: fails with a message that says how to raise the threshold", () => {
    const result = runWith(entry(size - 3000));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`askfolio-chat.js: ${size} bytes gzipped`);
    expect(result.stderr).toContain(
      "3000 bytes (2.9 KB) over the validated threshold, 952 bytes past its 2048-byte margin",
    );
    expect(result.stderr).toContain("raise the threshold in the same commit");
    expect(result.stderr).toContain(`{ "bytes": ${size}, "date": "YYYY-MM-DD"`);
    expect(result.stderr).toContain("what is added, how many KB, the alternatives considered");
    expect(result.stderr).toContain('"thresholds" in packages/widget/size-budget.json');
    expect(result.stderr).toContain("docs/08-widget.md section 12");
  });

  test("a raised threshold: the last entry is the validated one", () => {
    const low = entry(size - 3000, "2026-11-01");
    expect(runWith(low).status).toBe(1);
    const result = runWith(low, entry(size, "2026-11-03"));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`validated threshold ${size} bytes (2026-11-03)`);
  });

  test("two entries on the same day: allowed, the last one is the validated one", () => {
    const result = runWith(entry(size - 3000, "2026-11-03"), entry(size + 1, "2026-11-03"));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`validated threshold ${size + 1} bytes (2026-11-03)`);
  });

  test("a lowered threshold applies too", () => {
    const result = runWith(entry(size + 10_000, "2026-11-01"), entry(size - 3000, "2026-11-03"));
    expect(result.status).toBe(1);
  });

  test.each([
    ["invalid JSON", "{", /cannot read/],
    ["no thresholds", {}, /"thresholds" must be a non-empty array/],
    ["empty thresholds", { thresholds: [] }, /"thresholds" must be a non-empty array/],
    [
      "bytes not an integer",
      { thresholds: [{ ...entry(1), bytes: "36628" }] },
      /thresholds\[0\]\.bytes must be a positive integer/,
    ],
    [
      "bad date",
      { thresholds: [{ ...entry(size + 1), date: "2 Nov 2026" }] },
      /thresholds\[0\]\.date must be a YYYY-MM-DD date/,
    ],
    [
      "impossible date",
      { thresholds: [{ ...entry(size + 1), date: "2026-13-45" }] },
      /thresholds\[0\]\.date must be a YYYY-MM-DD date/,
    ],
    [
      "impossible day of the month",
      { thresholds: [{ ...entry(size + 1), date: "2026-02-30" }] },
      /thresholds\[0\]\.date must be a YYYY-MM-DD date/,
    ],
    [
      "a date earlier than the previous entry's",
      { thresholds: [entry(size + 1, "2026-11-03"), entry(size + 2, "2026-11-02")] },
      /thresholds\[1\]\.date must not be earlier than thresholds\[0\]\.date/,
    ],
    [
      "missing justification in a past entry",
      { thresholds: [{ bytes: 1, date: "2026-11-01" }, entry(size + 1)] },
      /thresholds\[0\]\.justification must be one non-empty line/,
    ],
    [
      "empty justification",
      { thresholds: [{ ...entry(size + 1), justification: "  " }] },
      /justification must be one non-empty line/,
    ],
    [
      "multi-line justification",
      { thresholds: [{ ...entry(size + 1), justification: "one\ntwo" }] },
      /justification must be one non-empty line/,
    ],
  ])("a malformed threshold file fails: %s", (_name, content, message) => {
    const result = run(budgetFile(content));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^check-size: /);
    expect(result.stderr).toMatch(message);
  });

  test("a missing threshold file fails", () => {
    const result = run(join(dir, "absent.json"));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/check-size: cannot read/);
  });

  test("the package's size-budget.json is well formed", () => {
    // The default threshold file, against the synthetic bundle (far under it).
    const result = spawnSync(process.execPath, [checkSize, bundle], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});
