#!/usr/bin/env node
// Size check of the widget (docs/08-widget.md section 12): a trigger threshold, not a fixed cap.
// Run by `pnpm build` after `vite build`. It always prints the gzipped size of
// `dist/askfolio-chat.js` and the last validated threshold of `size-budget.json`, and exits 1
// when the size exceeds that threshold by more than `MARGIN_BYTES`, or when the threshold file is
// malformed. Raising the threshold is a normal decision: append an entry with its justification
// to `size-budget.json` in the same commit as the increase.
// Usage: `node scripts/check-size.mjs [file] [--budget <path>]` (the tests pass their own files).
//
// `node scripts/check-size.mjs --report <file>…` only prints the gzipped size of each file, against
// no threshold, and exits 1 only when a file is missing: the headless client's two files (task 44),
// whose sizes the build prints for now without checking them (the owner's decision, 2026-11-16).
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** The margin above the validated threshold, 2 KB (docs/08-widget.md section 12). */
export const MARGIN_BYTES = 2 * 1024;

const DEFAULT_FILE = fileURLToPath(new URL("../dist/askfolio-chat.js", import.meta.url));
const DEFAULT_BUDGET = fileURLToPath(new URL("../size-budget.json", import.meta.url));
const BUDGET_NAME = "packages/widget/size-budget.json";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Gzipped size of `file`, at the default level of the `gzip` command. */
export function gzipSize(file) {
  return gzipSync(readFileSync(file), { level: 6 }).length;
}

/** A real calendar date written `YYYY-MM-DD` (`2026-13-45` is refused). */
function isDate(date) {
  if (typeof date !== "string" || !DATE.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Reads the threshold file and returns its last entry, the validated threshold. Throws with the
 * reason when the file is not valid JSON, an entry lacks `bytes`, `date` or `justification`, or a
 * date is earlier than the previous entry's.
 */
export function readThreshold(path) {
  let budget;
  try {
    budget = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error instanceof Error ? error.message : error}`);
  }
  const entries = budget?.thresholds;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`${path}: "thresholds" must be a non-empty array`);
  }
  entries.forEach((entry, index) => {
    const at = `${path}: thresholds[${index}]`;
    if (!Number.isInteger(entry?.bytes) || entry.bytes <= 0) {
      throw new Error(`${at}.bytes must be a positive integer`);
    }
    if (!isDate(entry.date)) {
      throw new Error(`${at}.date must be a YYYY-MM-DD date`);
    }
    // Same-day entries are allowed: two raises on one day are legitimate.
    if (index > 0 && entry.date < entries[index - 1].date) {
      throw new Error(`${at}.date must not be earlier than thresholds[${index - 1}].date`);
    }
    const justification = entry.justification;
    if (
      typeof justification !== "string" ||
      justification.trim() === "" ||
      /[\r\n]/.test(justification)
    ) {
      throw new Error(`${at}.justification must be one non-empty line`);
    }
  });
  return entries[entries.length - 1];
}

/**
 * Compares `size` with the validated `threshold`. Returns `ok`, the lines to print on stdout
 * (`ok`) or stderr (not `ok`).
 */
export function checkSize(name, size, threshold) {
  const limit = threshold.bytes + MARGIN_BYTES;
  const lines = [
    `${name}: ${size} bytes gzipped (${kb(size)}); validated threshold ${threshold.bytes} bytes (${threshold.date}), the build fails above ${limit} bytes`,
  ];
  const over = size - threshold.bytes;
  if (size > limit) {
    lines.push(
      `${name} is ${over} bytes (${kb(over)}) over the validated threshold, ${size - limit} bytes past its ${MARGIN_BYTES}-byte margin.`,
      `Find what grew the bundle (an import can bring a whole dependency). If the increase is intended, raise the threshold in the same commit: append { "bytes": ${size}, "date": "YYYY-MM-DD", "justification": "<what is added, how many KB, the alternatives considered>" } to "thresholds" in ${BUDGET_NAME} (docs/08-widget.md section 12).`,
    );
    return { ok: false, lines };
  }
  if (over > 0) {
    lines.push(
      `${name} is ${over} bytes over the validated threshold, within the ${MARGIN_BYTES}-byte margin: if the increase is intended, raise the threshold in ${BUDGET_NAME} with its justification.`,
    );
  } else if (-over > MARGIN_BYTES) {
    lines.push(
      `${name} is ${-over} bytes under the validated threshold: lower it with a new entry in ${BUDGET_NAME} so that the next increase is noticed.`,
    );
  }
  return { ok: true, lines };
}

function parseArgs(argv) {
  let file = DEFAULT_FILE;
  let budget = DEFAULT_BUDGET;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--budget") {
      budget = argv[i + 1];
      i += 1;
      if (!budget) throw new Error("--budget takes a path");
    } else {
      file = argv[i];
    }
  }
  return { file, budget };
}

/** The `--report` lines: each file's gzipped size, checked against no threshold. */
export function reportSizes(files) {
  return files.map((file) => {
    if (!existsSync(file)) throw new Error(`${file} is missing`);
    const size = gzipSize(file);
    return `${basename(file)}: ${size} bytes gzipped (${kb(size)}); not checked against a threshold`;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--report") {
  try {
    const files = process.argv.slice(3);
    if (files.length === 0) throw new Error("--report takes at least one file");
    for (const line of reportSizes(files)) console.log(line);
  } catch (error) {
    console.error(`check-size: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { file, budget } = parseArgs(process.argv.slice(2));
    const threshold = readThreshold(budget);
    const { ok, lines } = checkSize(basename(file), gzipSize(file), threshold);
    for (const line of lines) (ok ? console.log : console.error)(line);
    if (!ok) process.exit(1);
  } catch (error) {
    console.error(`check-size: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
