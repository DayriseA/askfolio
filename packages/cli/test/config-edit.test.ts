// Edits of `askfolio.yaml` by `project add|update|remove`: the rest of the file stays byte for
// byte as written, comments and alignment included. The annotated example of docs/04 §1.1 mixes
// block and flow entries and trailing comments.

import { fencedBlocks, readDoc, section } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import {
  appendProjectText,
  checkEdit,
  type NewProject,
  removeProjectText,
  setProjectRefText,
} from "../src/config-edit.js";
import { type ParsedConfig, parseConfigText } from "../src/config-file.js";

const example =
  fencedBlocks(section(readDoc("04-snapshot-and-manifest.md"), "### 1.1"), "yaml")[0] ?? "";

function parsed(text: string): ParsedConfig {
  const result = parseConfigText(text);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.loaded;
}

const demo: NewProject = {
  id: "demo",
  title: "Demo: a project",
  source: "git@github.com:jane/demo.git",
  tier: "public",
};

/** `after` is `before` with `inserted` added at one place, and nothing else changed. */
function expectInsertion(before: string, after: string, inserted: string): void {
  const at = after.indexOf(inserted);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(after.slice(0, at) + after.slice(at + inserted.length)).toBe(before);
}

/** `after` is `before` without `text`, which occurs once in `before`. */
function expectRemoval(before: string, after: string, text: string): void {
  expect(before.split(text)).toHaveLength(2);
  expect(after).toBe(before.replace(text, ""));
}

describe("project add", () => {
  test("appends a block entry after the last project, everything else unchanged", () => {
    const text = appendProjectText(parsed(example), demo);
    expectInsertion(
      example,
      text,
      '  - id: demo\n    title: "Demo: a project"\n    source: git@github.com:jane/demo.git\n    tier: public\n',
    );
    expect(text.endsWith("    tier: public\n")).toBe(true);
    const config = checkEdit(text, (c) => c.projects.at(-1)?.id === "demo").config;
    expect(config.projects.at(-1)).toMatchObject(demo);
    expect(config.projects.at(-1)?.ref).toBeUndefined();
  });

  test("writes ref only when given", () => {
    const text = appendProjectText(parsed(example), { ...demo, ref: "v2.3.0" });
    expect(parseConfigText(text)).toMatchObject({ ok: true });
    expect(text).toContain("    ref: v2.3.0\n    tier: public\n");
  });

  test("`[]` alone on its line leaves no blank line", () => {
    const entry =
      '  - id: demo\n    title: "Demo: a project"\n    source: git@github.com:jane/demo.git\n    tier: public\n';
    const head = "version: 1\nowner: { name: Jane, emails: [] }\nprojects:\n";
    expect(appendProjectText(parsed(`${head}  []\nscan: {}\n`), demo)).toBe(
      `${head}${entry}scan: {}\n`,
    );
    expect(appendProjectText(parsed(`${head}  []`), demo)).toBe(`${head}${entry}`);
    expect(appendProjectText(parsed(`${head}  []  \n`), demo)).toBe(`${head}${entry}`);
  });

  test("turns `projects: []` into a block sequence", () => {
    const before =
      "version: 1\nowner:\n  name: Jane\n  emails: []\nprofile: profile/PROFILE.md\nprojects: []\n";
    const text = appendProjectText(parsed(before), demo);
    expect(text).toBe(
      'version: 1\nowner:\n  name: Jane\n  emails: []\nprofile: profile/PROFILE.md\nprojects:\n  - id: demo\n    title: "Demo: a project"\n    source: git@github.com:jane/demo.git\n    tier: public\n',
    );
    const commented =
      "version: 1\nowner: { name: Jane, emails: [] }\nprojects: []   # none yet\nscan: {}\n";
    expect(appendProjectText(parsed(commented), demo)).toBe(
      'version: 1\nowner: { name: Jane, emails: [] }\nprojects:   # none yet\n  - id: demo\n    title: "Demo: a project"\n    source: git@github.com:jane/demo.git\n    tier: public\nscan: {}\n',
    );
  });

  test("appends to a flow sequence in flow style", () => {
    const before =
      'version: 1\nowner: { name: Jane, emails: [] }\nprojects: [{ id: a, title: A, source: "../a", tier: public }]\n';
    const text = appendProjectText(parsed(before), demo);
    expectInsertion(
      before,
      text,
      ', { id: "demo", title: "Demo: a project", source: "git@github.com:jane/demo.git", tier: "public" }',
    );
    expect(checkEdit(text, (c) => c.projects.length === 2).config.projects[1]?.title).toBe(
      "Demo: a project",
    );
  });

  test("keeps CRLF line endings and Windows paths", () => {
    const before =
      "version: 1\r\nowner:\r\n  name: Jane\r\n  emails: []\r\nprojects:\r\n  - id: a\r\n    title: A\r\n    source: ../a\r\n    tier: public\r\n";
    const text = appendProjectText(parsed(before), { ...demo, source: "C:\\work\\demo" });
    expectInsertion(
      before,
      text,
      '  - id: demo\r\n    title: "Demo: a project"\r\n    source: C:\\work\\demo\r\n    tier: public\r\n',
    );
    expect(checkEdit(text, () => true).config.projects[1]?.source).toBe("C:\\work\\demo");
  });

  test("quotes values YAML would read as another type", () => {
    const text = appendProjectText(parsed(example), { ...demo, title: "123", ref: "1".repeat(40) });
    const added = checkEdit(text, () => true).config.projects.at(-1);
    expect(added?.title).toBe("123");
    expect(added?.ref).toBe("1".repeat(40));
  });
});

