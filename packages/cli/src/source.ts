// Project sources (docs/04-snapshot-and-manifest.md §1.3, §4.1): an `https://` or `ssh://` URL, an
// scp-like `user@host:path`, or a local path to a git work tree (relative to the workspace). The
// source is kept exactly as the owner wrote it; only local paths are resolved, against the
// workspace root, when git runs.
import { isAbsolute, resolve } from "node:path";
import { type GitOptions, isGitWorkTree } from "./git.js";
import { quoted } from "./output.js";

export type SourceKind =
  | { readonly kind: "git"; readonly url: string }
  | { readonly kind: "local"; readonly path: string };

export type SourceProblem = { readonly message: string };

export const CREDENTIALS_MESSAGE =
  "credentials must not appear in askfolio.yaml; use your git credential helper or ssh agent";

/** `user@host:path`, git's scp-like syntax. User and host never start with `-` (option injection). */
const SCP_LIKE = /^[A-Za-z0-9_.][A-Za-z0-9_.~+-]*@[A-Za-z0-9[][A-Za-z0-9.:[\]-]*?:(?!\/\/).+$/;
/** `user:password@host:path`. */
const SCP_LIKE_WITH_PASSWORD = /^[^\s/\\@:]+:[^\s/\\@]*@[^\s/\\:@]+:.+$/;
/** A `scheme://` prefix. */
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
/** A Windows drive path: `C:\…` or `C:/…`. */
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/**
 * The kind of a source, or the §1.3 problem with it (insecure URL, credentials, unrecognised form).
 * Whether a local path is a git work tree is checked separately (`git.ts`).
 */
export function classifySource(source: string): SourceKind | SourceProblem {
  const scheme = SCHEME.exec(source)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme === "http") {
      return { message: `insecure source URL ${quoted(source)}: use https:// or ssh` };
    }
    if (scheme !== "https" && scheme !== "ssh") {
      return { message: `unrecognised source ${quoted(source)}` };
    }
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return { message: `unrecognised source ${quoted(source)}` };
    }
    // https: any user information is a credential (`user:pass@`, `token@`); ssh: a password.
    if (url.password !== "" || (scheme === "https" && url.username !== "")) {
      return { message: CREDENTIALS_MESSAGE };
    }
    if (url.hostname === "") return { message: `unrecognised source ${quoted(source)}` };
    return { kind: "git", url: source };
  }
  if (SCP_LIKE.test(source)) return { kind: "git", url: source };
  if (SCP_LIKE_WITH_PASSWORD.test(source)) return { message: CREDENTIALS_MESSAGE };
  if (DRIVE_PATH.test(source)) return { kind: "local", path: source };
  // Anything else with a colon before the first separator is a URL form git would interpret
  // (`host:path`, `ext::…`, `file:…`): not one of the accepted forms.
  const colon = source.indexOf(":");
  const separator = source.search(/[\\/]/);
  if (colon !== -1 && (separator === -1 || colon < separator)) {
    return { message: `unrecognised source ${quoted(source)}` };
  }
  if (source.startsWith("-") || source.trim() !== source || source.includes("\0")) {
    return { message: `unrecognised source ${quoted(source)}` };
  }
  return { kind: "local", path: source };
}

export function isSourceProblem(value: SourceKind | SourceProblem): value is SourceProblem {
  return "message" in value;
}

/** Absolute path of a local source, relative paths being relative to the workspace root. */
export function localSourcePath(workspaceRoot: string, path: string): string {
  return isAbsolute(path) || DRIVE_PATH.test(path) ? resolve(path) : resolve(workspaceRoot, path);
}

/** The problem of a local source that is not a git work tree, or `null` when it is one. */
export async function localSourceProblem(
  workspaceRoot: string,
  path: string,
  options: GitOptions,
): Promise<string | null> {
  return (await isGitWorkTree(localSourcePath(workspaceRoot, path), options))
    ? null
    : `local source ${quoted(path)} is not a git repository`;
}
