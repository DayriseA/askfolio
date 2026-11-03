// The input message (docs/04 §6.1, task 10 criterion 2): byte-identical across runs and across
// file orders, equal to the golden file; the tree bound (task 33) and the README choice.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  CARD_LLM_TIMEOUT_MS,
  CARD_MAX_OUTPUT_TOKENS,
  CARD_README_MAX_BYTES,
  CARD_SAMPLE_BUDGET_BYTES,
  CARD_SAMPLE_MAX_BYTES,
  CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS,
  CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES,
  CARD_TREE_COLLAPSE_LEVELS,
  CARD_TREE_MAX_BYTES,
} from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  assembleCardInputs,
  type CollapsedTree,
  cardTree,
  collapseTree,
  moreEntriesEntry,
  treeBytes,
} from "../../src/cards/inputs.js";
import { readDoc, section, tableRows } from "../docs.js";
import {
  deepTreePaths,
  FIXTURE_FACTS,
  FIXTURE_FILES,
  fallbackTreePaths,
  fixtureConfig,
  fixtureProject,
  flatTreePaths,
  mixedTreePaths,
  OWNER_NAME,
  paddingPaths,
  shallowDirsTreePaths,
  writeFiles,
} from "./fixture.js";

const GOLDEN = new URL("./golden/input-message.json.golden", import.meta.url);

function filesOf(dir: string) {
  const local = (path: string) => join(dir, ...path.split("/"));
  return {
    read: (path: string) => readFile(local(path), "utf8"),
    size: async (path: string) => (await stat(local(path))).size,
  };
}

async function inputsFor(paths: readonly string[], dir: string) {
  const config = fixtureConfig("public");
  return assembleCardInputs({
    project: fixtureProject(config),
    ownerName: OWNER_NAME,
    facts: FIXTURE_FACTS,
    paths,
    files: filesOf(dir),
  });
}

/** A deterministic shuffle. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed;
  for (let i = result.length - 1; i > 0; i -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j] as T, result[i] as T];
  }
  return result;
}

describe("assembleCardInputs", () => {
  it("is byte-identical across runs and file orders, and matches the golden file", async () => {
    const dir = await writeFiles(FIXTURE_FILES);
    const paths = Object.keys(FIXTURE_FILES);
    const first = await inputsFor(paths, dir);
    const second = await inputsFor(paths, dir);
    const reordered = await inputsFor(shuffled(paths, 7), dir);
    const reversed = await inputsFor([...paths].reverse(), dir);
    expect(second.text).toBe(first.text);
    expect(reordered.text).toBe(first.text);
    expect(reversed.text).toBe(first.text);
    expect(first.text).toBe(await readFile(GOLDEN, "utf8"));
  });

  it("holds the documented parts in a fixed key order", async () => {
    const dir = await writeFiles(FIXTURE_FILES);
    const { message, readmePath } = await inputsFor(Object.keys(FIXTURE_FILES), dir);
    expect(Object.keys(message)).toEqual(["project", "facts", "tree", "readme", "samples"]);
    expect(Object.keys(message.project)).toEqual(["id", "title", "tier", "hints", "card", "owner"]);
    expect(message.project.card.context).toBeNull();
    expect(message.project.owner.name).toBe(OWNER_NAME);
    expect(message.facts.committedAt).toBe(FIXTURE_FACTS.committedAt);
    expect(readmePath).toBe("README.md");
    expect(message.samples.map((sample) => sample.path)).not.toContain("notes.txt");
    expect(message.samples.map((sample) => sample.path)).not.toContain("README.md");
  });

  it("picks the first README name present and truncates it to CARD_README_MAX_BYTES", async () => {
    const dir = await writeFiles({
      README: "plain",
      "README.txt": "é".repeat(CARD_README_MAX_BYTES),
      "docs/README.md": "not at the root",
    });
    const { message } = await inputsFor(["README", "README.txt", "docs/README.md"], dir);
    expect(message.readme?.path).toBe("README.txt");
    expect(message.readme?.truncated).toBe(true);
    expect(Buffer.byteLength(message.readme?.content ?? "")).toBe(CARD_README_MAX_BYTES);
    const none = await inputsFor(["docs/README.md"], dir);
    expect(none.message.readme).toBeNull();
  });

  it("writes absent owner fields as null and empty lists", async () => {
    const config = fixtureConfig("private", { hints: undefined, card: undefined });
    const dir = await writeFiles({ "a.ts": "x" });
    const { message } = await assembleCardInputs({
      project: fixtureProject(config),
      ownerName: OWNER_NAME,
      facts: FIXTURE_FACTS,
      paths: ["a.ts"],
      files: filesOf(dir),
    });
    expect(message.project.hints).toEqual({ languages: [], stack: [] });
    expect(message.project.card).toEqual({ role: null, context: null, facts: [], links: [] });
  });
});

/** `tree` as the message writes it (a key of the top-level object, two-space indent). */
function serialisedTree(entries: readonly string[]): string {
  const text = JSON.stringify({ tree: entries }, null, 2);
  return text.slice('{\n  "tree": '.length, -"\n}".length);
}

