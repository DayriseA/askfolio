// The `sources` event of a chat turn (docs/03-api-contract.md §8.2, docs/05-agent-runtime.md §7,
// AGENTS.md rule 5), built after validation from the turn trace:
//
// 1. the scope block's file (`profile/PROFILE.md`, `projects/<id>/CARD.md` or `index.md`), unless
//    the delivered text is a refusal: an off-topic refusal (docs/05 §8.1) or the private-code
//    refusal;
// 2. every path `read_file` returned, deduplicated, in first-read order.
//
// Names only, for every tier: no line numbers, no excerpt, no URL. At most 50 entries. When the
// private-code refusal is delivered, the list is empty.
import {
  INDEX_PATH,
  PROFILE_PATH,
  parseScope,
  SOURCES_MAX_FILES,
  type SourceFile,
  type SourcesEvent,
  SourcesEventSchema,
} from "@askfolio/shared";
import type { ReadRecord, ScopeView } from "../tools/index.js";

/** What the delivered text is, for the sources rule. */
export type DeliveredKind = "answer" | "off_topic" | "private_code_refusal";

function projectEntry(
  view: ScopeView,
  path: string,
  kind: "card" | "file",
  projectId: string,
  tier?: SourceFile["tier"],
): SourceFile | null {
  const projectTier = tier ?? view.version.tiers.get(projectId);
  if (projectTier === undefined) return null;
  return { path, kind, projectId, tier: projectTier };
}

/** The scope block's file of `view`. */
export function scopeBlockSource(view: ScopeView): SourceFile | null {
  const scope = parseScope(view.scope);
  if (scope === null) return null;
  if (scope.kind === "profile") return { path: PROFILE_PATH, kind: "profile" };
  if (scope.kind === "all") return { path: INDEX_PATH, kind: "index" };
  return projectEntry(view, `projects/${scope.id}/CARD.md`, "card", scope.id);
}

/** The source entry of a path `read_file` returned; `null` for a path that is not a source. */
export function readSource(view: ScopeView, read: ReadRecord): SourceFile | null {
  if (read.path === PROFILE_PATH) return { path: read.path, kind: "profile" };
  if (read.path === INDEX_PATH) return { path: read.path, kind: "index" };
  const segments = read.path.split("/");
  if (segments[0] !== "projects" || segments.length < 3) return null;
  const projectId = read.project ?? (segments[1] as string);
  if (segments.length === 3 && segments[2] === "CARD.md") {
    return projectEntry(view, read.path, "card", projectId, read.tier);
  }
  if (segments[2] === "files" && segments.length > 3) {
    return projectEntry(view, read.path, "file", projectId, read.tier);
  }
  return null;
}

export function buildSources(input: {
  readonly view: ScopeView;
  readonly reads: readonly ReadRecord[];
  readonly delivered: DeliveredKind;
}): SourcesEvent {
  if (input.delivered === "private_code_refusal") return { files: [] };
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  const add = (entry: SourceFile | null): void => {
    if (entry === null || seen.has(entry.path) || files.length >= SOURCES_MAX_FILES) return;
    seen.add(entry.path);
    files.push(entry);
  };
  if (input.delivered === "answer") add(scopeBlockSource(input.view));
  for (const read of input.reads) add(readSource(input.view, read));
  return SourcesEventSchema.parse({ files });
}
