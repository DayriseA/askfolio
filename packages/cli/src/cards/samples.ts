// The sample heuristic of the card inputs (docs/04-snapshot-and-manifest.md §6.1): which filtered
// files the model reads, highest score first, ties by depth ascending then path in byte order, each
// truncated to its first 16 KiB, until the budget (120 KiB, 240 KiB for `summary-only`) is spent.
//
// Decisions (S68): the depth of a path is its number of directories (`main.ts` is 0, `src/main.ts`
// is 1); the rules are tried in this order and the first that matches gives the score: tests (20),
// manifests (100), design docs (90), entry points (80 − 5×depth), other source files
// (50 − 5×depth), so a manifest or an entry point under `test/` is a test; entry points and source
// files are files with a language of the `meta.stack` table; a score of 0 or less is never sampled;
// a sample that does not fit in the remaining budget is skipped and the next ones are tried.
//
// Changing a rule or a number here changes what the model reads: bump the version of every card
// prompt it affects (§6.2).
import type { Tier } from "@askfolio/shared";
import { byteOrder } from "../build/filter.js";
import { languageOf } from "../build/filter-rules.js";

const KIB = 1024;
/** Each sample holds at most the first 16 KiB of its file. */
export const SAMPLE_MAX_BYTES = 16 * KIB;
/** Total bytes of sample content per tier. */
export const SAMPLE_BUDGET_BYTES: { readonly [T in Tier]: number } = Object.freeze({
  public: 120 * KIB,
  private: 120 * KIB,
  "summary-only": 240 * KIB,
});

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

/**
 * Chooses the samples of a project: `read` returns the text of a filtered file. Returns them in
 * sampling order.
 */
export async function selectSamples(
  paths: Iterable<string>,
  tier: Tier,
  read: (path: string) => Promise<string>,
): Promise<Sample[]> {
  let remaining = SAMPLE_BUDGET_BYTES[tier];
  const samples: Sample[] = [];
  for (const path of rankSamples(paths)) {
    if (remaining <= 0) break;
    const { text, truncated } = truncateUtf8(await read(path), SAMPLE_MAX_BYTES);
    const size = Buffer.byteLength(text, "utf8");
    if (size > remaining) continue;
    remaining -= size;
    samples.push({ path, content: text, truncated });
  }
  return samples;
}
