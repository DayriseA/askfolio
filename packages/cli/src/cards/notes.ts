// The owner notes of a card (docs/04-snapshot-and-manifest.md §1, §6.1, §6.7, D24, S101 (a)-(c)):
// a UTF-8 text file of the workspace that `card.notes` of a project names, holding the owner's
// context for its card. Each command reads the notes of a project once (`readOwnerNotes`) and uses
// those captured bytes for everything: `card prepare` copies them into the prepared directory as
// `owner-notes.md`; their SHA-256 is an input of `cardKey` and of `ownerInputsSha256`; the number
// check reads them; and the scan runs on them (kind `notes`, under the project id, with the path as
// `askfolio.yaml` writes it), never on the file opened again.
//
// Two faults are the workspace's, not one project's (`notesOverlaps`, docs/04 §1.3): a `card.notes`
// path inside the local source directory of any declared project (that project's repository would
// deliver the notes again, as untrusted data under `files/`, and the snapshot would ship them for a
// `public` or `private` project), or equal to the profile's path (the profile is published whole).
// They are found when `askfolio.yaml` is loaded (`checkConfig`), so every command refuses the
// workspace whatever project it selects, the one whose repository holds the notes included, and
// `project remove` too: the message says that `askfolio.yaml` is to be edited by hand, and how
// (S102 (b)). A local source that holds the whole workspace (`source: .`) holds every notes path:
// its message says so and names the remedies that work, a checkout of its own or no notes
// (S102 (a)). `project add` refuses a new source that holds declared notes, before it writes
// anything, with the remedies of that case (`notesOverlaps` with `context: "add"`).
//
// A declared file that cannot be used fails its project with `invalid_config` (exit 3), the
// message naming the path and what to do: missing or unreadable (a parent that is a file, a link
// loop), not a regular file (a directory, a symbolic link), inside `.askfolio/`, which the CLI
// owns, outside the workspace through a linked directory, not UTF-8 text, or over
// `defaults.limits.maxNotesChars` characters (code points). The reader also applies the two
// workspace rules to the file it is about to read, on real paths. Nothing of the notes enters the
// snapshot but what the card states.
//
// Decisions (this module, docs/04 §1.3, §6.7): the hash is of the file's bytes; a UTF-8 byte order
// mark is not counted as a character; paths are compared as written and after `realpath`, so a
// link cannot hide any of the cases above.
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { type AskfolioConfig, codePointLength, type ProjectConfig } from "@askfolio/shared";
import { CliError } from "../errors.js";
import { classifySource, isSourceProblem, localSourcePath } from "../source.js";
import type { WorkspacePaths } from "../workspace.js";

/** The name of the notes in a prepared directory, and the value of `ownerNotes` in `input.json`. */
export const OWNER_NOTES_FILE = "owner-notes.md";

/** The owner notes of a project, read once from the workspace. */
export type OwnerNotes = {
  /** The path as `askfolio.yaml` writes it (`card.notes`), relative to the workspace. */
  readonly path: string;
  /** The bytes read: what is copied, hashed and scanned. */
  readonly bytes: Uint8Array;
  readonly text: string;
  /** SHA-256 of `bytes`, lowercase hex. */
  readonly sha256: string;
  /** Characters (code points) of `text`. */
  readonly chars: number;
};

const quoted = (value: string) => JSON.stringify(value);

function notesError(id: string, path: string, problem: string, fix: string): CliError {
  return new CliError("invalid_config", `owner notes ${quoted(path)} of ${id} ${problem}; ${fix}`);
}

/** `true` when `path` is `dir` or lies under it (both real paths). */
function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
}

/** The real path of `path`, or `null` when it cannot be resolved. */
async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/**
 * Where a workspace rule is applied: when `askfolio.yaml` is loaded, or by the reader of the notes
 * (`workspace`: no command runs until the file is edited), or by `project add` on the source it
 * would add (`add`: nothing was written, the file still loads).
 */
export type OverlapContext = "workspace" | "add";

