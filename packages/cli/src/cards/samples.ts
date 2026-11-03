// The sample heuristic of the card inputs (docs/04-snapshot-and-manifest.md §6.1): which filtered
// files the model reads, highest score first, ties by depth ascending then path in byte order, each
// truncated to its first `CARD_SAMPLE_MAX_BYTES` (32 KiB), until the budget is spent:
// `CARD_SAMPLE_BUDGET_BYTES` (192 KiB), `CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES` (176 KiB) for
// `summary-only`.
//
// Decisions (S68): the depth of a path is its number of directories (`main.ts` is 0, `src/main.ts`
// is 1); the rules are tried in this order and the first that matches gives the score: tests (20),
// manifests (100), design docs (90), entry points (80 − 5×depth), other source files
// (50 − 5×depth), so a manifest or an entry point under `test/` is a test; entry points and source
// files are files with a language of the `meta.stack` table; a score of 0 or less is never sampled;
// a sample that does not fit in the remaining budget is skipped and the next ones are tried.
//
// Changing a rule or a number here changes what the API writer reads: bump
// `CARD_API_INPUTS_VERSION` (`inputs.ts`, §6.2), not the prompt versions.
import {
  CARD_SAMPLE_BUDGET_BYTES,
  CARD_SAMPLE_MAX_BYTES,
  CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES,
  type Tier,
} from "@askfolio/shared";
import { byteOrder } from "../build/filter.js";
import { languageOf } from "../build/filter-rules.js";

/** Total bytes of sample content for a card of `tier`. */
export function sampleBudget(tier: Tier): number {
  return tier === "summary-only" ? CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES : CARD_SAMPLE_BUDGET_BYTES;
}

/** Longest UTF-8 character: a cut at a character boundary removes at most 3 bytes. */
const MAX_CUT_BYTES = 3;

/** Build and package manifests: score 100. */
const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "composer.json",
  "Gemfile",
  "Dockerfile",
  "Makefile",
  "tsconfig.json",
]);
/** Design docs at any depth: score 90. */
const DESIGN_DOC_NAMES: ReadonlySet<string> = new Set([
  "ARCHITECTURE.md",
  "DESIGN.md",
  "CONTRIBUTING.md",
]);
/** Entry point stems (`main.*`, `index.*`, …) and names: score 80 − 5×depth. */
const ENTRY_POINT_STEMS: ReadonlySet<string> = new Set(["main", "index", "app", "server", "cli"]);
const ENTRY_POINT_NAMES: ReadonlySet<string> = new Set(["__main__.py", "lib.rs", "mod.rs"]);
/** Test directories, at any depth: score 20. */
const TEST_DIRS: ReadonlySet<string> = new Set(["test", "tests", "__tests__"]);

export const SCORE = Object.freeze({
  manifest: 100,
  designDoc: 90,
  entryPoint: 80,
  source: 50,
  test: 20,
  depthPenalty: 5,
});

function segmentsOf(path: string): string[] {
  return path.split("/");
}

/** Number of directories above the file. */
export function depthOf(path: string): number {
  return segmentsOf(path).length - 1;
}

/** `true` for the build and package manifests of the score table. */
export function isBuildManifest(path: string): boolean {
  const segments = segmentsOf(path);
  const name = segments[segments.length - 1] ?? "";
  if (MANIFEST_NAMES.has(name)) return true;
  if (name.startsWith("build.gradle") || name.endsWith(".csproj")) return true;
  if (name.startsWith("docker-compose") && name.endsWith(".yml")) return true;
  return (
    segments.length === 3 &&
    segments[0] === ".github" &&
    segments[1] === "workflows" &&
    name.endsWith(".yml")
  );
}

function isDesignDoc(segments: readonly string[], name: string): boolean {
  if (DESIGN_DOC_NAMES.has(name)) return true;
  if (segments[0] === "docs" && segments.length > 1 && name.endsWith(".md")) return true;
  const dirs = segments.slice(0, -1);
  return dirs.includes("adr") || dirs.includes("decisions");
}

function isTest(segments: readonly string[], name: string): boolean {
  if (segments.slice(0, -1).some((dir) => TEST_DIRS.has(dir))) return true;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return name.slice(0, dot).endsWith("_test") || /\.(?:test|spec)\./.test(name);
}

function isEntryPoint(segments: readonly string[], name: string): boolean {
  if (ENTRY_POINT_NAMES.has(name)) return true;
  if (segments.length === 3 && segments[0] === "cmd" && name === "main.go") return true;
  const dot = name.indexOf(".");
  return dot > 0 && ENTRY_POINT_STEMS.has(name.slice(0, dot));
}

/** The sample score of a filtered file (§6.1); 0 or less means never sampled. */
export function sampleScore(path: string): number {
  const segments = segmentsOf(path);
  const name = segments[segments.length - 1] ?? "";
  const depth = segments.length - 1;
  if (isTest(segments, name)) return SCORE.test;
  if (isBuildManifest(path)) return SCORE.manifest;
  if (isDesignDoc(segments, name)) return SCORE.designDoc;
  if (languageOf(name) === null) return 0;
  const base = isEntryPoint(segments, name) ? SCORE.entryPoint : SCORE.source;
  return base - SCORE.depthPenalty * depth;
}

/** The sampling order: score descending, then depth ascending, then path in byte order. */
export function rankSamples(paths: Iterable<string>): string[] {
  return [...paths]
    .map((path) => ({ path, score: sampleScore(path), depth: depthOf(path) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.depth - b.depth || byteOrder(a.path, b.path))
    .map((entry) => entry.path);
}

/** The first `maxBytes` bytes of `text` in UTF-8, cut at a character boundary. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  const bytes = Buffer.from(text, "utf8");
  let end = maxBytes;
  // Back up to the first byte of a character (continuation bytes are 10xxxxxx).
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

export type Sample = {
  readonly path: string;
  readonly content: string;
  readonly truncated: boolean;
};

/** How the card inputs read the filtered set. */
export type CardFiles = {
  /** The text of a filtered file. */
  readonly read: (path: string) => Promise<string>;
  /** Its size in bytes (the filtered set is UTF-8). */
  readonly size: (path: string) => Promise<number>;
};

/**
 * Chooses the samples of a project, in sampling order. A file that cannot fit in the remaining
 * budget, even truncated, is skipped without being read; the next ones are still tried (S68).
 */
export async function selectSamples(
  paths: Iterable<string>,
  tier: Tier,
  files: CardFiles,
): Promise<Sample[]> {
  let remaining = sampleBudget(tier);
  const samples: Sample[] = [];
  for (const path of rankSamples(paths)) {
    if (remaining <= 0) break;
    const bytes = await files.size(path);
    const least = bytes > CARD_SAMPLE_MAX_BYTES ? CARD_SAMPLE_MAX_BYTES - MAX_CUT_BYTES : bytes;
    if (least > remaining) continue;
    const { text, truncated } = truncateUtf8(await files.read(path), CARD_SAMPLE_MAX_BYTES);
    const size = Buffer.byteLength(text, "utf8");
    if (size > remaining) continue;
    remaining -= size;
    samples.push({ path, content: text, truncated });
  }
  return samples;
}
