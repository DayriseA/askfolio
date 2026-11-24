// The texts card URLs may come from (docs/04 §6.3): the README and every manifest of the filtered
// set, that is the build and package manifests (`isBuildManifest`) and those of §4.2 stage 7.
import { describe, expect, it } from "vitest";
import { isBuildManifest, urlSourcesOf } from "../../../src/cards/local/checks.js";

describe("isBuildManifest (docs/04 §6.3)", () => {
  it.each([
    "package.json",
    "packages/cli/package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "src/App.csproj",
    "composer.json",
    "Gemfile",
    "Dockerfile",
    "docker-compose.yml",
    "docker-compose.dev.yml",
    "Makefile",
    "tsconfig.json",
    ".github/workflows/ci.yml",
  ])("%s is a manifest", (path) => {
    expect(isBuildManifest(path)).toBe(true);
  });

  it.each([
    "README.md",
    "notes.txt",
    "data/config.yaml",
    "docker-compose.yaml",
    "compose.yml",
    // Only workflow files directly under the root's .github/workflows/ count.
    ".github/workflows/nested/ci.yml",
    "app/.github/workflows/ci.yml",
    ".github/ci.yml",
    "src/package.json.bak",
  ])("%s is not a manifest", (path) => {
    expect(isBuildManifest(path)).toBe(false);
  });
});

describe("urlSourcesOf", () => {
  it("reads the README, the build manifests and the stage-7 manifests, in path order", async () => {
    const paths = [
      ".github/workflows/ci.yml",
      ".github/workflows/nested/ci.yml",
      "README.md",
      "docker-compose.dev.yml",
      "docs/README.md",
      "lib/build.gradle.kts",
      "pubspec.yaml",
      "src/parser.ts",
    ];
    const read = async (path: string) => `text of ${path}`;
    expect(await urlSourcesOf(paths, "README.md", read)).toEqual([
      "text of .github/workflows/ci.yml",
      "text of README.md",
      "text of docker-compose.dev.yml",
      "text of lib/build.gradle.kts",
      "text of pubspec.yaml",
    ]);
    expect(await urlSourcesOf(["docs/README.md"], null, read)).toEqual([]);
  });
});
