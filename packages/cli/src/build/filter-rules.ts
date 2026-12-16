// The default lists and thresholds of the file filter pipeline (docs/04-snapshot-and-manifest.md
// §4.2), and the name-only rules that use them. Changing any list or number here changes which
// files a build keeps: bump `FILTER_RULES_VERSION` in the same change, so every project is
// re-filtered (docs/04 §4.3).
import picomatch from "picomatch";

/** Version of the default lists below (docs/04 §4.3), counted from 1. */
export const FILTER_RULES_VERSION = 2;

/**
 * Drop reasons recorded in `.askfolio/reports/<id>.filter.json`, in stage order (docs/04 §4.2,
 * "Drop reasons"). A file is recorded with the reason of the first stage that drops it.
 */
export const FILTER_REASONS = [
  "invalid-path", // 1: a path the snapshot cannot hold on every platform
  "git-metadata", // 2: `.git` entries and `.gitmodules`
  "submodule", // 2: the empty directory a submodule gitlink leaves
  "symlink", // 3: symbolic and hard links
  "case-collision", // 3
  "not-included", // 4: matches no `include` glob
  "excluded", // 4: matches a project `exclude` or a `defaults.exclude` glob
  "dependency-dir", // 5
  "sensitive-name", // 6
  "workspace-manifest", // 6: the workspace's own askfolio.yaml
  "lockfile", // 7
  "lfs-pointer", // 8
  "binary-extension", // 9
  "binary-content", // 10
  "encoding", // 11
  "generated", // 12: minified and generated
  "data-dump", // 13
  "notebook", // 14: unparsable notebook
  "too-large", // 15
] as const;
export type FilterReason = (typeof FILTER_REASONS)[number];

// Stage 1: paths. The limits are those of the snapshot validator (docs/04 §3.3 rule 10), applied
// to `projects/<id>/files/<path>`; the Windows rules make the filtered set, hence `filesHash`, the
// same on every platform.

/** Characters Windows refuses in a file name (besides control characters and `\`). */
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;
/** Device names Windows reserves, with or without an extension. */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
/** `git~1`: the NTFS short name that can alias `.git` (as git's own `.git` check). */
const NTFS_GIT_SHORT_NAME = /^git~[0-9]+$/i;
const CONTROL = /\p{Cc}/u;

/**
 * Why a path segment cannot be materialised on every platform, or `null`. `.`, `..` and empty
 * segments are not judged here: they are a path escape, refused before (`archive.ts`).
 */
export function invalidSegment(segment: string): string | null {
  if (segment.includes("�")) return "not valid UTF-8";
  if (CONTROL.test(segment)) return "control character";
  if (segment.includes("\\")) return "backslash";
  if (WINDOWS_FORBIDDEN.test(segment)) return "character not allowed on Windows";
  if (WINDOWS_RESERVED.test(segment)) return "name reserved on Windows";
  if (NTFS_GIT_SHORT_NAME.test(segment)) return "NTFS short name of .git";
  if (segment.endsWith(".") || segment.endsWith(" ")) return "trailing dot or space";
  return null;
}

// Stage 2: git metadata.

/** `.git` (any case: the same directory on case-insensitive file systems) or `.gitmodules`. */
export function isGitMetadata(segments: readonly string[]): boolean {
  return (
    segments.some((segment) => segment.toLowerCase() === ".git") ||
    segments.at(-1) === ".gitmodules"
  );
}

// Stage 5: dependency and build directories, matched as directory segments at any depth.

export const DEPENDENCY_DIRS: readonly string[] = Object.freeze([
  "node_modules",
  "bower_components",
  "jspm_packages",
  ".pnpm-store",
  ".yarn/cache",
  ".yarn/unplugged",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".tox",
  ".nox",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  "site-packages",
  "target",
  "build",
  "dist",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".output",
  ".angular",
  ".turbo",
  ".parcel-cache",
  ".cache",
  "coverage",
  ".nyc_output",
  "storybook-static",
  ".gradle",
  ".idea",
  "obj",
  "Pods",
  "Carthage",
  "DerivedData",
  ".dart_tool",
  ".pub-cache",
  "elm-stuff",
  "_build",
  "deps",
  ".terraform",
  ".serverless",
]);

const DEPENDENCY_DIR_SEGMENTS = DEPENDENCY_DIRS.map((dir) => dir.split("/"));

/**
 * The dependency or build directory a path lies under, as the POSIX prefix of the path that ends
 * with a name of the list, without a trailing `/`: the shortest one (the outermost match), a
 * two-segment name counting whole; `null` when no directory of the path (the file name aside)
 * has such a name.
 */
