// Unit tests of the files stage parts: name rules, archive path checks, encoding and analysis,
// gitattributes semantics, notebooks, stack detection, and the `filesKey` property.
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { archiveSegments, extractArchive, pathUnder } from "../../src/build/archive.js";
import { analyzeFile, analyzeText, isBinaryContent, utf16Bom } from "../../src/build/encoding.js";
import { computeFilesKey, type FilesKeyInput } from "../../src/build/files-key.js";
import { dependencyDirWarning } from "../../src/build/filter.js";
import {
  dependencyDirOf,
  inDependencyDir,
  invalidSegment,
  isBinaryByName,
  isGitMetadata,
  isSensitive,
  languageOf,
} from "../../src/build/filter-rules.js";
import {
  generatedByContent,
  generatedByName,
  LinguistAttributes,
} from "../../src/build/generated.js";
import { isolatedGit, prepareCleanCache } from "../../src/build/isolated-git.js";
import { rewriteNotebook } from "../../src/build/notebook.js";
import { detectDependencies, detectLanguages } from "../../src/build/stack.js";
import { pathWithin } from "../../src/build/workspace-manifest.js";
import { CliError } from "../../src/errors.js";
import { git, tempDir } from "../helpers.js";
import { capture, FixtureRepo, gitOptions } from "./fixture.js";

