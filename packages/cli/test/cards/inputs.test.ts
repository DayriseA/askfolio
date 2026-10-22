// The input message (docs/04 §6.1, task 10 criterion 2): byte-identical across runs and across
// file orders, equal to the golden file; the tree collapse and the README choice.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CARD_README_MAX_BYTES, CARD_TREE_COLLAPSE_THRESHOLD } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { assembleCardInputs, cardTree } from "../../src/cards/inputs.js";
import {
  FIXTURE_FACTS,
  FIXTURE_FILES,
  fixtureConfig,
  fixtureProject,
  OWNER_NAME,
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

  it("picks the first README name present and truncates it to 24 KiB", async () => {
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

describe("cardTree", () => {
  it("lists every path up to the threshold", () => {
    const paths = ["a/b/c/d/e.ts", "x.ts"];
    expect(cardTree(paths)).toEqual(paths);
  });

  it("collapses directories deeper than 3 levels above the threshold", () => {
    const filler = Array.from(
      { length: CARD_TREE_COLLAPSE_THRESHOLD },
      (_, i) => `src/f${String(i).padStart(3, "0")}.ts`,
    );
    const deep = ["a/b/c/d/e.ts", "a/b/c/d/f/g.ts", "a/b/c/x.ts", "a/b/c/z/one.ts"];
    const tree = cardTree([...deep, ...filler].sort());
    expect(tree).toContain("a/b/c/d/ (2 files)");
    expect(tree).toContain("a/b/c/z/ (1 file)");
    expect(tree).toContain("a/b/c/x.ts");
    expect(tree).not.toContain("a/b/c/d/e.ts");
    expect(tree).toHaveLength(CARD_TREE_COLLAPSE_THRESHOLD + 3);
  });
});
