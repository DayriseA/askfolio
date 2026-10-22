// `list_files` (docs/05-agent-runtime.md §3.2): the entries of a directory of the view, `depth`
// levels down (1 to 3, default 1), sorted by virtual path in byte order, depth first, with sizes
// for files, at most `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` per page; `nextOffset` pages the rest.
// Directory paths end with `/`, which makes the byte order depth first (S79). Synthesised
// directories list what the view holds (`projects/` lists only the ids of the view); below an
// allowed root the real directory is read, and anything that is neither a regular file nor a
// directory (a symbolic link, a device) is left out.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  LIST_FILES_DEFAULT_DEPTH,
  type ListFilesEntry,
  type ListFilesInput,
  type ListFilesOutput,
  TOOL_ERROR_MESSAGES,
} from "@askfolio/shared";
import { isToolError, locatedError, locatedFields, resolvePath } from "./resolve.js";
import {
  isInsideFiles,
  place,
  projectOf,
  type ScopeView,
  syntheticChildren,
  type ViewProject,
} from "./scope-view.js";
import type { ToolOutcome } from "./trace.js";

type Collected = {
  readonly entry: ListFilesEntry;
  readonly key: Buffer;
  readonly segments: string[];
};

type Child = { readonly name: string; readonly type: "file" | "dir"; readonly size: number };

async function realChildren(real: string): Promise<Child[]> {
  const children: Child[] = [];
  for (const name of await readdir(real)) {
    const stats = await lstat(join(real, name));
    if (stats.isFile()) children.push({ name, type: "file", size: stats.size });
    else if (stats.isDirectory()) children.push({ name, type: "dir", size: 0 });
  }
  return children;
}

/** Children of a synthesised directory that exist on disk with the expected type. */
async function viewChildren(view: ScopeView, segments: string[], real: string): Promise<Child[]> {
  const children: Child[] = [];
  for (const child of syntheticChildren(view, segments)) {
    try {
      const stats = await lstat(join(real, child.name));
      if (child.type === "file" && stats.isFile()) children.push({ ...child, size: stats.size });
      else if (child.type === "dir" && stats.isDirectory()) children.push({ ...child, size: 0 });
    } catch {
      // Absent from the snapshot: not listed.
    }
  }
  return children;
}

async function collect(
  view: ScopeView,
  segments: string[],
  real: string,
  synthetic: boolean,
  levels: number,
  into: Collected[],
): Promise<void> {
  const children = synthetic ? await viewChildren(view, segments, real) : await realChildren(real);
  for (const child of children) {
    const childSegments = [...segments, child.name];
    const path = childSegments.join("/") + (child.type === "dir" ? "/" : "");
    const entry: ListFilesEntry = {
      path,
      ...locatedFields(projectOf(view, childSegments)),
      type: child.type,
      ...(child.type === "file" ? { size: child.size } : {}),
    };
    into.push({ entry, key: Buffer.from(path, "utf8"), segments: childSegments });
    if (child.type === "dir" && levels > 1) {
      const childSynthetic = synthetic && place(view, childSegments)?.kind === "synthetic";
      await collect(view, childSegments, join(real, child.name), childSynthetic, levels - 1, into);
    }
  }
}

export async function listFiles(
  view: ScopeView,
  input: ListFilesInput,
  maxEntries: number,
): Promise<ToolOutcome<ListFilesOutput>> {
  const resolved = await resolvePath(view, input.path ?? "");
  if (isToolError(resolved)) return { output: resolved };
  if (resolved.type !== "dir") {
    return {
      output: locatedError(
        "not_a_directory",
        TOOL_ERROR_MESSAGES.not_a_directory,
        resolved.virtual,
        resolved.project,
      ),
    };
  }

  const collected: Collected[] = [];
  await collect(
    view,
    [...resolved.segments],
    resolved.real,
    resolved.synthetic,
    input.depth ?? LIST_FILES_DEFAULT_DEPTH,
    collected,
  );
  collected.sort((a, b) => Buffer.compare(a.key, b.key));

  const offset = input.offset ?? 0;
  const page = collected.slice(offset, offset + maxEntries);
  const end = offset + page.length;
  const touches = new Map<string, ViewProject>();
  for (const { segments } of page) {
    const project = projectOf(view, segments);
    if (project !== undefined && isInsideFiles(segments)) touches.set(project.id, project);
  }
  return {
    output: {
      path: resolved.virtual === "" ? "" : `${resolved.virtual}/`,
      entries: page.map(({ entry }) => entry),
      total: collected.length,
      nextOffset: end < collected.length ? end : null,
    },
    touches: [...touches.values()],
  };
}