describe("name rules", () => {
  test("stage 1: segments the snapshot or Windows cannot hold", () => {
    for (const bad of [
      "a:b",
      "a\\b",
      "x\u0007",
      "aux",
      "AUX.c",
      "con.txt",
      "nul",
      "com1.h",
      "lpt9",
      "name.",
      "name ",
      "q?",
      "a\uFFFDb",
      "git~1",
      "GIT~12",
    ]) {
      expect(invalidSegment(bad), bad).not.toBeNull();
    }
    for (const good of [
      "auxiliary.c",
      "console.ts",
      "README.md",
      ".env",
      "a b",
      "é.txt",
      "com10",
      "git~",
      "git~1a",
      "mygit~1",
    ]) {
      expect(invalidSegment(good), good).toBeNull();
    }
  });

  test("stage 1: escaping archive paths fail the project", () => {
    for (const name of [
      "/etc/passwd",
      "../x",
      "a/../../x",
      "a/./b",
      "a//b",
      "..\\x",
      "a\\..\\b",
      "C:/x",
      "",
    ]) {
      expect(() => archiveSegments(name, "c0ffee"), name).toThrow(CliError);
    }
    expect(archiveSegments("dir/", "c")).toEqual(["dir"]);
    // A letter and a colon is a legal name (dropped later as invalid-path), not a drive.
    expect(archiveSegments("x:y.txt", "c")).toEqual(["x:y.txt"]);
    expect(() => archiveSegments("C:\\x", "c")).toThrow(CliError);
    expect(archiveSegments("a/b.txt", "c")).toEqual(["a", "b.txt"]);
    expect(() => pathUnder("/root/files", [".."])).toThrow(CliError);
  });

  test("stage 2: .git in any case and .gitmodules", () => {
    expect(isGitMetadata([".git", "config"])).toBe(true);
    expect(isGitMetadata(["sub", ".GIT"])).toBe(true);
    expect(isGitMetadata(["x", ".gitmodules"])).toBe(true);
    expect(isGitMetadata([".gitignore"])).toBe(false);
    expect(isGitMetadata([".github", "workflows", "ci.yml"])).toBe(false);
  });

  test("stage 5: directory segments at any depth, multi-segment entries, never the file name", () => {
    expect(inDependencyDir(["node_modules", "x", "index.js"])).toBe(true);
    expect(inDependencyDir(["a", "b", "dist", "out.js"])).toBe(true);
    expect(inDependencyDir([".yarn", "cache", "pkg.zip"])).toBe(true);
    expect(inDependencyDir(["x", ".yarn", "unplugged", "a", "b.js"])).toBe(true);
    expect(inDependencyDir([".yarn", "releases", "yarn.cjs"])).toBe(false);
    expect(inDependencyDir(["scripts", "build"])).toBe(false);
    expect(inDependencyDir(["src", "distribution", "a.ts"])).toBe(false);
    expect(inDependencyDir(["pods", "a.swift"])).toBe(false);
    expect(inDependencyDir(["Pods", "x", "a.swift"])).toBe(true);
  });

  test("stage 5: a dropped path is reported under its outermost dependency directory", () => {
    expect(dependencyDirOf(["packages", "cli", "src", "build", "filter.ts"])).toBe(
      "packages/cli/src/build",
    );
    // Nested matches: the shortest prefix wins, whichever name of the list it ends with.
    expect(dependencyDirOf(["src", "build", "node_modules", "x", "index.js"])).toBe("src/build");
    expect(dependencyDirOf(["dist", "vendor", "a.js"])).toBe("dist");
    // A two-segment name counts whole, and is not cut to its first segment.
    expect(dependencyDirOf(["app", ".yarn", "cache", "pkg.zip"])).toBe("app/.yarn/cache");
    expect(dependencyDirOf([".yarn", "unplugged", "build", "x.js"])).toBe(".yarn/unplugged");
    expect(dependencyDirOf([".yarn", "releases", "yarn.cjs"])).toBeNull();
    // The file name is never a directory.
    expect(dependencyDirOf(["scripts", "build"])).toBeNull();
    expect(dependencyDirOf(["build"])).toBeNull();
  });

  test("stage 5: the warning lists directories by count, then byte order, at most 10", () => {
    const report = ".askfolio/reports/demo.filter.json";
    const dropped = (paths: string[]) =>
      paths.map((path) => ({ path, reason: "dependency-dir" as const }));
    expect(dependencyDirWarning("demo", [{ path: "a.ts", reason: "excluded" }], report)).toBeNull();
    expect(dependencyDirWarning("demo", dropped(["dist/a.js"]), report)).toBe(
      'demo: 1 tracked file dropped under directories named like dependency or build output: dist/ (1); if a directory holds source code, list "<directory>/**" under keep of demo in askfolio.yaml; otherwise list it under exclude, which also silences this warning; see .askfolio/reports/demo.filter.json',
    );
    const two = dependencyDirWarning(
      "demo",
      dropped([
        "b/build/x.ts",
        "a/build/y.ts",
        "out/z.js",
        "a/build/z.ts",
        "b/build/w.ts",
        "c/build/v.ts",
      ]),
      report,
    );
    expect(two).toContain(
      "demo: 6 tracked files dropped under directories named like dependency or build output: a/build/ (2), b/build/ (2), c/build/ (1), out/ (1); ",
    );
    const many = dependencyDirWarning(
      "demo",
      dropped([
        ...Array.from({ length: 12 }, (_, i) => `d${String(i).padStart(2, "0")}/dist/a.js`),
        "z/dist/a.js",
        "z/dist/b.js",
      ]),
      report,
    );
    expect(many).toContain(
      ": z/dist/ (2), d00/dist/ (1), d01/dist/ (1), d02/dist/ (1), d03/dist/ (1), d04/dist/ (1), d05/dist/ (1), d06/dist/ (1), d07/dist/ (1), d08/dist/ (1), and 3 more; ",
    );
    expect(many).toContain("demo: 14 tracked files dropped");
  });

  test("stage 6: sensitive names, case-insensitive, keeping the env examples", () => {
    for (const name of [
      ".env",
      ".env.local",
      ".env.example.local",
      ".env.example.bak",
      ".ENV.production",
      "server.pem",
      "tls.KEY",
      "id_rsa",
      "id_ed25519.pub",
      ".npmrc",
      "credentials",
      "credentials.json",
      "prod.tfstate",
      "prod.tfstate.backup",
      "vault.kdbx",
    ]) {
      expect(isSensitive(name), name).toBe(true);
    }
    for (const name of [
      ".env.example",
      ".env.sample",
      ".env.template",
      ".ENV.Example",
      ".env.owner.example",
      ".env.test.example",
      ".env.docker.local.sample",
      ".ENV.Local.Template",
      "env.ts",
      "keys.ts",
      "credentials.md",
    ]) {
      expect(isSensitive(name), name).toBe(false);
    }
  });

  test("stage 6: pathWithin places the workspace's askfolio.yaml in a source; a directory named ..portfolio inside the source is inside it", () => {
    const source = join(tmpdir(), "askfolio-path-within", "source");
    expect(pathWithin(source, join(source, "..portfolio", "askfolio.yaml"))).toBe(
      "..portfolio/askfolio.yaml",
    );
    expect(pathWithin(source, join(source, "askfolio.yaml"))).toBe("askfolio.yaml");
    expect(pathWithin(source, join(source, "..", "askfolio.yaml"))).toBeNull();
    expect(pathWithin(source, join(source, ".."))).toBeNull();
    expect(pathWithin(source, source)).toBeNull();
  });

  test("stage 9: binary extensions, case-insensitive", () => {
    for (const name of [
      "a.PNG",
      "b.woff2",
      "c.tar",
      "d.pyc",
      ".DS_Store",
      "f.swp",
      "g.safetensors",
    ]) {
      expect(isBinaryByName(name), name).toBe(true);
    }
    for (const name of ["a.ts", ".png", "Makefile", "x.png.txt"]) {
      expect(isBinaryByName(name), name).toBe(false);
    }
  });

  test("languages by extension and by name", () => {
    expect(languageOf("a.tsx")).toBe("TypeScript");
    expect(languageOf("Dockerfile")).toBe("Dockerfile");
    expect(languageOf("x.PY")).toBe("Python");
    expect(languageOf("README.md")).toBeNull();
    expect(languageOf("data.json")).toBeNull();
  });
});