/** The shape of a tree, with the SHA-256 of its entries (one per line) as its golden value. */
function shapeOf(tree: CollapsedTree) {
  return {
    level: tree.level,
    omitted: tree.omitted,
    entries: tree.entries.length,
    bytes: treeBytes(tree.entries),
    sha256: createHash("sha256").update(tree.entries.join("\n"), "utf8").digest("hex"),
  };
}

describe("the tree bound (§6.1)", () => {
  it("has the documented constants", () => {
    expect(CARD_TREE_MAX_BYTES).toBe(48 * 1024);
    expect(CARD_TREE_COLLAPSE_LEVELS).toEqual([4, 3, 2, 1]);
  });

  it("counts the tree as the message writes it: brackets, indent, quotes, escapes, commas", () => {
    expect(treeBytes([])).toBe(2);
    // [, then per entry a line break, 4 spaces and its JSON string, a comma between entries,
    // then a line break, 2 spaces and ].
    expect(treeBytes(["a.ts", "é.ts"])).toBe(1 + (1 + 4 + 6) + 1 + (1 + 4 + 7) + 4);
    expect(treeBytes(['a"b'])).toBe(1 + (1 + 4 + 6) + 4);
    for (const entries of [["a.ts", "é.ts"], ['a"b', "c\\d", "tab\tname"], ["x"]]) {
      expect(Buffer.byteLength(serialisedTree(entries))).toBe(treeBytes(entries));
    }
  });

  it("lists every path that fits, however many and however deep: the 400-path rule is gone", () => {
    const paths = [
      ...Array.from({ length: 2000 }, (_, i) => `src/f${String(i).padStart(4, "0")}.ts`),
      "a/b/c/d/e/f.ts",
    ].sort();
    expect(treeBytes(paths)).toBeLessThanOrEqual(CARD_TREE_MAX_BYTES);
    expect(collapseTree(paths)).toEqual({
      entries: paths,
      collapsed: new Map(),
      level: null,
      omitted: 0,
    });
  });

  it("lists every path of a tree of exactly CARD_TREE_MAX_BYTES, and collapses one byte more", () => {
    const name = (i: number) => `d/${String(i).padStart(5, "0")}.ts`; // 10 bytes, 18 in the bound
    const count = Math.floor((CARD_TREE_MAX_BYTES - 4) / 18) - 1;
    const paths = Array.from({ length: count }, (_, i) => name(i));
    const rest = CARD_TREE_MAX_BYTES - treeBytes(paths);
    paths.push(`d/${"z".repeat(rest - 10)}`);
    expect(treeBytes(paths)).toBe(CARD_TREE_MAX_BYTES);
    expect(collapseTree(paths).level).toBeNull();
    paths[paths.length - 1] = `d/${"z".repeat(rest - 9)}`;
    expect(collapseTree(paths)).toEqual({
      entries: [`d/ (${count + 1} files)`],
      collapsed: new Map([[`d/ (${count + 1} files)`, "d/"]]),
      level: 1,
      omitted: 0,
    });
  });

  it("collapses at level 4 when that fits: a/b/c/d/ (N files), N counting every file below", () => {
    const paths = [
      ...paddingPaths(),
      "a/b/c/d/e.ts",
      "a/b/c/d/f/g.ts",
      "a/b/c/x.ts",
      "a/b/c/z/one.ts",
    ].sort();
    const tree = collapseTree(paths);
    expect(tree.level).toBe(4);
    expect(tree.entries).toEqual([
      "a/b/c/d/ (2 files)",
      "a/b/c/x.ts",
      "a/b/c/z/ (1 file)",
      "lib/generated/fixtures/padding/ (600 files)",
    ]);
    expect([...tree.collapsed]).toEqual([
      ["a/b/c/d/ (2 files)", "a/b/c/d/"],
      ["a/b/c/z/ (1 file)", "a/b/c/z/"],
      ["lib/generated/fixtures/padding/ (600 files)", "lib/generated/fixtures/padding/"],
    ]);
  });

  // Golden trees: the level each shape reaches, and its exact entries (their SHA-256).
  it.each([
    [
      "a flat project of 3,000 root files (sent whole by the 400-path rule)",
      flatTreePaths,
      {
        level: 1,
        omitted: 1111,
        entries: 1890,
        bytes: 49_145,
        sha256: "88f10bfa1ad2d809dbcee407e464f34f978561f9574bad40c2b5a064ef29c987",
      },
    ],
    [
      "a deep project",
      deepTreePaths,
      {
        level: 3,
        omitted: 0,
        entries: 1200,
        bytes: 46_804,
        sha256: "ea1b8a4aea1d797c3038efd04276bb0945e2445d60ee449d0cf8061e434fa1e9",
      },
    ],
    [
      "a mixed project",
      mixedTreePaths,
      {
        level: 2,
        omitted: 0,
        entries: 1103,
        bytes: 32_962,
        sha256: "6aef904f64df78a8a212b0bc126627d756e42dc6dff6d0db6dfb9ce44cd735ce",
      },
    ],
    [
      "many shallow files in directories",
      shallowDirsTreePaths,
      {
        level: 1,
        omitted: 0,
        entries: 30,
        bytes: 844,
        sha256: "b55942035ea262bf105be1d41955e598136626574f44d355da2093e70658f110",
      },
    ],
    [
      "a root of thousands of files and two directories",
      fallbackTreePaths,
      {
        level: 1,
        omitted: 1113,
        entries: 1890,
        bytes: 49_142,
        sha256: "1f1791f110f4825e343a7e92cced8be78da9db1bbc700d20f35e61561362de38",
      },
    ],
  ])("%s: golden tree within the bound", (_, paths, golden) => {
    const all = paths();
    expect(treeBytes(all)).toBeGreaterThan(CARD_TREE_MAX_BYTES);
    const tree = collapseTree(all);
    expect(shapeOf(tree)).toEqual(golden);
    expect(treeBytes(tree.entries)).toBeLessThanOrEqual(CARD_TREE_MAX_BYTES);
    expect(Buffer.byteLength(serialisedTree(tree.entries))).toBe(treeBytes(tree.entries));
    expect(cardTree(all)).toEqual(tree.entries);
  });

  it("a flat project keeps its first files in byte order, then (N more entries)", () => {
    const all = flatTreePaths();
    const tree = collapseTree(all);
    const kept = tree.entries.length - 1;
    expect(tree.entries.slice(0, kept)).toEqual(all.slice(0, kept));
    expect(tree.entries.at(-1)).toBe(moreEntriesEntry(all.length - kept));
    expect(tree.omitted).toBe(all.length - kept);
    expect(tree.collapsed.size).toBe(0);
    // One more file would not fit beside the last entry.
    const longer = [...all.slice(0, kept + 1), moreEntriesEntry(all.length - kept - 1)];
    expect(treeBytes(longer)).toBeGreaterThan(CARD_TREE_MAX_BYTES);
  });

  it("a deep project keeps one entry per directory 3 levels deep", () => {
    const tree = collapseTree(deepTreePaths());
    expect(tree.entries[0]).toBe("src/modules/mod-0000/ (3 files)");
    expect(tree.entries).toHaveLength(1200);
    expect(tree.collapsed.get("src/modules/mod-1199/ (3 files)")).toBe("src/modules/mod-1199/");
  });

  it("a mixed project lists its root files and scripts and collapses each app at level 2", () => {
    const tree = collapseTree(mixedTreePaths());
    expect(tree.entries).toContain("README.md");
    expect(tree.entries).toContain("scripts/task-299.sh");
    expect(tree.entries).toContain("apps/app-000/ (5 files)");
    expect(tree.entries.filter((entry) => entry.startsWith("apps/"))).toHaveLength(800);
    expect(tree.collapsed.get("apps/app-799/ (5 files)")).toBe("apps/app-799/");
  });

  it("many shallow files in directories collapse to one entry per root directory", () => {
    const tree = collapseTree(shallowDirsTreePaths());
    expect(tree.entries).toHaveLength(30);
    expect(tree.entries[0]).toBe("area-00/ (100 files)");
  });

  it("the cut tree keeps level-1 directories in byte order and maps only the kept ones", () => {
    const tree = collapseTree(fallbackTreePaths());
    expect(tree.entries[0]).toBe("apps/ (2 files)");
    expect(tree.entries).not.toContain("zeta/ (2 files)");
    expect([...tree.collapsed]).toEqual([["apps/ (2 files)", "apps/"]]);
    expect(tree.entries.at(-1)).toBe(moreEntriesEntry(tree.omitted));
  });

  it("writes (1 more entry) for one entry left out", () => {
    expect(moreEntriesEntry(1)).toBe("(1 more entry)");
    expect(moreEntriesEntry(415)).toBe("(415 more entries)");
  });

  it("keeps only the last entry when no level-1 entry fits beside it", () => {
    expect(collapseTree([`${"x".repeat(CARD_TREE_MAX_BYTES)}.ts`])).toEqual({
      entries: ["(1 more entry)"],
      collapsed: new Map(),
      level: 1,
      omitted: 1,
    });
  });

  it("bounds the tree as sent in the message, for names of 2 bytes", async () => {
    // 93 printable characters without "/", quotes and backslashes included: 8,649 root names.
    const chars = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter(
      (char) => char !== "/",
    );
    const paths = chars.flatMap((a) => chars.map((b) => a + b)).sort();
    expect(paths).toHaveLength(8649);
    const inputs = await assembleCardInputs({
      project: fixtureProject(fixtureConfig("public")),
      ownerName: OWNER_NAME,
      facts: FIXTURE_FACTS,
      paths,
      files: { read: async () => "", size: async () => 0 },
    });
    expect(inputs.treeOmitted).toBeGreaterThan(0);
    const start = inputs.text.indexOf('"tree": [') + '"tree": '.length;
    const end = inputs.text.indexOf("\n  ],", start) + "\n  ]".length;
    const sent = inputs.text.slice(start, end);
    expect(sent).toBe(serialisedTree(inputs.message.tree));
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(CARD_TREE_MAX_BYTES);
    expect(Buffer.byteLength(sent)).toBe(treeBytes(inputs.message.tree));
    // Counted as bytes plus one per entry, the whole tree (26 KiB) would have been sent: 86 KiB.
    expect(Buffer.byteLength(serialisedTree(paths))).toBeGreaterThan(80 * 1024);
  });

  it("assembleCardInputs sends the bounded tree and reports its level", async () => {
    const paths = mixedTreePaths();
    const inputs = await assembleCardInputs({
      project: fixtureProject(fixtureConfig("public")),
      ownerName: OWNER_NAME,
      facts: FIXTURE_FACTS,
      paths: [...paths].reverse(),
      files: {
        read: async (path: string) => (path === "README.md" ? "# Demo\n" : ""),
        size: async () => 0,
      },
    });
    expect(inputs.message.tree).toEqual(collapseTree(paths).entries);
    expect(inputs.treeLevel).toBe(2);
    expect(inputs.treeOmitted).toBe(0);
    expect(inputs.paths).toEqual(paths);
    expect(inputs.collapsed.get("apps/app-000/ (5 files)")).toBe("apps/app-000/");
  });
});