export function dependencyDirOf(segments: readonly string[]): string | null {
  const dirs = segments.length - 1;
  for (let end = 1; end <= dirs; end += 1) {
    for (const pattern of DEPENDENCY_DIR_SEGMENTS) {
      const start = end - pattern.length;
      if (start < 0) continue;
      if (pattern.every((segment, offset) => segments[start + offset] === segment)) {
        return segments.slice(0, end).join("/");
      }
    }
  }
  return null;
}

/** `true` when a directory of the path (not the file name) is a dependency or build directory. */
export function inDependencyDir(segments: readonly string[]): boolean {
  return dependencyDirOf(segments) !== null;
}

// Stage 6: sensitive file names, matched on the file name, case-insensitively.

export const SENSITIVE_NAMES: readonly string[] = Object.freeze([
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "*.kdbx",
  "id_rsa*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
  "credentials",
  "credentials.json",
  "*.tfstate",
  "*.tfstate.backup",
]);
/**
 * The last dot-separated parts that make a `.env.*` name an example file, kept (and scanned):
 * `.env.example`, `.env.owner.example`, `.env.docker.local.sample`, in any letter case.
 */
export const ENV_EXAMPLE_SUFFIXES: readonly string[] = Object.freeze([
  "example",
  "sample",
  "template",
]);

const NAME_OPTIONS = { dot: true, nocase: true } as const;
const isSensitiveName = picomatch([...SENSITIVE_NAMES], NAME_OPTIONS);

/** A name that starts with `.env.` and whose last dot-separated part is an example suffix. */
export function isEnvExample(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower.startsWith(".env.")) return false;
  return ENV_EXAMPLE_SUFFIXES.includes(lower.slice(lower.lastIndexOf(".") + 1));
}

export function isSensitive(name: string): boolean {
  return isSensitiveName(name) && !isEnvExample(name);
}

// Stage 7: lockfiles (dropped) and the manifests read with them (kept).

export const LOCKFILES: readonly string[] = Object.freeze([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "composer.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "pdm.lock",
  "Cargo.lock",
  "go.sum",
  "mix.lock",
  "pubspec.lock",
  "Podfile.lock",
  "Package.resolved",
  "packages.lock.json",
  "gradle.lockfile",
  "flake.lock",
]);

export function isLockfile(name: string): boolean {
  return LOCKFILES.includes(name);
}

/** The manifests that are also build and package manifests of docs/04 §6.3. */
export const PACKAGE_MANIFESTS: readonly string[] = Object.freeze([
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "composer.json",
  "Gemfile",
]);

export const MANIFESTS: readonly string[] = Object.freeze([
  ...PACKAGE_MANIFESTS,
  "pubspec.yaml",
  "mix.exs",
]);

export function isManifest(name: string): boolean {
  return MANIFESTS.includes(name) || name.endsWith(".csproj");
}

// Stage 8: Git LFS pointers.

/** "Files under 1 KiB". */
export const LFS_POINTER_MAX_BYTES = 1024;
export const LFS_POINTER_PREFIX = Buffer.from("version https://git-lfs.github.com/spec/v1");

// Stage 9: binaries by extension, case-insensitive.

export const BINARY_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    // images
    "png jpg jpeg gif bmp ico icns webp avif tif tiff psd ai eps heic svg",
    // fonts
    "ttf otf woff woff2 eot",
    // media
    "mp3 wav ogg flac aac m4a mp4 mov avi mkv webm",
    // archives
    "zip tar gz tgz bz2 xz 7z rar zst jar war ear whl nupkg apk aab ipa dmg iso deb rpm msi",
    // documents
    "pdf doc docx xls xlsx ppt pptx odt ods odp key pages numbers",
    // compiled
    "exe dll so dylib a lib o obj class pyc pyo pyd wasm bin dat node",
    // data and models
    "db sqlite sqlite3 mdb accdb parquet feather arrow h5 hdf5 npy npz pkl pickle pt pth onnx safetensors ckpt tflite",
    // misc (`*.swp`; `.DS_Store` is matched by name)
    "swp",
  ]
    .join(" ")
    .split(" "),
);
export const BINARY_NAMES: readonly string[] = Object.freeze([".ds_store"]);

/** The last segment of a POSIX path. */
export function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The extension of a file name, lowercase, without the dot; `""` for none or a dotfile. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function isBinaryByName(name: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(name)) || BINARY_NAMES.includes(name.toLowerCase());
}

// Stage 10: binaries by content.

/** A NUL byte in the first 8,000 bytes. */
export const NUL_SNIFF_BYTES = 8000;
/** More than 30% of the first 8 KiB in control characters other than tab, LF, CR and FF. */
export const CONTROL_SNIFF_BYTES = 8192;
export const CONTROL_MAX_RATIO = 0.3;

// Stage 12: minified and generated.