describe("encoding and analysis (stages 10, 11)", () => {
  test("binary content: NUL in the first 8,000 bytes, or over 30% control characters", () => {
    expect(isBinaryContent(Buffer.from("a\0b"))).toBe(true);
    expect(isBinaryContent(Buffer.concat([Buffer.alloc(8000, 0x61), Buffer.from([0])]))).toBe(
      false,
    );
    expect(isBinaryContent(Buffer.from("\x01\x02\x03abcdef"))).toBe(true); // 3 of 9
    expect(isBinaryContent(Buffer.from("\x01\x02abcdef"))).toBe(false); // 2 of 8, 25%
    expect(isBinaryContent(Buffer.from("\t\n\r\f\t\n\r\fab"))).toBe(false);
    expect(isBinaryContent(Buffer.alloc(0))).toBe(false);
  });

  test("UTF-16 byte order marks", () => {
    expect(utf16Bom(Buffer.from([0xff, 0xfe, 0x61, 0]))).toBe("utf-16le");
    expect(utf16Bom(Buffer.from([0xfe, 0xff, 0, 0x61]))).toBe("utf-16be");
    expect(utf16Bom(Buffer.from([0xef, 0xbb, 0xbf]))).toBeNull();
  });

  async function file(content: Buffer | string): Promise<string> {
    const path = join(await tempDir("askfolio-enc-"), "f");
    await writeFile(path, content);
    return path;
  }

  test("CRLF and lone CR become LF, also across read chunks; lines count a final partial line", async () => {
    const text = `${"a".repeat(65_535)}\r\nb\rc`;
    const analysis = await analyzeFile(await file(text), "utf-8", 100_000);
    expect(analysis?.text).toBe(`${"a".repeat(65_535)}\nb\nc`);
    expect(analysis?.changed).toBe(true);
    expect(analysis?.lines).toBe(3);
    expect(analysis?.maxLineChars).toBe(65_535);
    expect(analyzeText("").lines).toBe(0);
    expect(analyzeText("a\n").lines).toBe(1);
    expect(analyzeText("a\nb").lines).toBe(2);
  });

  test("strict decoding: an invalid sequence anywhere is an encoding failure, even past the cap", async () => {
    const tail = Buffer.concat([Buffer.alloc(200_000, 0x61), Buffer.from([0xc3])]);
    expect(await analyzeFile(await file(tail), "utf-8", 1000)).toBeNull();
    const lone = Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x61, 0x00]); // unpaired surrogate
    expect(await analyzeFile(await file(lone), "utf-16le", 1000)).toBeNull();
    const big = await analyzeFile(await file("é".repeat(1000)), "utf-8", 100);
    expect(big?.text).toBeNull();
    expect(big?.bytes).toBe(2000);
    expect(big?.changed).toBe(false);
  });

  test("code points, not UTF-16 units, measure line length", () => {
    expect(analyzeText("😀".repeat(600)).maxLineChars).toBe(600);
  });
});