describe("the limits of docs/04 §6.1 and §6.3", () => {
  const doc = readDoc("04-snapshot-and-manifest.md");
  const kib = (value: string) => {
    const match = /^(\d+) KiB$/.exec(value);
    if (match?.[1] === undefined) throw new Error(`not a KiB value: ${value}`);
    return Number(match[1]) * 1024;
  };

  it("the limits table equals the constants of @askfolio/shared", () => {
    const rows = new Map(
      tableRows(section(doc, "### 6.1")).map(([name, value]) => [
        (name ?? "").replaceAll("`", ""),
        value ?? "",
      ]),
    );
    expect([...rows.keys()]).toEqual([
      "CARD_TREE_MAX_BYTES",
      "CARD_TREE_COLLAPSE_LEVELS",
      "CARD_README_MAX_BYTES",
      "CARD_SAMPLE_MAX_BYTES",
      "CARD_SAMPLE_BUDGET_BYTES",
      "CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES",
      // The sample score table follows.
      "100",
      "90",
      "80 − 5×depth",
      "50 − 5×depth",
      "20",
      "0",
    ]);
    expect(kib(rows.get("CARD_TREE_MAX_BYTES") ?? "")).toBe(CARD_TREE_MAX_BYTES);
    expect(rows.get("CARD_TREE_COLLAPSE_LEVELS")).toBe(CARD_TREE_COLLAPSE_LEVELS.join(", "));
    expect(kib(rows.get("CARD_README_MAX_BYTES") ?? "")).toBe(CARD_README_MAX_BYTES);
    expect(kib(rows.get("CARD_SAMPLE_MAX_BYTES") ?? "")).toBe(CARD_SAMPLE_MAX_BYTES);
    expect(kib(rows.get("CARD_SAMPLE_BUDGET_BYTES") ?? "")).toBe(CARD_SAMPLE_BUDGET_BYTES);
    expect(kib(rows.get("CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES") ?? "")).toBe(
      CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES,
    );
  });

  it("the call limits of §6.3 equal the constants", () => {
    const text = section(doc, "### 6.3");
    const thousands = (n: number) => n.toLocaleString("en-US");
    expect(text).toContain(`\`CARD_LLM_TIMEOUT_MS\` (${CARD_LLM_TIMEOUT_MS / 1000} s)`);
    expect(text).toContain(
      `\`CARD_MAX_OUTPUT_TOKENS\` (${thousands(CARD_MAX_OUTPUT_TOKENS)}; \`CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS\`, ${thousands(CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS)}, for \`summary-only\`)`,
    );
  });

  it("the worst case stays inside the documented margin at 3 bytes per token", () => {
    // §6.1: project and facts about 4 KiB, the prompt about 3,000 tokens, at most 110,000 tokens.
    const message = (samples: number) =>
      CARD_TREE_MAX_BYTES + CARD_README_MAX_BYTES + samples + 4 * 1024;
    const tokens = (bytes: number, output: number) => bytes / 3 + 3000 + output;
    expect(
      tokens(message(CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES), CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS),
    ).toBeLessThanOrEqual(110_000);
    expect(tokens(message(CARD_SAMPLE_BUDGET_BYTES), CARD_MAX_OUTPUT_TOKENS)).toBeLessThanOrEqual(
      110_000,
    );
  });
});

