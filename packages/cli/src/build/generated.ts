// Stage 12 of the file filter pipeline (docs/04-snapshot-and-manifest.md §4.2): minified and
// generated files, by name, by `linguist-generated` / `linguist-vendored` attributes, by a marker
// in the first 5 lines, or as non-prose files larger than 2 KiB with a line over 1,000 characters.
//
// Decision (docs/04 §4.2, S07): the attributes are not read with `git check-attr --source`, which
// needs git 2.40 (docs/07 §1.3 requires 2.30). They are evaluated here from the `.gitattributes`
// files of the pinned commit's tree, read with `git ls-tree` and `git cat-file` (so a
// `.gitattributes` marked `export-ignore` still counts), with gitattributes pattern semantics:
// a pattern without `/` matches the file name at any depth below its file's directory; a pattern
// with `/` matches the path relative to that directory; a trailing `/` matches directories only,
// hence no file; later lines override earlier ones and deeper files override shallower ones.
// `$GIT_DIR/info/attributes` and macro definitions are not read.
import picomatch from "picomatch";
import type { TextAnalysis } from "./encoding.js";
import {
  extensionOf,
  hasGeneratedName,
  LONG_LINE_CHARS,
  MINIFIED_MIN_BYTES,
  PROSE_EXTENSIONS,
} from "./filter-rules.js";

const LINGUIST_ATTRIBUTES = ["linguist-generated", "linguist-vendored"] as const;
type LinguistAttribute = (typeof LINGUIST_ATTRIBUTES)[number];

/** One attribute line: its matcher and the linguist states it sets (`undefined`: unspecified). */
type AttributeRule = {
  readonly matches: (relativePath: string, name: string) => boolean;
  readonly states: ReadonlyMap<LinguistAttribute, boolean | undefined>;
};

type AttributeFile = { readonly dir: string; readonly rules: readonly AttributeRule[] };

/** Unquotes a C-style quoted pattern (`"a\tb"`), as git writes paths with special characters. */
function unquote(quoted: string): string {
  const escapes: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };
  return quoted
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, sequence: string) =>
      sequence.length === 3
        ? String.fromCharCode(Number.parseInt(sequence, 8))
        : (escapes[sequence] ?? sequence),
    );
}

function splitLine(line: string): { pattern: string; tokens: string[] } | null {
  const trimmed = line.replace(/^\s+/, "");
  if (trimmed === "" || trimmed.startsWith("#")) return null;
  let pattern: string;
  let rest: string;
  if (trimmed.startsWith('"')) {
    let end = -1;
    for (let i = 1; i < trimmed.length; i += 1) {
      if (trimmed[i] === "\\") i += 1;
      else if (trimmed[i] === '"') {
        end = i;
        break;
      }
    }
    if (end === -1) return null;
    pattern = unquote(trimmed.slice(0, end + 1));
    rest = trimmed.slice(end + 1);
  } else {
    const space = trimmed.search(/\s/);
    pattern = space === -1 ? trimmed : trimmed.slice(0, space);
    rest = space === -1 ? "" : trimmed.slice(space);
  }
  return { pattern, tokens: rest.split(/\s+/).filter((token) => token !== "") };
}

function stateOf(token: string): [string, boolean | undefined] {
  if (token.startsWith("-")) return [token.slice(1), false];
  if (token.startsWith("!")) return [token.slice(1), undefined];
  const equals = token.indexOf("=");
  if (equals === -1) return [token, true];
  return [token.slice(0, equals), token.slice(equals + 1) !== "false"];
}

function compileRule(pattern: string, tokens: readonly string[]): AttributeRule | null {
  // Negative patterns are forbidden in attribute files, macros are not evaluated, and a pattern
  // with a trailing slash matches a directory, never a file.
  if (pattern.startsWith("!") || pattern.startsWith("[attr]") || pattern.endsWith("/")) return null;
  const states = new Map<LinguistAttribute, boolean | undefined>();
  for (const token of tokens) {
    const [name, state] = stateOf(token);
    if ((LINGUIST_ATTRIBUTES as readonly string[]).includes(name)) {
      states.set(name as LinguistAttribute, state);
    }
  }
  if (states.size === 0) return null;
  const options = { dot: true };
  if (!pattern.includes("/")) {
    const match = picomatch(pattern, options);
    return { matches: (_path, name) => match(name), states };
  }
  const match = picomatch(pattern.replace(/^\//, ""), options);
  return { matches: (path) => match(path), states };
}

/** The linguist attributes of a commit: `.gitattributes` path → content. */
export class LinguistAttributes {
  readonly #files: AttributeFile[];

  constructor(files: ReadonlyMap<string, string>) {
    this.#files = [...files.entries()]
      .map(([path, content]) => {
        const slash = path.lastIndexOf("/");
        const rules: AttributeRule[] = [];
        for (const line of content.split(/\r?\n/)) {
          const parsed = splitLine(line);
          if (parsed === null) continue;
          try {
            const rule = compileRule(parsed.pattern, parsed.tokens);
            if (rule !== null) rules.push(rule);
          } catch {
            // A pattern picomatch cannot compile matches nothing.
          }
        }
        return { dir: slash === -1 ? "" : path.slice(0, slash), rules };
      })
      .filter((file) => file.rules.length > 0)
      .sort((a, b) => depth(a.dir) - depth(b.dir) || (a.dir < b.dir ? -1 : 1));
  }

  /** `true` when `path` is marked `linguist-generated` or `linguist-vendored`. */
  isGeneratedOrVendored(path: string): boolean {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const states = new Map<LinguistAttribute, boolean | undefined>();
    for (const file of this.#files) {
      if (file.dir !== "" && !path.startsWith(`${file.dir}/`)) continue;
      const relative = file.dir === "" ? path : path.slice(file.dir.length + 1);
      for (const rule of file.rules) {
        if (!rule.matches(relative, name)) continue;
        for (const [attribute, state] of rule.states) states.set(attribute, state);
      }
    }
    return LINGUIST_ATTRIBUTES.some((attribute) => states.get(attribute) === true);
  }
}

function depth(dir: string): number {
  return dir === "" ? 0 : dir.split("/").length;
}

/** Stage 12 by name or attribute: decided before the content is looked at. */
export function generatedByName(path: string, attributes: LinguistAttributes): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return hasGeneratedName(name) || attributes.isGeneratedOrVendored(path);
}

/** Stage 12 by content: a header marker, or a long line in a non-prose file over 2 KiB. */
export function generatedByContent(name: string, text: TextAnalysis): boolean {
  if (text.headerMarker) return true;
  return (
    !PROSE_EXTENSIONS.has(extensionOf(name)) &&
    text.bytes > MINIFIED_MIN_BYTES &&
    text.maxLineChars > LONG_LINE_CHARS
  );
}