describe("stage 12: generated", () => {
  const attributes = new LinguistAttributes(
    new Map([
      [
        ".gitattributes",
        [
          "# comment",
          "*.gen.ts linguist-generated",
          "/top.js linguist-vendored=true",
          "third_party/** linguist-vendored",
          "third_party/keep.c -linguist-vendored",
          "dir/ linguist-generated",
          '"quoted name.txt" linguist-generated',
          "docs/*.md linguist-generated=false",
        ].join("\n"),
      ],
      ["pkg/.gitattributes", "local.ts linguist-generated\n/anchored.ts linguist-generated\n"],
      ["docs/.gitattributes", "*.md linguist-generated\nkept.md !linguist-generated\n"],
    ]),
  );

  test("gitattributes pattern semantics", () => {
    const generated = (path: string) => attributes.isGeneratedOrVendored(path);
    expect(generated("a/b/x.gen.ts")).toBe(true); // no slash: any depth
    expect(generated("top.js")).toBe(true); // anchored to the root
    expect(generated("sub/top.js")).toBe(false);
    expect(generated("third_party/x/y.c")).toBe(true);
    expect(generated("third_party/keep.c")).toBe(false); // a later line unsets it
    expect(generated("dir/file.ts")).toBe(false); // trailing slash: directories only
    expect(generated("quoted name.txt")).toBe(true);
    expect(generated("pkg/local.ts")).toBe(true);
    expect(generated("pkg/sub/local.ts")).toBe(true);
    expect(generated("local.ts")).toBe(false); // outside pkg/
    expect(generated("pkg/anchored.ts")).toBe(true);
    expect(generated("pkg/sub/anchored.ts")).toBe(false);
    expect(generated("docs/guide.md")).toBe(true); // the deeper file overrides =false
    expect(generated("docs/kept.md")).toBe(false); // unspecified again
  });

  test("names, case-insensitive", () => {
    const none = new LinguistAttributes(new Map());
    for (const path of [
      "a.min.js",
      "b.MIN.css",
      "c-min.js",
      "d.bundle.js",
      "e.chunk.js",
      "f.js.map",
      "g.pb.go",
      "h_pb2.py",
      "i_pb2_grpc.py",
      "j.g.dart",
      "k.freezed.dart",
      "Form1.Designer.cs",
      "l.generated.ts",
    ]) {
      expect(generatedByName(`src/${path}`, none), path).toBe(true);
    }
    expect(generatedByName("src/minimal.js", none)).toBe(false);
  });

  test("markers in the first 5 lines, long lines in non-prose files over 2 KiB", () => {
    const long = `${"x".repeat(1001)}\n${"y\n".repeat(600)}`;
    expect(generatedByContent("a.js", analyzeText(long))).toBe(true);
    expect(generatedByContent("a.md", analyzeText(long))).toBe(false);
    expect(
      generatedByContent("a.js", analyzeText(`${"x".repeat(1000)}\n${"y\n".repeat(600)}`)),
    ).toBe(false);
    expect(generatedByContent("a.js", analyzeText(`${"x".repeat(1001)}\n`))).toBe(false); // not over 2 KiB
    expect(generatedByContent("a.go", analyzeText("1\n2\n3\n4\n// DO NOT EDIT\n"))).toBe(true);
    expect(generatedByContent("a.go", analyzeText("1\n2\n3\n4\n5\n// DO NOT EDIT\n"))).toBe(false);
    expect(generatedByContent("a.ts", analyzeText("/* auto-generated */\n"))).toBe(true);
    expect(generatedByContent("a.ts", analyzeText("// @generated\n"))).toBe(true);
    expect(generatedByContent("a.ts", analyzeText("// do not edit\n"))).toBe(false); // case-sensitive
  });
});