export const GENERATED_NAMES: readonly string[] = Object.freeze([
  "*.min.*",
  "*-min.js",
  "*.bundle.js",
  "*.chunk.js",
  "*.map",
  "*.pb.go",
  "*_pb2.py",
  "*_pb2_grpc.py",
  "*.g.dart",
  "*.freezed.dart",
  "*.designer.cs",
  "*.generated.*",
]);
const isGeneratedName = picomatch([...GENERATED_NAMES], NAME_OPTIONS);

/** Generated-file name patterns, matched on the file name, case-insensitively. */
export function hasGeneratedName(name: string): boolean {
  return isGeneratedName(name);
}

/** Markers searched, case-sensitively, in the first 5 lines. */
export const GENERATED_MARKERS: readonly string[] = Object.freeze([
  "@generated",
  "DO NOT EDIT",
  "auto-generated",
]);
export const GENERATED_HEADER_LINES = 5;
/** Non-prose files larger than 2 KiB with a line longer than 1,000 characters. */
export const MINIFIED_MIN_BYTES = 2048;
export const LONG_LINE_CHARS = 1000;
export const PROSE_EXTENSIONS: ReadonlySet<string> = new Set(["md", "mdx", "txt", "rst", "adoc"]);

// Stage 13: data dumps.

export const DATA_DUMP_EXTENSIONS: ReadonlySet<string> = new Set([
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "xml",
  "sql",
  "log",
]);
/** "Larger than 64 KiB". */
export const DATA_DUMP_MAX_BYTES = 65_536;

// Stage 14: notebooks.

/** A notebook is read up to this many times `maxFileBytes`; a larger one is `too-large`. */
export const NOTEBOOK_READ_FACTOR = 8;

export function isNotebook(name: string): boolean {
  return extensionOf(name) === "ipynb";
}

// meta.stack.languages: extension (lowercase) or file name → language. Programming and
// markup languages only; data, configuration and prose formats are not languages here.

const LANGUAGE_LIST: readonly (readonly [string, string])[] = [
  ["TypeScript", "ts tsx mts cts"],
  ["JavaScript", "js jsx mjs cjs"],
  ["Python", "py pyi"],
  ["Rust", "rs"],
  ["Go", "go"],
  ["Java", "java"],
  ["Kotlin", "kt kts"],
  ["Scala", "scala sc"],
  ["Groovy", "groovy gradle"],
  ["C", "c h"],
  ["C++", "cc cpp cxx c++ hpp hh hxx h++ ipp"],
  ["C#", "cs csx"],
  ["F#", "fs fsi fsx"],
  ["Visual Basic .NET", "vb"],
  ["Swift", "swift"],
  ["Objective-C", "m"],
  ["Objective-C++", "mm"],
  ["Ruby", "rb rake gemspec"],
  ["PHP", "php"],
  ["Perl", "pl pm"],
  ["Lua", "lua"],
  ["R", "r"],
  ["Julia", "jl"],
  ["Dart", "dart"],
  ["Elixir", "ex exs"],
  ["Erlang", "erl hrl"],
  ["Haskell", "hs"],
  ["OCaml", "ml mli"],
  ["Clojure", "clj cljs cljc edn"],
  ["Elm", "elm"],
  ["Zig", "zig"],
  ["Nim", "nim"],
  ["Crystal", "cr"],
  ["Solidity", "sol"],
  ["Shell", "sh bash zsh fish"],
  ["PowerShell", "ps1 psm1 psd1"],
  ["Batchfile", "bat cmd"],
  ["SQL", "sql"],
  ["HTML", "html htm"],
  ["CSS", "css"],
  ["SCSS", "scss"],
  ["Sass", "sass"],
  ["Less", "less"],
  ["Vue", "vue"],
  ["Svelte", "svelte"],
  ["Astro", "astro"],
  ["HCL", "tf hcl"],
  ["Protocol Buffer", "proto"],
  ["GraphQL", "graphql gql"],
  ["CMake", "cmake"],
  ["Dockerfile", "dockerfile"],
  ["Jupyter Notebook", "ipynb"],
];

export const LANGUAGE_BY_EXTENSION: ReadonlyMap<string, string> = new Map(
  LANGUAGE_LIST.flatMap(([language, extensions]) =>
    extensions.split(" ").map((extension) => [extension, language] as const),
  ),
);
export const LANGUAGE_BY_NAME: ReadonlyMap<string, string> = new Map([
  ["Dockerfile", "Dockerfile"],
  ["Containerfile", "Dockerfile"],
  ["Makefile", "Makefile"],
  ["makefile", "Makefile"],
  ["GNUmakefile", "Makefile"],
  ["CMakeLists.txt", "CMake"],
  ["Rakefile", "Ruby"],
  ["Jenkinsfile", "Groovy"],
]);

/** The language of a file name, or `null`. */
export function languageOf(name: string): string | null {
  return LANGUAGE_BY_NAME.get(name) ?? LANGUAGE_BY_EXTENSION.get(extensionOf(name)) ?? null;
}
