// Sources under an assistant message (docs/08-widget.md §10): a collapsed `sources.title` list of
// the file names of the `sources` event, the path with the project id as a label. The first
// `WIDGET_SOURCES_VISIBLE` are listed, then `sources.more` reveals the rest. Paths are text, never
// links, and no file content is ever shown.
import { type SourceFile, WIDGET_SOURCES_VISIBLE } from "@askfolio/shared";
import type { Copy } from "./chat-view.js";

export function renderSources(
  doc: Document,
  copy: Copy,
  files: readonly SourceFile[],
): HTMLElement {
  const details = doc.createElement("details");
  details.className = "sources";
  const summary = doc.createElement("summary");
  copy.text(summary, "sources.title");
  const list = doc.createElement("ul");
  details.append(summary, list);
  files.forEach((file, index) => {
    const item = doc.createElement("li");
    const path = doc.createElement("span");
    path.className = "path";
    path.textContent = file.path;
    item.append(path);
    if (file.projectId !== undefined) {
      const label = doc.createElement("span");
      label.className = "project";
      label.textContent = file.projectId;
      item.append(" ", label);
    }
    if (index >= WIDGET_SOURCES_VISIBLE) item.hidden = true;
    list.append(item);
  });
  const hiddenCount = files.length - WIDGET_SOURCES_VISIBLE;
  if (hiddenCount > 0) {
    const more = doc.createElement("button");
    more.type = "button";
    more.className = "more";
    copy.text(more, "sources.more", { n: hiddenCount });
    more.addEventListener("click", () => {
      for (const item of list.children) (item as HTMLElement).hidden = false;
      more.remove();
    });
    details.append(more);
  }
  return details;
}