describe("stage 14: notebooks", () => {
  test("rewrites code cells and drops what does not parse", () => {
    const rewritten = rewriteNotebook(
      JSON.stringify({
        cells: [{ cell_type: "code", source: [], outputs: [1], execution_count: 3 }],
        metadata: { widgets: {}, other: 1 },
      }),
    );
    expect(JSON.parse(rewritten ?? "")).toEqual({
      cells: [{ cell_type: "code", source: [], outputs: [], execution_count: null }],
      metadata: { other: 1 },
    });
    expect(rewriteNotebook("[]")).toBeNull();
    expect(rewriteNotebook('{"cells": 1}')).toBeNull();
    expect(rewriteNotebook("{")).toBeNull();
  });
});

describe("stack", () => {
  test("languages sorted by lines, then name", () => {
    expect(
      detectLanguages([
        { path: "a.py", lines: 5 },
        { path: "b.ts", lines: 5 },
        { path: "c.ts", lines: 1 },
        { path: "README.md", lines: 99 },
        { path: "d.go", lines: 9 },
      ]),
    ).toEqual([
      { name: "Go", files: 1, lines: 9 },
      { name: "TypeScript", files: 2, lines: 6 },
      { name: "Python", files: 1, lines: 5 },
    ]);
  });

  test("npm: pnpm importers, yarn classic and berry, package-lock of a workspace, no lockfile", () => {
    const manifests = [
      {
        path: "package.json",
        text: JSON.stringify({ dependencies: { a: "^1.0.0" }, devDependencies: { b: "~2.0.0" } }),
      },
      {
        path: "packages/web/package.json",
        text: JSON.stringify({ dependencies: { c: "^3.0.0", a: "^1.0.0" } }),
      },
    ];
    const pnpm = [
      "lockfileVersion: '9.0'",
      "importers:",
      "  .:",
      "    dependencies:",
      "      a:",
      "        specifier: ^1.0.0",
      "        version: 1.2.3(react@18.3.1)",
      "    devDependencies:",
      "      b:",
      "        specifier: ~2.0.0",
      "        version: 2.0.4",
      "  packages/web:",
      "    dependencies:",
      "      c:",
      "        specifier: ^3.0.0",
      "        version: link:../c",
    ].join("\n");
    expect(detectDependencies(manifests, new Map([["pnpm-lock.yaml", pnpm]]))).toEqual([
      { ecosystem: "npm", name: "a", version: "1.2.3" },
      { ecosystem: "npm", name: "b", version: "2.0.4" },
      { ecosystem: "npm", name: "c", version: null },
    ]);
    // pnpm 11 and later: a first document for pnpm's own environment, then the lockfile.
    const multi = `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies: {}
---
${pnpm}
`;
    expect(detectDependencies(manifests.slice(0, 1), new Map([["pnpm-lock.yaml", multi]]))).toEqual(
      [
        { ecosystem: "npm", name: "a", version: "1.2.3" },
        { ecosystem: "npm", name: "b", version: "2.0.4" },
      ],
    );
    const classic =
      '# yarn lockfile v1\n\n"a@^1.0.0":\n  version "1.0.9"\n\nb@~2.0.0, b@^2.0.0:\n  version "2.0.1"\n';
    expect(detectDependencies(manifests.slice(0, 1), new Map([["yarn.lock", classic]]))).toEqual([
      { ecosystem: "npm", name: "a", version: "1.0.9" },
      { ecosystem: "npm", name: "b", version: "2.0.1" },
    ]);
    const berry =
      '__metadata:\n  version: 6\n\n"a@npm:^1.0.0":\n  version: 1.1.0\n  resolution: "a@npm:1.1.0"\n';
    expect(detectDependencies(manifests.slice(0, 1), new Map([["yarn.lock", berry]]))[0]).toEqual({
      ecosystem: "npm",
      name: "a",
      version: "1.1.0",
    });
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "node_modules/a": { version: "1.0.1" },
        "packages/web/node_modules/c": { version: "3.1.0" },
      },
    });
    expect(detectDependencies(manifests, new Map([["package-lock.json", lock]]))).toEqual([
      { ecosystem: "npm", name: "a", version: "1.0.1" },
      { ecosystem: "npm", name: "b", version: null },
      { ecosystem: "npm", name: "c", version: "3.1.0" },
    ]);
    expect(detectDependencies(manifests.slice(0, 1), new Map())).toEqual([
      { ecosystem: "npm", name: "a", version: null },
      { ecosystem: "npm", name: "b", version: null },
    ]);
  });

  test("Python (PEP 621, Poetry; poetry.lock, uv.lock), Rust and Go", () => {
    const pyproject = `[project]\nname = "x"\ndependencies = ["Requests[socks]>=2.0", "numpy"]\n[tool.poetry.dependencies]\npython = "^3.12"\nflask = "^3"\n`;
    const uv = `[[package]]\nname = "requests"\nversion = "2.32.3"\n\n[[package]]\nname = "flask"\nversion = "3.0.3"\n`;
    expect(
      detectDependencies([{ path: "pyproject.toml", text: pyproject }], new Map([["uv.lock", uv]])),
    ).toEqual([
      { ecosystem: "pypi", name: "Requests", version: "2.32.3" },
      { ecosystem: "pypi", name: "numpy", version: null },
      { ecosystem: "pypi", name: "flask", version: "3.0.3" },
    ]);
    const cargo = `[package]\nname = "x"\n[dependencies]\nserde = { version = "1", features = ["derive"] }\nrand = "0.8"\nmy-alias = { package = "tokio", version = "1" }\n[dev-dependencies]\ninsta = "1"\n`;
    const cargoLock = `[[package]]\nname = "serde"\nversion = "1.0.210"\n\n[[package]]\nname = "rand"\nversion = "0.8.5"\n\n[[package]]\nname = "rand"\nversion = "0.7.3"\n\n[[package]]\nname = "tokio"\nversion = "1.40.0"\n`;
    expect(
      detectDependencies(
        [{ path: "crates/x/Cargo.toml", text: cargo }],
        new Map([["Cargo.lock", cargoLock]]),
      ),
    ).toEqual([
      { ecosystem: "cargo", name: "serde", version: "1.0.210" },
      { ecosystem: "cargo", name: "rand", version: null }, // two resolved versions: ambiguous
      { ecosystem: "cargo", name: "tokio", version: "1.40.0" },
      { ecosystem: "cargo", name: "insta", version: null },
    ]);
    const gomod =
      "module x\n\ngo 1.23\n\nrequire github.com/a/b v1.2.3\n\nrequire (\n\tgithub.com/c/d v0.4.0\n\tgolang.org/x/e v0.1.0 // indirect\n)\n";
    expect(detectDependencies([{ path: "go.mod", text: gomod }], new Map())).toEqual([
      { ecosystem: "go", name: "github.com/a/b", version: "v1.2.3" },
      { ecosystem: "go", name: "github.com/c/d", version: "v0.4.0" },
    ]);
  });

  test("names-only manifests, root first, deduplicated, at most 40", () => {
    const deps: Record<string, string> = {};
    for (let i = 0; i < 45; i += 1) deps[`dep-${String(i).padStart(2, "0")}`] = "1";
    const result = detectDependencies(
      [
        { path: "web/package.json", text: JSON.stringify({ dependencies: deps }) },
        {
          path: "Gemfile",
          text: "source 'https://rubygems.org'\ngem 'rails', '~> 7'\ngem \"puma\"\n",
        },
        {
          path: "composer.json",
          text: JSON.stringify({
            require: { php: ">=8", "ext-json": "*", "laravel/framework": "^11" },
          }),
        },
        {
          path: "app.csproj",
          text: '<Project><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>',
        },
        {
          path: "pubspec.yaml",
          text: "dependencies:\n  flutter:\n    sdk: flutter\n  http: ^1.2.0\n",
        },
        {
          path: "mix.exs",
          text: 'defp deps do\n  [\n    {:phoenix, "~> 1.7"},\n    {:jason, "~> 1.4"}\n  ]\nend\n',
        },
      ],
      new Map(),
    );
    expect(result).toHaveLength(40);
    expect(result.slice(0, 8)).toEqual([
      { ecosystem: "rubygems", name: "rails", version: null },
      { ecosystem: "rubygems", name: "puma", version: null },
      { ecosystem: "nuget", name: "Newtonsoft.Json", version: null },
      { ecosystem: "packagist", name: "laravel/framework", version: null },
      { ecosystem: "hex", name: "phoenix", version: null },
      { ecosystem: "hex", name: "jason", version: null },
      { ecosystem: "pub", name: "http", version: null },
      { ecosystem: "npm", name: "dep-00", version: null },
    ]);
  });
});

