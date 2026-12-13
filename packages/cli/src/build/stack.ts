// `meta.stack` (docs/04-snapshot-and-manifest.md §3.1, §4.2 stage 7); `meta.stats` is computed
// by the files stage (`filter.ts`).
//
// Languages: the kept files whose extension or name is in the language table of
// `filter-rules.ts`, with their files and lines, sorted by lines (descending), then by name.
//
// Dependencies: the direct dependencies declared by the manifests that reach stage 7, the root
// manifest first, then by depth and path; within a manifest, runtime before development
// dependencies. Versions are resolved from the nearest lockfile in the manifest's directory or an
// ancestor for npm (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`),
// Python (`poetry.lock`, `uv.lock`) and Rust (`Cargo.lock`); Go versions come from `go.mod`
// itself (`// indirect` requirements are skipped). Other manifests contribute names with
// `version: null`, as does a dependency no lockfile resolves (a range is not a version). The
// first occurrence of an `(ecosystem, name)` pair wins; at most 40 are listed.
import { MAX_STACK_DEPENDENCIES, type ProjectMeta } from "@askfolio/shared";
import { parse as parseToml } from "smol-toml";
import { parseAllDocuments, parse as parseYaml } from "yaml";
import { languageOf } from "./filter-rules.js";

export type Stack = ProjectMeta["stack"];
export type Dependency = Stack["dependencies"][number];
export type Language = Stack["languages"][number];

/** A text file of the filtered set, by POSIX path. */
export type SourceText = { readonly path: string; readonly text: string };

// Languages