describe("the largest message, as sent", () => {
  // The §6.1 estimate counts raw sizes; the message also carries the JSON of the tree (indent,
  // quotes, comma and line break of each entry) and the escapes of the README and the samples.
  // A root of thousands of short names is the tree that spends the most on them.
  const code = 'export const value = "text";\n\tif (a < b) { run("x"); }\n'.repeat(700);
  const prose = "Askfolio answers questions about a portfolio.\n".repeat(800);
  const files = {
    read: async (path: string) => (path === "README.md" ? prose : code),
    size: async (path: string) => Buffer.byteLength(path === "README.md" ? prose : code),
  };

  it.each([
    ["summary-only", CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS],
    ["public", CARD_MAX_OUTPUT_TOKENS],
  ] as const)("%s: fits a window of 128,000 tokens at 3 bytes per token", async (tier, output) => {
    const inputs = await assembleCardInputs({
      project: fixtureProject(fixtureConfig(tier)),
      ownerName: OWNER_NAME,
      facts: FIXTURE_FACTS,
      paths: [...flatTreePaths(), "README.md"],
      files,
    });
    expect(inputs.treeOmitted).toBeGreaterThan(0);
    expect(inputs.message.readme?.truncated).toBe(true);
    const bytes = Buffer.byteLength(inputs.text, "utf8");
    expect(bytes / 3 + 3000 + output).toBeLessThanOrEqual(128_000);
  });
});