describe("filesKey", () => {
  /** A small deterministic PRNG (mulberry32), so the property test is reproducible. */
  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
  }

  const tiers = ["public", "private", "summary-only"] as const;

  function input(next: () => number): FilesKeyInput {
    const hex = () => Math.floor(next() * 16).toString(16);
    const globs = () =>
      Array.from({ length: Math.floor(next() * 3) }, () => `g${Math.floor(next() * 100)}/**`);
    return {
      commit: Array.from({ length: 40 }, hex).join(""),
      tier: tiers[Math.floor(next() * 3)] ?? "public",
      include: globs(),
      exclude: globs(),
      keep: globs(),
      defaultsExclude: globs(),
      limits: {
        maxFileBytes: 1 + Math.floor(next() * 4_194_304),
        maxProjectBytes: 1 + Math.floor(next() * 1e9),
        maxProjectFiles: 1 + Math.floor(next() * 1e5),
      },
    };
  }

  /** `base` with exactly one input changed. */
  function mutate(base: FilesKeyInput, field: number, next: () => number): FilesKeyInput {
    const bump = (n: number) => n + 1 + Math.floor(next() * 10);
    switch (field) {
      case 0:
        return {
          ...base,
          commit: `${base.commit.slice(0, -1)}${base.commit.endsWith("0") ? "1" : "0"}`,
        };
      case 1:
        return { ...base, tier: tiers[(tiers.indexOf(base.tier) + 1) % 3] ?? "public" };
      case 2:
        return { ...base, include: [...base.include, "extra/**"] };
      case 3:
        return { ...base, exclude: [...base.exclude, "extra/**"] };
      case 4:
        return { ...base, defaultsExclude: [...base.defaultsExclude, "extra/**"] };
      case 8:
        return { ...base, keep: [...base.keep, "extra/**"] };
      case 5:
        return {
          ...base,
          limits: { ...base.limits, maxFileBytes: bump(base.limits.maxFileBytes) },
        };
      case 6:
        return {
          ...base,
          limits: { ...base.limits, maxProjectBytes: bump(base.limits.maxProjectBytes) },
        };
      default:
        return {
          ...base,
          limits: { ...base.limits, maxProjectFiles: bump(base.limits.maxProjectFiles) },
        };
    }
  }

  test("changes when any input changes, and is stable otherwise", () => {
    const next = random(20261022);
    for (let run = 0; run < 200; run += 1) {
      const base = input(next);
      const key = computeFilesKey(base);
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(computeFilesKey(structuredClone(base))).toBe(key);
      for (let field = 0; field <= 8; field += 1) {
        expect(computeFilesKey(mutate(base, field, next)), `field ${field}`).not.toBe(key);
      }
    }
    // The workspace's askfolio.yaml in the repository: an input only when present.
    const plain = input(next);
    expect(computeFilesKey({ ...plain, workspaceManifest: null })).toBe(computeFilesKey(plain));
    expect(computeFilesKey({ ...plain, workspaceManifest: "askfolio.yaml" })).not.toBe(
      computeFilesKey(plain),
    );
    // A glob moved from one list to another is a different key.
    const base = input(next);
    expect(computeFilesKey({ ...base, include: ["a/**"], exclude: [] })).not.toBe(
      computeFilesKey({ ...base, include: [], exclude: ["a/**"] }),
    );
    expect(computeFilesKey({ ...base, exclude: ["a/**"], keep: [] })).not.toBe(
      computeFilesKey({ ...base, exclude: [], keep: ["a/**"] }),
    );
  });
});