export function detectLanguages(
  files: Iterable<{ readonly path: string; readonly lines: number }>,
): Language[] {
  const byName = new Map<string, { files: number; lines: number }>();
  for (const file of files) {
    const language = languageOf(file.path.slice(file.path.lastIndexOf("/") + 1));
    if (language === null) continue;
    const entry = byName.get(language) ?? { files: 0, lines: 0 };
    entry.files += 1;
    entry.lines += file.lines;
    byName.set(language, entry);
  }
  return [...byName.entries()]
    .map(([name, entry]) => ({ name, files: entry.files, lines: entry.lines }))
    .sort((a, b) => b.lines - a.lines || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Helpers

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function depthOf(path: string): number {
  return path.split("/").length;
}

/** `dir` itself, then its ancestors up to the root (`""`). */
function selfAndAncestors(dir: string): string[] {
  const dirs = [dir];
  let current = dir;
  while (current !== "") {
    current = dirOf(current);
    dirs.push(current);
  }
  return dirs;
}

function joinPath(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`;
}

/** `path` relative to `dir`, an ancestor or itself (`""` when equal). */
function relativeTo(dir: string, path: string): string {
  if (dir === "") return path;
  return path === dir ? "" : path.slice(dir.length + 1);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseTomlSafe(text: string): unknown {
  try {
    return parseToml(text);
  } catch {
    return undefined;
  }
}

function parseYamlDocuments(text: string): unknown[] {
  try {
    return parseAllDocuments(text).flatMap((document) =>
      document.errors.length === 0 ? [document.toJS()] : [],
    );
  } catch {
    return [];
  }
}

function parseYamlSafe(text: string): unknown {
  try {
    return parseYaml(text);
  } catch {
    return undefined;
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Declared dependency: name and, when the manifest gives one, the requested range. */
type Declared = { readonly name: string; readonly range: string | null };

function keysOf(table: unknown, skip: (name: string) => boolean = () => false): Declared[] {
  if (!isObject(table)) return [];
  return Object.entries(table)
    .filter(([name]) => !skip(name))
    .map(([name, value]) => ({ name, range: typeof value === "string" ? value : null }));
}

// npm

type LockReader = (dir: string, name: string, range: string | null) => string | null;

/** The version of a dependency in `package-lock.json` / `npm-shrinkwrap.json`. */
function npmLockReader(text: string): LockReader | null {
  const lock = parseJson(text);
  if (!isObject(lock)) return null;
  const packages = isObject(lock.packages) ? lock.packages : null;
  const legacy = isObject(lock.dependencies) ? lock.dependencies : null;
  return (dir, name) => {
    if (packages !== null) {
      const candidates = [
        dir === "" ? `node_modules/${name}` : `${dir}/node_modules/${name}`,
        `node_modules/${name}`,
      ];
      for (const key of candidates) {
        const entry = packages[key];
        if (isObject(entry)) return stringOrNull(entry.version);
      }
    }
    if (legacy !== null && dir === "") {
      const entry = legacy[name];
      if (isObject(entry)) return stringOrNull(entry.version);
    }
    return null;
  };
}

/** `1.2.3(react@18.0.0)` or `1.2.3_react@18.0.0` → `1.2.3`; links are not versions. */
function pnpmVersion(value: unknown): string | null {
  const raw = isObject(value) ? value.version : value;
  const version = stringOrNull(raw);
  if (version === null || /^(?:link|file|workspace|portal):/.test(version)) return null;
  return version.replace(/\(.*$/, "").replace(/_.*$/, "") || null;
}

/**
 * `pnpm-lock.yaml`: the importer of the manifest's directory (`.` for the lock's own), or the
 * top-level tables of a lockfile without importers. Recent pnpm versions write several YAML
 * documents (the first one for pnpm's own environment); every document is read.
 */
function pnpmLockReader(text: string): LockReader | null {
  const documents = parseYamlDocuments(text).filter(isObject);
  if (documents.length === 0) return null;
  return (dir, name) => {
    for (const lock of documents) {
      const importer = isObject(lock.importers)
        ? lock.importers[dir === "" ? "." : dir]
        : dir === ""
          ? lock
          : null;
      if (!isObject(importer)) continue;
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const table = importer[field];
        if (isObject(table) && name in table) return pnpmVersion(table[name]);
      }
    }
    return null;
  };
}

/** `yarn.lock`, classic or Berry: descriptor (`name@range`, `name@npm:range`) → version. */
function yarnLockReader(text: string): LockReader {
  const versions = new Map<string, string>();
  let descriptors: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "" || line.startsWith("#")) continue;
    if (!/^\s/.test(line) && line.endsWith(":")) {
      descriptors = line
        .slice(0, -1)
        .split(/,\s*/)
        .map((descriptor) => descriptor.trim().replace(/^"|"$/g, ""));
      continue;
    }
    const version = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(line)?.[1];
    if (version !== undefined) {
      for (const descriptor of descriptors) versions.set(descriptor, version);
      descriptors = [];
    }
  }
  return (_dir, name, range) => {
    if (range === null) return null;
    return versions.get(`${name}@${range}`) ?? versions.get(`${name}@npm:${range}`) ?? null;
  };
}

const NPM_LOCKFILES: readonly [string, (text: string) => LockReader | null][] = [
  ["package-lock.json", npmLockReader],
  ["npm-shrinkwrap.json", npmLockReader],
  ["pnpm-lock.yaml", pnpmLockReader],
  ["yarn.lock", yarnLockReader],
];

// Python

/** PEP 503 normalised name. */
function pythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/** The name of a PEP 508 requirement string (`requests[socks]>=2.0; python_version>"3"`). */
function pep508Name(requirement: string): string | null {
  return /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/.exec(requirement)?.[1] ?? null;
}

/** `[[package]]` tables with `name` and `version` (`poetry.lock`, `uv.lock`, `Cargo.lock`). */
function packageVersions(text: string, normalise: (name: string) => string): Map<string, string[]> {
  const lock = parseTomlSafe(text);
  const versions = new Map<string, string[]>();
  if (!isObject(lock) || !Array.isArray(lock.package)) return versions;
  for (const entry of lock.package) {
    if (!isObject(entry) || typeof entry.name !== "string") continue;
    const version = stringOrNull(entry.version);
    if (version === null) continue;
    const key = normalise(entry.name);
    versions.set(key, [...(versions.get(key) ?? []), version]);
  }
  return versions;
}

/** The single resolved version of a name; `null` when absent or ambiguous. */
function single(versions: Map<string, string[]>, key: string): string | null {
  const found = [...new Set(versions.get(key) ?? [])];
  return found.length === 1 ? (found[0] ?? null) : null;
}

function pythonDeclared(manifest: Json): Declared[] {
  const declared: Declared[] = [];
  const project = isObject(manifest.project) ? manifest.project : {};
  const requirements = [
    ...(Array.isArray(project.dependencies) ? project.dependencies : []),
    ...(isObject(project["optional-dependencies"])
      ? Object.values(project["optional-dependencies"]).flatMap((group) =>
          Array.isArray(group) ? group : [],
        )
      : []),
  ];
  for (const requirement of requirements) {
    const name = typeof requirement === "string" ? pep508Name(requirement) : null;
    if (name !== null) declared.push({ name, range: null });
  }
  const tool = isObject(manifest.tool) ? manifest.tool : {};
  const poetry = isObject(tool.poetry) ? tool.poetry : {};
  const skipPython = (name: string) => name.toLowerCase() === "python";
  declared.push(...keysOf(poetry.dependencies, skipPython));
  if (isObject(poetry.group)) {
    for (const group of Object.values(poetry.group)) {
      if (isObject(group)) declared.push(...keysOf(group.dependencies, skipPython));
    }
  }
  declared.push(...keysOf(poetry["dev-dependencies"], skipPython));
  return declared;
}

// Rust

function cargoDeclared(manifest: Json): Declared[] {
  const tables = [
    manifest.dependencies,
    isObject(manifest.workspace) ? manifest.workspace.dependencies : undefined,
    manifest["build-dependencies"],
    manifest["dev-dependencies"],
  ];
  const declared: Declared[] = [];
  for (const table of tables) {
    if (!isObject(table)) continue;
    for (const [key, value] of Object.entries(table)) {
      // A renamed dependency names its crate with `package`.
      const name = isObject(value) && typeof value.package === "string" ? value.package : key;
      declared.push({ name, range: null });
    }
  }
  return declared;
}

// Go

function goRequirements(text: string): Dependency[] {
  const dependencies: Dependency[] = [];
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (inBlock) {
      if (line.startsWith(")")) {
        inBlock = false;
        continue;
      }
    } else if (/^require\s*\(\s*$/.test(line)) {
      inBlock = true;
      continue;
    }
    const spec = inBlock ? line : /^require\s+(.+)$/.exec(line)?.[1];
    if (spec === undefined || spec === "" || spec.startsWith("//")) continue;
    if (/\/\/\s*indirect\b/.test(spec)) continue;
    const match = /^(\S+)\s+(v\S+)/.exec(spec);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      dependencies.push({ ecosystem: "go", name: match[1], version: match[2] });
    }
  }
  return dependencies;
}

// Names only (version null)

function composerNames(manifest: Json): string[] {
  const platform = (name: string) =>
    name === "php" || name.startsWith("ext-") || name.startsWith("lib-") || !name.includes("/");
  return [...keysOf(manifest.require, platform), ...keysOf(manifest["require-dev"], platform)].map(
    (dependency) => dependency.name,
  );
}

function gemfileNames(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const name = /^\s*gem\s+["']([^"']+)["']/.exec(line)?.[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

function pubspecNames(manifest: Json): string[] {
  const names: string[] = [];
  for (const field of ["dependencies", "dev_dependencies"]) {
    const table = manifest[field];
    if (!isObject(table)) continue;
    for (const [name, value] of Object.entries(table)) {
      if (!(isObject(value) && "sdk" in value)) names.push(name);
    }
  }
  return names;
}

function mixNames(text: string): string[] {
  const start = text.search(/defp\s+deps\b/);
  if (start === -1) return [];
  const body = text.slice(start);
  const end = body.search(/\n\s*end\b/);
  const deps = end === -1 ? body : body.slice(0, end);
  return [...deps.matchAll(/\{\s*:([a-z_][a-zA-Z0-9_]*)\s*,/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

function csprojNames(text: string): string[] {
  return [...text.matchAll(/<PackageReference\b[^>]*\bInclude\s*=\s*"([^"]+)"/g)].flatMap(
    (match) => (match[1] === undefined ? [] : [match[1]]),
  );
}

// Assembly

/**
 * The direct dependencies of the project, from its manifests and lockfiles (all as they reach
 * stage 7: lockfiles are read here, then dropped).
 */
export function detectDependencies(
  manifests: readonly SourceText[],
  lockfiles: ReadonlyMap<string, string>,
): Dependency[] {
  const parsed = new Map<string, unknown>();
  const lockAt = <T>(dir: string, file: string, read: (text: string) => T | null): T | null => {
    const path = joinPath(dir, file);
    if (parsed.has(path)) return parsed.get(path) as T | null;
    const text = lockfiles.get(path);
    const reader = text === undefined ? null : read(text.replace(/^﻿/, ""));
    parsed.set(path, reader);
    return reader;
  };
  /** The nearest lockfile among `files`, as `[its directory, its reader]`. */
  const nearest = <T>(
    dir: string,
    files: readonly [string, (text: string) => T | null][],
  ): [string, T] | null => {
    for (const candidate of selfAndAncestors(dir)) {
      for (const [file, read] of files) {
        const reader = lockAt(candidate, file, read);
        if (reader !== null) return [candidate, reader];
      }
    }
    return null;
  };

  const ordered = [...manifests].sort(
    (a, b) => depthOf(a.path) - depthOf(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  const result: Dependency[] = [];
  const seen = new Set<string>();
  const add = (dependency: Dependency) => {
    const key = `${dependency.ecosystem}\0${dependency.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(dependency);
  };
  const names = (ecosystem: string, list: readonly string[]) => {
    for (const name of list) add({ ecosystem, name, version: null });
  };

  for (const manifest of ordered) {
    const dir = dirOf(manifest.path);
    const name = nameOf(manifest.path);
    const text = manifest.text.replace(/^﻿/, "");
    if (name === "package.json") {
      const json = parseJson(text);
      if (!isObject(json)) continue;
      const lock = nearest(dir, NPM_LOCKFILES);
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const dependency of keysOf(json[field])) {
          const version =
            lock === null
              ? null
              : lock[1](relativeTo(lock[0], dir), dependency.name, dependency.range);
          add({ ecosystem: "npm", name: dependency.name, version });
        }
      }
    } else if (name === "pyproject.toml") {
      const toml = parseTomlSafe(text);
      if (!isObject(toml)) continue;
      const lock = nearest(dir, [
        ["poetry.lock", (lockText: string) => packageVersions(lockText, pythonName)],
        ["uv.lock", (lockText: string) => packageVersions(lockText, pythonName)],
      ]);
      for (const dependency of pythonDeclared(toml)) {
        const version = lock === null ? null : single(lock[1], pythonName(dependency.name));
        add({ ecosystem: "pypi", name: dependency.name, version });
      }
    } else if (name === "Cargo.toml") {
      const toml = parseTomlSafe(text);
      if (!isObject(toml)) continue;
      const lock = nearest(dir, [
        ["Cargo.lock", (lockText: string) => packageVersions(lockText, (crate) => crate)],
      ]);
      for (const dependency of cargoDeclared(toml)) {
        const version = lock === null ? null : single(lock[1], dependency.name);
        add({ ecosystem: "cargo", name: dependency.name, version });
      }
    } else if (name === "go.mod") {
      for (const dependency of goRequirements(text)) add(dependency);
    } else if (name === "composer.json") {
      const json = parseJson(text);
      if (isObject(json)) names("packagist", composerNames(json));
    } else if (name === "Gemfile") {
      names("rubygems", gemfileNames(text));
    } else if (name === "pubspec.yaml") {
      const yaml = parseYamlSafe(text);
      if (isObject(yaml)) names("pub", pubspecNames(yaml));
    } else if (name === "mix.exs") {
      names("hex", mixNames(text));
    } else if (name.endsWith(".csproj")) {
      names("nuget", csprojNames(text));
    }
  }
  return result.slice(0, MAX_STACK_DEPENDENCIES);
}