/** What every command of a refused workspace must be told (S102 (b)). */
const EDIT_BY_HAND =
  "no command runs until askfolio.yaml is edited by hand, askfolio project remove included: ";

/**
 * The message of notes inside the local source directory of project `other` (docs/04 §1.3);
 * `whole` is the source as written when that directory holds the whole workspace (`source: .`),
 * where no notes path can work (S102 (a)).
 */
function insideSourceMessage(
  id: string,
  path: string,
  other: string,
  whole: string | null,
  context: OverlapContext,
): string {
  const cause =
    whole === null
      ? "which would publish them as a file"
      : `whose source ${quoted(whole)} holds the whole workspace, so no file of the workspace can hold owner notes while ${other} keeps that source`;
  let remedy: string;
  if (context === "add") {
    remedy =
      whole === null
        ? `move them out of it, for example to notes/${id}.md, and update card.notes of ${id} in askfolio.yaml`
        : `add ${other} from a checkout of its own, for example repos/${other}, or remove card.notes of ${id} from askfolio.yaml`;
  } else {
    const fix =
      whole === null
        ? `move the notes out of it, for example to notes/${id}.md, and update card.notes of ${id}`
        : `check ${other} out in a directory of its own, for example repos/${other}, and set its source to that path`;
    remedy = `${EDIT_BY_HAND}${fix}, or remove card.notes of ${id}, or remove the entry of project ${other}`;
  }
  return `owner notes ${quoted(path)} of ${id} lie inside the source repository of project ${other}, ${cause}; ${remedy}; the copy the repository keeps stays a file of ${other} until exclude of ${other} in askfolio.yaml lists it or ${other} is pinned to a commit without it`;
}

/** The message of notes that are the profile file (docs/04 §1.3). */
function profileMessage(id: string, path: string, profile: string): string {
  return `owner notes ${quoted(path)} of ${id} are the profile file (profile: ${quoted(profile)}), which is published whole; ${EDIT_BY_HAND}keep the notes in a file of their own, for example notes/${id}.md, and update card.notes of ${id}, or remove card.notes of ${id}, or remove the entry of project ${id}`;
}

/** A path as written (resolved, links not followed) and its real path when it resolves. */
type Located = { readonly lexical: string; readonly real: string | null };

/**
 * The real path of `path`; when it does not exist, that of its nearest existing ancestor joined
 * with the rest, so a missing file under a linked directory is still compared where the link leads.
 */
async function realOfNearest(path: string): Promise<string | null> {
  const rest: string[] = [];
  let current = path;
  for (;;) {
    const real = await realOrNull(current);
    if (real !== null) return join(real, ...rest);
    const parent = dirname(current);
    if (parent === current) return null;
    rest.unshift(basename(current));
    current = parent;
  }
}

async function locate(path: string): Promise<Located> {
  const lexical = resolve(path);
  return { lexical, real: await realOfNearest(lexical) };
}

/** Whether `inner` is `outer` or lies under it, as written or after resolving links. */
function overlaps(inner: Located, outer: Located): boolean {
  return (
    within(inner.lexical, outer.lexical) ||
    (inner.real !== null && outer.real !== null && within(inner.real, outer.real))
  );
}

/** What the workspace rules read of `askfolio.yaml`. */
type OverlapConfig = {
  readonly profile: string;
  readonly projects: readonly {
    readonly id: string;
    readonly source: string;
    readonly card?: { readonly notes?: string | undefined } | undefined;
  }[];
};

/**
 * The first workspace rule the notes at `notes` (of project `id`, written `path`) break, as its
 * message, or `null`: inside the local source directory of a declared project, or the profile file.
 * A source that holds the whole workspace comes first: moving the notes cannot help there.
 */