describe("project update --ref", () => {
  test("replaces an existing ref value only", () => {
    const text = setProjectRefText(parsed(example), "client-x-platform", "v2.4.0");
    expect(text).toBe(example.replace("ref: v2.3.0 ", "ref: v2.4.0 "));
  });

  test("replaces a ref with a trailing comment; adds ref after source when absent", () => {
    const text = setProjectRefText(parsed(example), "askfolio", "heads/release");
    expect(text).toBe(
      example.replace(
        "    ref: main                            # branch",
        "    ref: heads/release                            # branch",
      ),
    );
    const before =
      "version: 1\nowner: { name: J, emails: [] }\nprojects:\n  - id: a\n    title: A\n    source: ../a   # local\n    tier: public\n";
    expectInsertion(before, setProjectRefText(parsed(before), "a", "dev"), "    ref: dev\n");
  });

  test("adds ref to a flow entry", () => {
    const text = setProjectRefText(parsed(example), "billing-engine", "tags/v1");
    expectInsertion(example, text, ', ref: "tags/v1"');
    expect(checkEdit(text, () => true).config.projects[1]?.ref).toBe("tags/v1");
  });
});

describe("project remove", () => {
  test("removes a flow entry", () => {
    const text = removeProjectText(parsed(example), "billing-engine");
    const line = example.split("\n").find((l) => l.includes("id: billing-engine")) ?? "";
    expect(line).toMatch(/^ {2}- \{ id: billing-engine/);
    expectRemoval(example, text, `${line}\n`);
    expect(checkEdit(text, (c) => c.projects.length === 2)).toBeTruthy();
  });

  test("removes a block entry with the comment lines right above it", () => {
    const before = [
      "version: 1",
      "owner: { name: J, emails: [] }",
      "projects:   # in order",
      "  # the first one",
      "  - id: a",
      "    title: A   # short",
      "    source: ../a",
      "    tier: public",
      "  # the second one",
      "  - id: b",
      "    title: B",
      "    source: ../b",
      "    tier: public",
      "  # trailing note",
      "scan: {}",
      "",
    ].join("\n");
    const first = removeProjectText(parsed(before), "a");
    expectRemoval(
      before,
      first,
      "  # the first one\n  - id: a\n    title: A   # short\n    source: ../a\n    tier: public\n",
    );
    const second = removeProjectText(parsed(before), "b");
    expectRemoval(
      before,
      second,
      "  # the second one\n  - id: b\n    title: B\n    source: ../b\n    tier: public\n",
    );
    const both = removeProjectText(parsed(first), "b");
    expect(both).toBe(
      "version: 1\nowner: { name: J, emails: [] }\nprojects: []   # in order\n  # trailing note\nscan: {}\n",
    );
    expect(checkEdit(both, (c) => c.projects.length === 0)).toBeTruthy();
  });

  test("removing the only flow entry leaves an empty sequence", () => {
    const before =
      "version: 1\nowner: { name: J, emails: [] }\nprojects: [ { id: a, title: A, source: ../a, tier: public } ]\n";
    expect(removeProjectText(parsed(before), "a")).toBe(
      "version: 1\nowner: { name: J, emails: [] }\nprojects: []\n",
    );
  });
});