describe("archive streaming", () => {
  test("a failing entry callback stops git and propagates its error", async () => {
    const repo = await FixtureRepo.create();
    for (let i = 0; i < 50; i += 1) await repo.file(`f${i}.txt`, "x".repeat(100_000));
    const commit = await repo.commit();
    const seen: string[] = [];
    const isolated = await isolatedGit(await tempDir(), await gitOptions(capture().output));
    const error = await extractArchive(
      repo.path,
      commit,
      isolated.options,
      isolated.attributesFile,
      async (entry) => {
        seen.push(entry.path);
        if (seen.length === 2) throw new CliError("internal_error", "stop");
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toBe("stop");
    expect(seen).toHaveLength(2);
  });

  test("an unknown commit is source_unreachable", async () => {
    const repo = await FixtureRepo.create();
    await repo.file("a.txt", "a\n");
    await repo.commit();
    const isolated = await isolatedGit(await tempDir(), await gitOptions(capture().output));
    const error = await extractArchive(
      repo.path,
      "e".repeat(40),
      isolated.options,
      isolated.attributesFile,
      async () => {},
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("source_unreachable");
  });
});

describe("prepareCleanCache", () => {
  test("the --verbose line of a rebuilt cache names why it is rebuilt", async () => {
    const root = await tempDir();
    let caches = 0;
    /** The reason the debug line `rebuilding <cache>: <reason>` gives for a cache `setUp` made. */
    const reasonOf = async (setUp: (cache: string) => Promise<unknown>): Promise<string> => {
      caches += 1;
      const cache = join(root, `cache-${caches}.git`);
      await setUp(cache);
      const captured = capture(true);
      const isolated = await isolatedGit(await tempDir(), await gitOptions(captured.output));
      await prepareCleanCache(cache, isolated);
      const prefix = `debug: rebuilding ${cache}: `;
      const line = captured
        .stderr()
        .split("\n")
        .find((text) => text.startsWith(prefix));
      return line?.slice(prefix.length) ?? "";
    };
    expect(
      await reasonOf(async (cache) => {
        await git(root, "init", "-q", "--bare", cache);
        await git(cache, "config", "filter.crypt.smudge", "cat");
      }),
    ).toBe("unexpected configuration filter.crypt.smudge");
    expect(
      await reasonOf(async (cache) => {
        await git(root, "init", "-q", "--bare", cache);
        await git(cache, "config", "core.bare", "false");
      }),
    ).toBe("not a bare repository");
    expect(
      await reasonOf(async (cache) => {
        await git(root, "init", "-q", "--bare", cache);
        await mkdir(join(cache, "objects", "info"), { recursive: true });
        await writeFile(join(cache, "objects", "info", "alternates"), "/elsewhere/objects\n");
      }),
    ).toBe("it borrows objects (objects/info/alternates)");
  });
});