async function overlapOf(
  root: string,
  config: OverlapConfig,
  id: string,
  path: string,
  notes: Located,
  context: OverlapContext,
): Promise<string | null> {
  const workspace = await locate(root);
  let first: string | null = null;
  for (const other of config.projects) {
    const source = classifySource(other.source);
    if (isSourceProblem(source) || source.kind !== "local") continue;
    const dir = await locate(localSourcePath(root, source.path));
    if (!overlaps(notes, dir)) continue;
    if (overlaps(workspace, dir)) {
      return insideSourceMessage(id, path, other.id, other.source, context);
    }
    first ??= insideSourceMessage(id, path, other.id, null, context);
  }
  if (first !== null) return first;
  const profile = await locate(localSourcePath(root, config.profile));
  const same =
    notes.lexical === profile.lexical || (notes.real !== null && notes.real === profile.real);
  return same ? profileMessage(id, path, config.profile) : null;
}

/**
 * The `card.notes` paths of `config` that break a workspace rule (docs/04 §1.3, D24), each with the
 * index of its project and its message: notes inside the local source directory of any declared
 * project, or equal to the profile's path. Paths are compared as `askfolio.yaml` writes them and
 * after resolving links, whether or not the files exist; `checkConfig` runs it for every command,
 * `project add` with `context: "add"` on the configuration it would write.
 */
export async function notesOverlaps(
  root: string,
  config: OverlapConfig,
  context: OverlapContext = "workspace",
): Promise<{ readonly index: number; readonly message: string }[]> {
  const found: { index: number; message: string }[] = [];
  for (const [index, project] of config.projects.entries()) {
    const path = project.card?.notes;
    if (path === undefined) continue;
    const notes = await locate(join(root, ...path.split("/")));
    const message = await overlapOf(root, config, project.id, path, notes, context);
    if (message !== null) found.push({ index, message });
  }
  return found;
}

/**
 * The owner notes of `project`, or `null` when it declares none. Throws `invalid_config` for a
 * declared file that cannot be used (see the module comment).
 */
export async function readOwnerNotes(
  paths: WorkspacePaths,
  config: AskfolioConfig,
  project: ProjectConfig,
): Promise<OwnerNotes | null> {
  const path = project.card?.notes;
  if (path === undefined) return null;
  const { id } = project;
  const file = join(paths.root, ...path.split("/"));
  const fix = `fix card.notes of ${id} in askfolio.yaml`;
  const move = `move them out of it, for example to notes/${id}.md, and update card.notes of ${id} in askfolio.yaml`;

  let isFile: boolean;
  try {
    isFile = (await lstat(file)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw notesError(
        id,
        path,
        "not found",
        `create it, or remove card.notes of ${id} from askfolio.yaml`,
      );
    }
    throw notesError(id, path, `cannot be read (${code ?? "error"})`, fix);
  }
  if (!isFile) {
    throw notesError(id, path, "is not a regular file (a directory or a link)", fix);
  }

  const root = await realpath(paths.root);
  const real = await realOrNull(file);
  if (real === null || !within(real, root)) {
    throw notesError(id, path, "lie outside the workspace", fix);
  }
  const state = await realOrNull(paths.stateDir);
  if (state !== null && within(real, state)) {
    throw notesError(id, path, "lie inside .askfolio/, which the CLI owns", move);
  }
  // The workspace rules again, on the file about to be read (`checkConfig` found them at load).
  const overlap = await overlapOf(
    paths.root,
    config,
    id,
    path,
    { lexical: resolve(file), real },
    "workspace",
  );
  if (overlap !== null) throw new CliError("invalid_config", overlap);

  let bytes: Uint8Array;
  try {
    bytes = await readFile(file);
  } catch (error) {
    throw notesError(
      id,
      path,
      `cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`,
      fix,
    );
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw notesError(id, path, "are not UTF-8 text", "save them as UTF-8");
  }
  const chars = codePointLength(text);
  const max = config.defaults.limits.maxNotesChars;
  if (chars > max) {
    throw notesError(
      id,
      path,
      `hold ${chars} characters, over limits.maxNotesChars (${max})`,
      "shorten them, or raise defaults.limits.maxNotesChars in askfolio.yaml",
    );
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { path, bytes, text, sha256, chars };
}
