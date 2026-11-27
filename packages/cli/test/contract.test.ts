// Contract checks against the specification and the source tree: the exit-code table of
// docs/07 §1.2 is the single mapping of `CLI_EXIT_CODES`, `process.env` is read only by the
// configuration module (task 07 criterion 9, AGENTS.md rule 11), and only `eval` reaches a model.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { CLI_EXIT_CODES, PACKAGE_NAME } from "../src/index.js";
import { readDoc, section, tableRows } from "./docs.js";

const srcDir = fileURLToPath(new URL("../src/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  );
}

describe("contract", () => {
  test("the package entry", () => {
    expect(PACKAGE_NAME).toBe("@askfolio/cli");
  });

  test("CLI_EXIT_CODES is the table of docs/07 §1.2", () => {
    const table = new Map<string, number>();
    for (const [code, , errors] of tableRows(section(readDoc("07-maintainer-cli.md"), "### 1.2"))) {
      for (const match of (errors ?? "").matchAll(/`([a-z_]+)`/g)) {
        table.set(match[1] ?? "", Number(code));
      }
    }
    expect(Object.fromEntries([...table].sort())).toEqual(
      Object.fromEntries(Object.entries(CLI_EXIT_CODES).sort()),
    );
  });

  test("process.env is read only in src/environment.ts", () => {
    const readers = sources(srcDir)
      .filter((path) => /process\.env\b/.test(readFileSync(path, "utf8")))
      .map((path) => relative(srcDir, path).replace(/\\/g, "/"));
    expect(readers).toEqual(["environment.ts"]);
  });

  test("only askfolio eval reaches a model: no other source imports the AI SDK (D23)", () => {
    const importers = sources(srcDir)
      .filter((path) =>
        /from\s+"(?:ai|@ai-sdk\/[^"]+)"|import\("(?:ai|@ai-sdk\/[^"]+)"\)/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => relative(srcDir, path).replace(/\\/g, "/"))
      .sort();
    expect(importers).toEqual(["eval/grader.ts", "eval/model.ts"]);
  });

  test("child processes are spawned with an argument array, never through a shell", () => {
    for (const path of sources(srcDir)) {
      const text = readFileSync(path, "utf8");
      for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:child_process"/g)) {
        expect(match[1]?.trim(), path).toBe("spawn");
      }
      expect(text, path).not.toMatch(/shell:\s*true/);
    }
  });

  test("CONVEX_DEPLOY_KEY is never read: it appears only in help and error texts (task 12)", () => {
    const uses: string[] = [];
    for (const path of sources(srcDir)) {
      const name = relative(srcDir, path).replace(/\\/g, "/");
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.includes("CONVEX_DEPLOY_KEY") || line.trimStart().startsWith("//")) continue;
        // A read would name it as a property or a key: env.CONVEX_DEPLOY_KEY, ["CONVEX_DEPLOY_KEY"].
        expect(line, name).not.toMatch(/\.CONVEX_DEPLOY_KEY|["'`]CONVEX_DEPLOY_KEY["'`]/);
        uses.push(name);
      }
    }
    // The push usage line (main.ts) and the state functions error (push/target-fly.ts).
    expect(uses.sort()).toEqual(["main.ts", "push/target-fly.ts"]);
  });
});
