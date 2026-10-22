// The path resolver (docs/05-agent-runtime.md §3.1, docs/04-snapshot-and-manifest.md §10, docs/06
// T13, AGENTS.md rule 4): the one function every tool path goes through. In order:
//   1. reject input containing NUL, a backslash, a control character or a lone surrogate, or
//      longer than 512 UTF-8 bytes;
//   2. strip one leading `/` (S34); `""` and `.` mean the root;
//   3. normalise with POSIX rules (empty and `.` segments dropped); reject any `..` segment, even
//      one normalisation would absorb, and host-absolute forms (`//`, drive letters) (S79);
//   4. place the path in the view, segment by segment, as an allowed root or below one, or as a
//      synthesised ancestor directory;
//   5. join it to the version directory, `realpath` it, and require the real path to equal the
//      allowed real root or start with it plus the separator (CVE-2025-53109: the resolved path is
//      checked, not the requested one);
//   6. `lstat` every component below the version directory and refuse symbolic links (files are
//      later opened with `O_RDONLY | O_NOFOLLOW`, `READ_FLAGS`);
//   7. return `{ real, virtual, project?, tier? }`, the tier from the pinned manifest.
// Failures are `outside_scope` or `not_found` with the messages of docs/05 §3.1, never the real
// path. Nothing is folded: no case folding, no Unicode normalisation, no URL decoding, so `%2e%2e`
// and look-alike dots are literal names.
import { lstat, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import {
  notFoundMessage,
  type Tier,
  TOOL_ERROR_MESSAGES,
  TOOL_PATH_MAX_BYTES,
  type ToolError,
  type ToolErrorCode,
  toWellFormed,
} from "@askfolio/shared";
import type { SnapshotVersion } from "../snapshot/version.js";
import { place, projectOf, type ScopeView, type ViewProject } from "./scope-view.js";

export type Resolved = {
  /** Normalised virtual path: no leading, trailing or repeated `/`; `""` for the root. */
  readonly virtual: string;
  readonly segments: readonly string[];
  /** `<version dir>/<virtual path>`; never returned to the model. */
  readonly real: string;
  readonly type: "file" | "dir";
  /** A directory the view synthesises (the root, `profile`, `projects`, `projects/<id>`). */
  readonly synthetic: boolean;
  /** Bytes, for files; 0 for directories. */
  readonly size: number;
  readonly project?: ViewProject;
};

/** C0 and C1 control characters and DEL. */
const CONTROL = /\p{Cc}/u;
/** A drive letter (`C:`), absolute or drive-relative on Windows hosts. */
const DRIVE_LETTER = /^[A-Za-z]:/;

/**
 * Steps 1 to 3: the segments of a tool path, or `null` when it must be refused. Pure: no file
 * system access.
 */
export function parseVirtualPath(input: string): string[] | null {
  if (
    input.includes("\\") ||
    CONTROL.test(input) ||
    toWellFormed(input) !== input ||
    new TextEncoder().encode(input).length > TOOL_PATH_MAX_BYTES
  ) {
    return null;
  }
  const stripped = input.startsWith("/") ? input.slice(1) : input;
  if (stripped.startsWith("/") || DRIVE_LETTER.test(stripped)) return null;
  const segments = stripped.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) return null;
  return segments;
}

/** `project` and `tier` of a location, for results and errors. */
export function locatedFields(project: ViewProject | undefined): { project?: string; tier?: Tier } {
  return project === undefined ? {} : { project: project.id, tier: project.tier };
}

export function toolError(code: ToolErrorCode, message: string): ToolError {
  return { error: { code, message } };
}

export function outsideScope(): ToolError {
  return toolError("outside_scope", TOOL_ERROR_MESSAGES.outside_scope);
}

/** An error about a path that resolved inside the view: it carries the location (S79). */
export function locatedError(
  code: ToolErrorCode,
  message: string,
  virtual: string,
  project: ViewProject | undefined,
): ToolError {
  return { ...toolError(code, message), path: virtual, ...locatedFields(project) };
}

export function notFound(virtual: string, project: ViewProject | undefined): ToolError {
  return locatedError("not_found", notFoundMessage(virtual), virtual, project);
}

const versionRoots = new WeakMap<SnapshotVersion, Promise<string>>();

/** `realpath` of the version directory, computed once per version. */
function versionRoot(version: SnapshotVersion): Promise<string> {
  let root = versionRoots.get(version);
  if (root === undefined) {
    root = realpath(version.dir);
    versionRoots.set(version, root);
    root.catch(() => versionRoots.delete(version));
  }
  return root;
}

function within(real: string, root: string): boolean {
  return real === root || real.startsWith(root + sep);
}

/** Resolves a tool path through the view. Never throws; never returns content. */
export async function resolvePath(view: ScopeView, input: string): Promise<Resolved | ToolError> {
  const segments = parseVirtualPath(input);
  if (segments === null) return outsideScope();
  const placement = place(view, segments);
  if (placement === null) return outsideScope();

  const project = projectOf(view, segments);
  const virtual = segments.join("/");
  const dir = view.version.dir;
  const real = join(dir, ...segments);
  try {
    // Step 5: the canonical path must stay under the allowed real root, which must itself be the
    // root's expected place under the canonical version directory.
    const base = await versionRoot(view.version);
    const canonical = await realpath(real);
    if (placement.kind === "rooted") {
      const rootReal = await realpath(join(dir, ...placement.root));
      if (rootReal !== join(base, ...placement.root) || !within(canonical, rootReal)) {
        return outsideScope();
      }
    } else if (canonical !== join(base, ...segments)) {
      return outsideScope();
    }

    // Step 6: no component below the version directory may be a symbolic link.
    let current = dir;
    let type: "file" | "dir" = "dir";
    let size = 0;
    for (const [i, segment] of segments.entries()) {
      current = join(current, segment);
      const stats = await lstat(current);
      if (stats.isSymbolicLink()) return outsideScope();
      const last = i === segments.length - 1;
      if (stats.isDirectory()) {
        type = "dir";
        size = 0;
      } else if (stats.isFile() && last) {
        type = "file";
        size = stats.size;
      } else {
        return notFound(virtual, project);
      }
    }
    if (placement.kind === "synthetic" && type !== "dir") return notFound(virtual, project);

    return Object.freeze({
      virtual,
      segments: Object.freeze(segments),
      real,
      type,
      synthetic: placement.kind === "synthetic",
      size,
      ...(project === undefined ? {} : { project }),
    });
  } catch {
    // ENOENT, ENOTDIR, ENAMETOOLONG, ELOOP, EACCES and the rest: nothing the view can show.
    return notFound(virtual, project);
  }
}

export function isToolError(value: unknown): value is ToolError {
  return typeof value === "object" && value !== null && "error" in value;
}
